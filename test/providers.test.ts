import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { computer } from "../src/computer.js";
import { offline } from "../src/offline.js";
import { Registry } from "../src/provider.js";
import { Operations } from "../src/operations.js";
import { Store } from "../src/store.js";
import { scenario } from "../src/scenario.js";

// Both Linux implementations must complete the identical caller workflow.
// Stub only the external REST boundary, including the base64 file protocol.
for (const route of ["fixture", "agent-computer"]) {
  test("shared Linux contract and whole handoff via " + route, async (t) => {
    let live = false,
      starts = 0,
      destroys = 0,
      bytes = "",
      context = "";
    t.mock.method(
      globalThis,
      "fetch",
      async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body ?? "{}"));
        const machine = { context, id: "linux" };
        if (url.endsWith("/machines"))
          return Response.json({ machines: live ? [machine] : [] });
        if (url.endsWith("/start")) {
          assert(!live);
          starts++;
          live = true;
          context = body.context;
          return Response.json({
            ...machine,
            context,
            existing: false,
            resumed: false,
          });
        }
        assert(live);
        if (url.endsWith("/linux/destroy")) {
          assert.equal(body.confirm, true);
          destroys++;
          live = false;
          return Response.json({});
        }
        assert(url.endsWith("/linux/bash"));
        const encoded = /b64decode\("([^"]+)"\)/.exec(body.cmd)?.[1];
        if (encoded) bytes = encoded;
        return Response.json({
          stdout: encoded ? "" : bytes + "!",
          stderr: "",
          exit_code: 0,
          timed_out: false,
        });
      },
    );
    const dir = mkdtempSync(join(tmpdir(), "adapter-test-"));
    const db = new Store(dir);
    t.after(() => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const registry = new Registry([computer("fixture-key"), offline()], {
      "linux.vm": route,
    });
    const result = await scenario(
      new Operations(db, () => registry),
      "alice",
      "Cielo",
      true,
    );
    assert.deepEqual(result.leases[0], [route, "linux", "vm", "released"]);
    assert.equal(result.observed, "Cielo");
    assert.equal(starts, route === "agent-computer" ? 1 : 0);
    assert.equal(destroys, starts);
    assert(!live);
  });
}

test("conflicting Agent Computer and failed preflight never enter cleanup, including after restart", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "preflight-"));
  let db = new Store(dir);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let attempts = 0,
    otherCalls = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/machines")) {
      if (++attempts === 1) throw Error("offline");
      return Response.json({ machines: [] });
    }
    if (url.endsWith("/start"))
      return Response.json({
        id: "other",
        existing: true,
        resumed: false,
        context: JSON.parse(String(init.body)).context,
      });
    otherCalls++;
    throw Error("must not destroy");
  });
  const make = () =>
    new Operations(db, () => new Registry([computer("alice-key")]));
  const ops = make();
  const result = await ops.call("alice", "task_create", {
    key: "one",
    goal: "demo",
  });
  assert("task" in result);
  const args = {
    task: result.task,
    os: "linux",
    kind: "vm",
    capabilities: ["files"],
    minutes: 1,
  };
  await assert.rejects(
    ops.call("alice", "device_acquire", { ...args, key: "a" }),
    /PREFLIGHT_FAILED/,
  );
  await assert.rejects(
    ops.call("alice", "device_acquire", { ...args, key: "b" }),
    /BOOKING_CONFLICT/,
  );
  db.close();
  db = new Store(dir);
  const restarted = make();
  await restarted.sweep();
  for (const lease of db.get("alice", result.task).leases)
    await restarted.call("alice", "device_release", {
      task: result.task,
      lease: lease.id,
    });
  assert.deepEqual(
    db.get("alice", result.task).leases.map((l) => l.state),
    ["unbooked", "conflict"],
  );
  assert.equal(attempts, 2);
  assert.equal(otherCalls, 0);
});
test("changed provider credentials cannot act or attest to release", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "account-"));
  const db = new Store(dir);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls++;
    if (url.endsWith("/machines")) return Response.json({ machines: [] });
    if (url.endsWith("/start"))
      return Response.json({
        id: "only",
        existing: false,
        resumed: false,
        context: JSON.parse(String(init.body)).context,
      });
    return Response.json({ status: "destroyed" });
  });
  let key = "original";
  const ops = new Operations(db, () => new Registry([computer(key)]));
  const result = await ops.call("alice", "task_create", {
    key: "one",
    goal: "demo",
  });
  assert("task" in result);
  const task = result.task;
  const booked = await ops.call("alice", "device_acquire", {
    task,
    os: "linux",
    kind: "vm",
    capabilities: ["files"],
    minutes: 1,
    key: "edit",
  });
  assert("lease" in booked);
  const lease = booked.lease;
  key = "different";
  await assert.rejects(
    ops.call("alice", "device_act", {
      task,
      lease,
      action: { type: "read", path: "note.txt" },
    }),
    /ACCOUNT_CHANGED/,
  );
  const pending = await ops.call("alice", "device_release", { task, lease });
  assert("state" in pending && pending.state === "cleanup");
  assert.equal(calls, 2);
  key = "original";
  await ops.sweep();
  assert.equal(db.get("alice", task).leases[0].state, "released");
});
