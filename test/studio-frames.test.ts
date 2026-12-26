import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { frameTtlMs, initFrames, putFrame } from "../src/studio-frames.js";

test("Studio frame migration keeps legacy links and isolates bookings and workspaces", () => {
  using db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE frames(scope TEXT,os TEXT,id TEXT,lease TEXT,created INTEGER,kind TEXT,body BLOB,PRIMARY KEY(scope,os));
    INSERT INTO frames VALUES ('original','android','old','legacy',42,'image/png',x'AB');
  `);
  const upgrade = Date.now();
  initFrames(db);
  initFrames(db);
  const read = db.prepare(
    "SELECT task,created,expires,hex(body) AS body FROM frames WHERE scope=? AND id=?",
  );
  const old = read.get("original", "old")!;
  assert.equal(old.task, null);
  assert.equal(old.created, 42);
  assert.ok(Number(old.expires) >= upgrade + frameTtlMs);
  assert.equal(old.body, "AB");

  const next = {
    id: "another",
    lease: "second",
    task: "task",
    os: "android",
    kind: "image/png",
    body: Buffer.from([0xcd]),
  };
  putFrame(db, "original", next);
  putFrame(db, "other", { ...next, body: Buffer.from([0xef]) });
  assert.equal(read.get("original", "old")?.body, "AB");
  assert.equal(read.get("original", "another")?.body, "CD");
  assert.equal(read.get("other", "another")?.body, "EF");

  putFrame(db, "original", { ...next, id: "latest" });
  assert.equal(read.get("original", "another"), undefined);
  assert.equal(read.get("other", "another")?.body, "EF");
  db.prepare("UPDATE frames SET expires=? WHERE id=?").run(Date.now(), "old");
  putFrame(db, "original", { ...next, id: "latest" });
  assert.equal(read.get("original", "old"), undefined);
});
