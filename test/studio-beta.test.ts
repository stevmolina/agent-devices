import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./studio-fixture.js";
import { browsers } from "../src/qa/humboldt.js";
import type { Result } from "../src/qa/beta.js";
test("Studio Linux: authenticated preview, admission, scoped replay, team totals and failure", async (t) => {
  const original = process.env;
  t.after(() => {
    process.env = original;
  });
  process.env = { ...original, DEVICES_ZERO_COST: "1", SHIPLY_QA_BETA: "1" };
  const pending = Promise.withResolvers<Result>();
  let calls = 0;
  const { base, stats, close } = await fixture(0, [], undefined, async () => {
    calls++;
    if (calls > 1) throw Error("private diagnostic");
    return pending.promise;
  });
  t.after(close);
  async function login(code: string) {
    const begin = await fetch(base + "/studio-api/login", {
      redirect: "manual",
    });
    const state = new URL(begin.headers.get("location")!).searchParams.get(
      "state",
    );
    const end = await fetch(
      base + "/studio-api/callback?code=" + code + "&state=" + state,
      {
        redirect: "manual",
        headers: { cookie: begin.headers.get("set-cookie")!.split(";")[0] },
      },
    );
    const cookie = end.headers.getSetCookie().at(-1)!.split(";")[0];
    const workspace = await fetch(base + "/studio-api/workspace", {
      headers: { cookie },
    });
    const binding = workspace.ok ? (await workspace.json()).binding : "";
    return (action?: unknown, path = "runs", range?: string) =>
      fetch(base + "/studio-api/beta/" + path, {
        method: action ? "POST" : "GET",
        headers: {
          cookie,
          Origin: base,
          "Content-Type": "application/json",
          "X-Studio": binding,
          ...(range ? { Range: range } : {}),
        },
        body: JSON.stringify(action),
      });
  }
  const alice = await login("alice.one"),
    bob = await login("bob.one"),
    other = await login("alice.two");
  const input = { changes: ["shared/native/a.ts"], iosBuildReady: true };
  assert.equal((await fetch(base + "/studio-api/beta/runs")).status, 401);
  assert.equal((await bob(input)).status, 403);
  assert.equal((await alice({ ...input, argv: ["echo"] })).status, 400);
  assert.equal((await alice({ ...input, scope: "bob" })).status, 400);
  assert.equal((await alice({ ...input, changes: ["../etc"] })).status, 400);
  assert.equal((await (await alice(input, "estimate")).json()).minutes, 4);
  assert.equal(calls, 0);
  process.env.SHIPLY_QA_BETA = "0";
  assert.equal((await alice(input)).status, 503);
  process.env.SHIPLY_QA_BETA = "1";
  const first = await alice(input);
  assert.equal(first.status, 202);
  const { id } = await first.json();
  assert.equal((await alice(input)).status, 429);
  pending.resolve({
    revision: "a".repeat(40),
    status: "simulated",
    minutes: 4,
    cents: 8,
    profiles: browsers.map((target) => ({
      target,
      engine: "example",
      passed: true,
      checks: 11,
      video: "YWJj",
      shots: Array.from({ length: 8 }, () => ({ step: "a", data: "YWJj" })),
    })),
  });
  const mine = await (await alice()).json();
  assert.equal(mine.user.simulatedMinutes, 4);
  const path = "runs/" + id + "/1";
  const media = await alice(undefined, path);
  assert.match(media.headers.get("cache-control")!, /no-store/);
  assert.equal(await media.text(), "abc");
  const partial = await alice(undefined, path, "bytes=1-2");
  assert.equal(partial.status, 206);
  assert.equal(await partial.text(), "bc");
  assert.equal((await alice(undefined, path, "bytes=8-9")).status, 416);
  for (const caller of [bob, other]) {
    const data = await (await caller()).json();
    assert.equal(data.team.simulatedMinutes, caller === bob ? 4 : 0);
    assert.equal(data.user.runs, 0);
    assert.deepEqual(data.runs, []);
    assert.equal((await caller(undefined, path)).status, 404);
  }
  assert.equal((await alice(input)).status, 202);
  const history = await (await alice()).json();
  assert.equal(history.runs[0].status, "error");
  assert.equal(history.user.estimatedMinutes, 8);
  assert.equal(history.user.simulatedMinutes, 4);
  assert.ok(!JSON.stringify(history).includes("private diagnostic"));
  stats.removed = true;
  assert.equal((await alice(undefined, path)).status, 403);
});
