// Lease videos in Studio's clips and replays tables.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

const MB = 1024 * 1024;
export const replayLimits = {
  video: 32 * MB,
  person: 256 * MB,
  total: 4096 * MB,
};

// Returns null when it does not fit. Only this person's older lease videos
// make room. Uploads without a lease, and videos a project shows, stay.
export function saveReplay(
  db: DatabaseSync,
  scope: string,
  task: string,
  lease: string,
  video: { data: Buffer; mime: "video/webm" | "video/mp4" },
  limits = replayLimits,
) {
  const { data, mime } = video;
  const valid =
    data.length >= 12 &&
    (mime === "video/mp4"
      ? data.toString("ascii", 4, 8) === "ftyp"
      : data.readUInt32BE(0) === 0x1a45dfa3);
  if (!valid || data.length > limits.video) return null;
  db.exec("BEGIN IMMEDIATE");
  try {
    const usage = db
      .prepare(
        "SELECT sum(length(body)) AS total,sum(CASE WHEN scope=? THEN length(body) ELSE 0 END) AS personal FROM clips",
      )
      .get(scope)!;
    let need = Math.max(
      Number(usage.personal) + data.length - limits.person,
      Number(usage.total) + data.length - limits.total,
    );
    const drop: string[] = [];
    if (need > 0) {
      const state = db
        .prepare("SELECT body FROM states WHERE scope=?")
        .get(scope);
      const shown = String(state?.body ?? "");
      for (const old of db
        .prepare(
          "SELECT c.id AS id,length(c.body) AS size FROM clips c JOIN replays r ON r.scope=c.scope AND r.id=c.id WHERE c.scope=? ORDER BY c.created,c.rowid",
        )
        .all(scope)) {
        if (need <= 0) break;
        if (shown.includes(String(old.id))) continue;
        drop.push(String(old.id));
        need -= Number(old.size);
      }
    }
    if (need > 0) {
      db.exec("ROLLBACK");
      return null;
    }
    for (const id of drop) {
      db.prepare("DELETE FROM clips WHERE scope=? AND id=?").run(scope, id);
      db.prepare("DELETE FROM replays WHERE scope=? AND id=?").run(scope, id);
    }
    const id = randomUUID();
    db.prepare("INSERT INTO clips VALUES(?,?,?,?,?)").run(
      scope,
      id,
      mime,
      Date.now(),
      data,
    );
    db.prepare("INSERT INTO replays VALUES(?,?,?,?)").run(
      scope,
      id,
      task,
      lease,
    );
    db.exec("COMMIT");
    return id;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

// Studio keys its tables by the signed-in person. A task only has the scoped
// subject, which hides the person inside an organization. So remember who is
// behind each subject when they sign in, which is before they can book.
export function people(db: DatabaseSync) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS people(owner TEXT PRIMARY KEY,account TEXT,org TEXT)",
  );
  return {
    remember(owner: string, account: string, org?: string) {
      db.prepare("INSERT OR IGNORE INTO people VALUES(?,?,?)").run(
        owner,
        account,
        org ?? "",
      );
    },
    find(owner: string) {
      const row = db
        .prepare("SELECT account,org FROM people WHERE owner=?")
        .get(owner);
      if (row) return { account: String(row.account), org: String(row.org) };
      // Without an organization the subject is the person.
      if (!owner.startsWith("org-scope:")) return { account: owner, org: "" };
    },
  };
}
