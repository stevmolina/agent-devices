import { catalogs } from "../src/catalog.js";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Registry, type Provider, type Target } from "../src/provider.js";
import { Operations } from "../src/operations.js";
import { Store, digest } from "../src/store.js";
import { privateFleet } from "../src/private.js";
import { http } from "../src/http.js";

const target: Target = {
  os: "macos",
  kind: "vm",
  capabilities: ["tap", "input", "screen"],
};
test("owner, watch, direct frames, exclusive control, old grant and expiry", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "controls-"));
  const db = new Store(dir);
  const actions: string[] = [];
  const p: Provider = {
    id: "test",
    rate: () => ({ fixedCents: 0, source: "Test fixture" }),
    targets: [target],
    async acquire() {
      return "opaque";
    },
    async act(_, a) {
      actions.push(a.type);
      return { data: Buffer.from("frame") };
    },
    async release() {
      return true;
    },
  };
  const ops = new Operations(db, () => new Registry([p]));
  const owner = "owner";
  const { task } = (await ops.call(owner, "task_create", {
    goal: "test",
    key: "test",
  })) as any;
  const { lease } = (await ops.call(owner, "device_acquire", {
    task,
    ...target,
    minutes: 1,
    key: "device",
  })) as any;
  const link = { task, lease };
  const open = { ...link, op: "open", role: "control" };
  const a = (await ops.view(owner, true, open)) as any;
  const b = (await ops.view(owner, true, open)) as any;
  const watch = (await ops.view(owner, false, open)) as any;
  assert.equal(watch.control, false);
  const view = (session: string, op: string, extra = {}) =>
    ops.view(owner, true, { ...link, session, op, ...extra });
  await assert.rejects(view(watch.session, "take"));
  await assert.rejects(view(randomUUID(), "frame"));
  await assert.rejects(
    ops.view("other", true, { ...link, session: a.session, op: "frame" }),
  );
  await assert.rejects(view(a.session, "offer", { sdp: "invalid" }));
  const [one, two] = await Promise.allSettled([
    view(a.session, "take"),
    view(b.session, "take"),
  ]);
  assert.equal(one.status, "fulfilled");
  assert.equal(two.status, "rejected");
  const epoch = (one.value as any).epoch;
  const action = { type: "tap", x: 1, y: 2 };
  const agent = () => ops.call(owner, "device_act", { ...link, action });
  await assert.rejects(agent(), /HUMAN_CONTROL/);
  const input = { ticket: randomUUID(), epoch, action };
  await assert.rejects(view(watch.session, "input", input));
  await assert.rejects(
    view(a.session, "input", {
      ...input,
      action: { type: "exec", cmd: "echo" },
    }),
  );
  await view(a.session, "input", input);
  await view(a.session, "resume", { epoch });
  await agent();
  await view(a.session, "take");
  await assert.rejects(view(a.session, "input", input));
  await view(a.session, "close");
  await assert.rejects(agent(), /HUMAN_CONTROL/);
  const restarted = new Operations(db, () => new Registry([p]));
  await assert.rejects(
    restarted.call(owner, "device_act", { ...link, action }),
    /HUMAN_CONTROL/,
  );
  const again = (await view(b.session, "take")) as any;
  await view(b.session, "resume", { epoch: again.epoch });
  await agent();
  assert.deepEqual(actions, ["tap", "tap", "tap"]);
  const app = http(ops, {
    issuer: "https://issuer.example",
    resource: "http://127.0.0.1:8787/mcp",
    verify: async (token) => token,
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  t.after(() => {
    server.close();
    db.close();
    rmSync(dir, { recursive: true });
  });
  const port = (server.address() as any).port;
  // Use the configured authority, independent of the test socket's ephemeral port.
  const { request } = await import("node:http");
  const direct = (token: string) =>
    new Promise((resolve) => {
      const req = request(
        {
          hostname: "127.0.0.1",
          port,
          path: "/viewer",
          method: "POST",
          headers: {
            host: "127.0.0.1:8787",
            "content-type": "application/json",
            authorization: token,
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.end(JSON.stringify({ ...link, op: "frame", session: b.session }));
    });
  assert.equal(await direct(""), 401);
  assert.equal(await direct("Bearer other"), 403);
  assert.equal(await direct("Bearer owner"), 200);
  const saved = db.get(owner, task);
  saved.leases[0].until = 0;
  db.save(saved);
  await assert.rejects(view(b.session, "frame"), /EXPIRED/);
  await ops.sweep();
  assert.equal(db.get(owner, task).leases[0].state, "released");
});
test("private routes fail closed, bind runner identity and require a matching channel ticket", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-"));
  const db = new Store(dir);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true });
  });
  const device = "android.emulator";
  const fleet = privateFleet(JSON.stringify({ [device]: digest("test") }), db);
  const { registry } = catalogs([fleet.provider], { DEVICES_OWNER: "x" });
  const ops = new Operations(db, () => registry);
  const poll = (extra = {}) =>
    fleet.poll("Bearer test", { device, ...extra }, ops.activePeers());
  assert.throws(() => poll({ device: "android.physical" }));
  assert.throws(() => fleet.poll("Bearer invalid", { device }, new Map()));
  const { task } = (await ops.call("x", "task_create", {
    goal: "test",
    key: "test",
  })) as any;
  const book = {
    task,
    os: "android",
    kind: "emulator",
    capabilities: ["screen"],
    minutes: 2,
    key: "first",
  };
  await assert.rejects(ops.call("x", "device_acquire", book), /PRIVATE_ONLY/);
  await assert.rejects(
    ops.call("x", "device_acquire", { ...book, expectedProvider: "private" }),
    /OFFLINE/,
  );
  poll();
  const { lease } = (await ops.call("x", "device_acquire", {
    ...book,
    key: "second",
    expectedProvider: "private",
  })) as any;
  const link = { task, lease };
  const { session } = (await ops.view("x", true, {
    ...link,
    op: "open",
    role: "control",
  })) as any;
  const { epoch } = (await ops.view("x", true, {
    ...link,
    session,
    op: "take",
  })) as any;
  const ticket = randomUUID();
  const sent = ops.view("x", true, {
    ...link,
    op: "input",
    session,
    epoch,
    ticket,
    action: { type: "tap", x: 1, y: 1 },
  });
  assert.equal(poll().command, undefined);
  assert.equal(poll({ tickets: [[session, randomUUID()]] }).command, undefined);
  const job = poll({ tickets: [[session, ticket]] }).command!;
  assert.ok(job);
  assert.equal(poll({ tickets: [[session, ticket]] }).command, undefined);
  poll({ reply: { id: job.id, ok: true } });
  await sent;
  const release = ops.call("x", "device_release", link);
  const stop = poll();
  assert.deepEqual(stop.peers, []);
  poll({ reply: { id: stop.command!.id, ok: true } });
  await release;
});
