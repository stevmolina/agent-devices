import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { http } from "../src/http.js";
import { Operations } from "../src/operations.js";
import { Registry } from "../src/provider.js";
import type { Change, Result } from "../src/qa/beta.js";
import { browsers } from "../src/qa/humboldt.js";
import { Store } from "../src/store.js";
import { studioApi } from "../src/studio-api.js";

test("Agent task and Linux QA links resolve to the owner's private Studio data", async (t) => {
  const env = process.env;
  process.env = { ...env, DEVICES_ZERO_COST: "1", SHIPLY_QA_BETA: "1" };
  const dir = mkdtempSync(join(tmpdir(), "studio-watch-mcp-"));
  const store = new Store(dir);
  const worker = Promise.withResolvers<Result>();
  const server = createServer();
  t.after(() => {
    process.env = env;
    server.closeAllConnections();
    server.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  const requests: Change[] = [];
  const studio = studioApi(
    base,
    ":memory:",
    {
      client: "fixture",
      async exchange(code) {
        const [subject, org = ""] = code.split(".");
        return { subject, org, sid: randomUUID(), expires: Date.now() + 60000 };
      },
      async member({ subject }) {
        return {
          email: subject + "@example.test",
          role: subject === "alice" ? "owner" : "viewer",
        };
      },
      async revoke() {},
    },
    store,
    undefined,
    async (input) => {
      requests.push(input);
      return worker.promise;
    },
    "alice",
  );
  const registry = new Registry([]);
  server.on(
    "request",
    http(new Operations(store, () => registry), {
      studio,
      resource: base + "/mcp",
      issuer: "https://example.test",
      allowedOwner: "alice",
      teamEmails: new Set(["bob@example.test"]),
      allowBookings: false,
      async verify(token) {
        if (token === "test-owner") return "alice";
        throw Error("Invalid test token");
      },
    }),
  );
  const post = (path: string, input: unknown, token = "test-owner") =>
    fetch(base + path, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(input),
    });
  const created = await post("/api/v1/task_create", {
    goal: "Synthetic viewer link",
    key: "watch-task",
  });
  assert.equal(created.status, 200);
  const { task, viewerUrl: taskUrl } = await created.json();
  assert.equal(taskUrl, base + `/studio-api/ui/dashboard?task=${task}#live`);
  const checked = await post("/api/v1/task_status", { task });
  assert.equal(checked.status, 200);
  const status = await checked.json();
  assert.equal(status.task, task);
  assert.equal(status.viewerUrl, taskUrl);
  assert.deepEqual(status.leases, []);
  assert.equal(requests.length, 0);

  const input = { changes: ["web/home.ts"], iosBuildReady: true };
  const call = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "qa_humboldt", arguments: input },
  };
  assert.equal((await post("/mcp", call, "invalid")).status, 401);
  assert.equal(requests.length, 0);
  const response = await post("/mcp", call);
  assert.equal(response.status, 200);
  const { result } = await response.json();
  assert.equal(result.isError, undefined);
  const { id, viewerUrl } = result.structuredContent;
  assert.equal(viewerUrl, base + `/studio-api/ui/dashboard?run=${id}#live`);
  assert.deepEqual(requests, [input]);

  async function signIn(code: string) {
    const begin = await fetch(base + `/studio-api/login?view=live&run=${id}`, {
      redirect: "manual",
    });
    const state = new URL(begin.headers.get("location")!).searchParams.get(
      "state",
    );
    const done = await fetch(
      base +
        "/studio-api/callback?" +
        new URLSearchParams({ code, state: state! }),
      {
        redirect: "manual",
        headers: { cookie: begin.headers.get("set-cookie")!.split(";")[0] },
      },
    );
    assert.equal(done.status, 303);
    assert.equal(done.headers.get("location"), viewerUrl);
    const cookie = done.headers.getSetCookie().at(-1)!.split(";")[0];
    const get = (path: string, binding = "") =>
      fetch(base + "/studio-api" + path, {
        headers: { cookie, "X-Studio": binding },
      });
    const workspace = await get("/workspace");
    assert.equal(workspace.status, 200);
    const { binding } = await workspace.json();
    return (path: string) => get(path, binding);
  }
  const path = `/beta/runs/${id}/view`;
  assert.equal((await fetch(base + "/studio-api" + path)).status, 401);
  const alice = await signIn("alice");
  const own = await alice(path);
  assert.equal(own.status, 200);
  const run = await own.json();
  assert.equal(run.id, id);
  assert.equal(run.status, "running");
  const ownTasks = await (await alice("/live")).json();
  assert.ok(ownTasks.tasks.some((row: { task: string }) => row.task === task));
  const otherViewers = await Promise.all([
    signIn("bob"),
    signIn("alice.other-org"),
  ]);
  for (const viewer of otherViewers) {
    assert.equal((await viewer(path)).status, 404);
    const tasks = await (await viewer("/live")).json();
    assert.deepEqual(tasks.tasks, []);
  }

  worker.resolve({
    revision: "a".repeat(40),
    status: "linux-only",
    minutes: 0,
    cents: 0,
    profiles: browsers.map((target) => ({
      target,
      engine: "example",
      passed: true,
      checks: 11,
      video: "YWJj",
      shots: Array.from({ length: 8 }, () => ({ step: "a", data: "YWJj" })),
    })),
  });
  const completed = await (await alice(path)).json();
  assert.equal(completed.status, "linux-only");
  const video = completed.summary.profiles[0].video;
  assert.equal(typeof video, "number");
  const replay = `/beta/runs/${id}/${video}`;
  const ownVideo = await alice(replay);
  assert.equal(ownVideo.status, 200);
  assert.equal(await ownVideo.text(), "abc");
  for (const viewer of otherViewers)
    assert.equal((await viewer(replay)).status, 404);
  assert.deepEqual(requests, [input]);
});
