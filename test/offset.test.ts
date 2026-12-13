import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { digest } from "../src/store.js";

test("SSH downloads stay private with bookings off and cannot initiate a run", (t) => {
  const root = mkdtempSync(join(tmpdir(), "offset-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const issuer = "https://issuer.example";
  const dir = join(root, "offset", digest(issuer), "prints", digest("alice"));
  mkdirSync(dir, { recursive: true });
  const png = Buffer.from([137, 80, 78, 71, 0, 255]);
  writeFileSync(join(dir, "one.png"), png);
  function run(owner: string, ...args: string[]) {
    return spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/offset.ts", ...args],
      {
        env: {
          PATH: process.env.PATH,
          DEVICES_DATA: root,
          DEVICES_LIVE: "1",
          DEVICES_OWNER: owner,
          WORKOS_ISSUER: issuer,
          DEVICES_ALLOW_BOOKINGS: "0",
          LIM_API_KEY: "unused",
          COMPUTER_API_KEY: "unused",
        },
      },
    );
  }
  const ok = run("alice", "--png", "one");
  assert.equal(ok.status, 0);
  assert.deepEqual(ok.stdout, png);
  for (const denied of [
    run("bob", "--png", "one"),
    run("alice", "--png", "../one"),
    run("alice", "--png", "one", "--allow-charges"),
    run("alice", "Echo", "one", "--allow-charges"),
    run("alice", "Echo", "one"),
  ]) {
    assert.equal(denied.status, 1);
    assert.equal(denied.stdout.length, 0);
    assert.doesNotMatch(denied.stderr.toString(), /unused/);
  }
});
