import type { DatabaseSync } from "node:sqlite";
import { replayLimits } from "./replays.js";

export const frameTtlMs = 7 * 24 * 60 * 60 * 1000;

export function initFrames(db: DatabaseSync) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const legacy = db.prepare("PRAGMA table_info(frames)").all();
    const migrate =
      legacy.length > 0 && !legacy.some((column) => column.name === "expires");
    if (migrate) db.exec("ALTER TABLE frames RENAME TO legacy_frames");
    db.exec(`
      CREATE TABLE IF NOT EXISTS frames(
        scope TEXT NOT NULL, os TEXT NOT NULL, id TEXT NOT NULL,
        task TEXT, lease TEXT NOT NULL, created INTEGER NOT NULL,
        expires INTEGER NOT NULL, kind TEXT NOT NULL, body BLOB NOT NULL,
        PRIMARY KEY(scope,lease), UNIQUE(scope,id)
      );
      CREATE INDEX IF NOT EXISTS frames_expires ON frames(expires);
    `);
    if (migrate) {
      // Keep old URLs and give their images the full retention period from upgrade.
      db.prepare(
        `
        INSERT INTO frames(scope,os,id,lease,created,expires,kind,body)
        SELECT scope,os,id,lease,created,?,kind,body
        FROM legacy_frames ORDER BY created DESC
      `,
      ).run(Date.now() + frameTtlMs);
      db.exec("DROP TABLE legacy_frames");
    }
    db.prepare("DELETE FROM frames WHERE expires<=?").run(Date.now());
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function putFrame(
  db: DatabaseSync,
  scope: string,
  frame: {
    os: string;
    id: string;
    task: string;
    lease: string;
    kind: string;
    body: Buffer;
  },
) {
  const { os, id, task, lease, kind, body } = frame;
  const now = Date.now();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM frames WHERE expires<=?").run(now);
    const current = db
      .prepare("SELECT id FROM frames WHERE scope=? AND lease=?")
      .get(scope, lease);
    if (current?.id === id) {
      // A repeated poll may link a legacy image without copying its body.
      db.prepare(
        "UPDATE frames SET task=? WHERE scope=? AND lease=? AND task IS NULL",
      ).run(task, scope, lease);
    } else {
      db.prepare(
        `
        INSERT INTO frames(scope,os,id,task,lease,created,expires,kind,body)
        SELECT ?,?,?,?,?,?,?,?,?
        WHERE (
          SELECT coalesce(sum(length(body)),0) FROM frames
          WHERE scope=? AND lease<>?
        ) + ? <= ?
        AND (
          SELECT coalesce(sum(length(body)),0) FROM frames
          WHERE scope<>? OR lease<>?
        ) + ? <= ?
        ON CONFLICT(scope,lease) DO UPDATE SET
          os=excluded.os, id=excluded.id, task=excluded.task,
          created=excluded.created, expires=excluded.expires,
          kind=excluded.kind, body=excluded.body
      `,
      ).run(
        scope,
        os,
        id,
        task,
        lease,
        now,
        now + frameTtlMs,
        kind,
        body,
        scope,
        lease,
        body.length,
        replayLimits.person,
        scope,
        lease,
        body.length,
        replayLimits.total,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
