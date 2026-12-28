import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SignJWT, generateKeyPair, exportJWK, createLocalJWKSet } from "jose";
import { verifyWith } from "../src/auth.js";
import { Budget } from "../src/budget.js";
import { serverConfig } from "../src/config.js";
import { http } from "../src/http.js";
import { offline } from "../src/offline.js";
import { Operations } from "../src/operations.js";
import { Registry } from "../src/provider.js";
import { metered } from "../src/spending.js";
import { Store } from "../src/store.js";

test("verified public sign-in runs own tasks over MCP with isolation, cleanup and spending limits", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "member-"));
  const db = new Store(dir),
    budget = new Budget(join(dir, "budget.sqlite"));
  let creates = 0,
    destroys = 0;
  const providers = ["agent-computer", "limrun"].map((name, i) => {
    const p = offline(name);
    p.targets = p.targets.filter(
      (device) => (device.os === "linux") === (i === 0),
    );
    delete p.rate;
    p.accountTag = "fixture";
    const create = p.acquire,
      destroy = p.release;
    p.acquire = async (input) => {
      input.dispatch!();
      creates++;
      return create(input);
    };
    p.release = async (id) => {
      destroys++;
      return destroy(id);
    };
    return metered(p, budget);
  });
  const registry = new Registry(providers);
  const ops = new Operations(db, () => registry);
  const server = createServer();
  t.after(() => {
    server.closeAllConnections();
    server.close();
    db.close();
    budget.close();
    rmSync(dir, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const resource = "http://127.0.0.1:" + addr.port + "/mcp",
    issuer = "https://fixture.invalid";
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const verify = verifyWith(
    issuer,
    resource,
    createLocalJWKSet({ keys: [await exportJWK(publicKey)] }),
  );
  const sign = (sub: string, org_id?: string) =>
    new SignJWT({ org_id })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(issuer)
      .setSubject(sub)
      .setAudience(resource)
      .setExpirationTime("2m")
      .sign(privateKey);
  const token = await sign("alice", "org_A"),
    bob = await sign("bob", "org_A"),
    visitor = await sign("visitor", "org_A");
  const realFetch = globalThis.fetch;
  t.mock.method(
    globalThis,
    "fetch",
    async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (String(url) !== issuer + "/oauth2/userinfo")
        return realFetch(url, init);
      const { subject } = await verify(
        new Headers(init?.headers).get("authorization")!.slice(7),
      );
      return Response.json({
        sub: subject,
        email: subject + "@example.org",
        email_verified: true,
      });
    },
  );
  const env = {
    DEVICES_LIVE: "1",
    DEVICES_OWNER: "owner",
    COMPUTER_API_KEY: "fixture",
    DEVICES_PUBLIC_ACCESS: "1",
    DEVICES_TEAM_EMAILS: "bob@example.org",
    DEVICES_EXECUTOR_EMAILS: "visitor@example.org",
    DEVICES_EXECUTOR_ORG_ID: "org_A",
  };
  assert.throws(() =>
    serverConfig({ ...env, DEVICES_EXECUTOR_EMAILS: "*@example.org" }),
  );
  const events: Record<string, unknown>[] = [];
  const config: Parameters<typeof http>[1] = {
    ...serverConfig(env),
    issuer,
    resource,
    allowedOwner: "owner",
    verify,
    checkFreeTask: (sub, key) => db.checkFreeTask(sub, key),
    allowBookings: true,
    budget,
    audit: (event) => events.push(event),
  };
  server.on("request", http(ops, config));
  async function rpc(auth: string, name?: string, args: object = {}) {
    const res = await realFetch(resource, {
      method: "POST",
      headers: {
        authorization: "Bearer " + auth,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: name ? "tools/call" : "tools/list",
        params: name ? { name, arguments: args } : {},
      }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert(!data.error, JSON.stringify(data.error));
    return data.result;
  }
  const call = async (name: string, args: object) => {
    const result = await rpc(token, name, args);
    assert(!result.isError, JSON.stringify(result.content));
    assert(!result.structuredContent.spending);
    return result.structuredContent;
  };
  const deny = async (
    auth: string,
    name: string,
    args: object,
    reason: string,
  ) => {
    const result = await rpc(auth, name, args);
    assert(result.isError);
    assert.equal(result.content[0].text, reason);
    assert(JSON.parse(result.content[1].text).nextStep);
  };
  const tools = (await rpc(token)).tools.map(
    (tool: { name: string }) => tool.name,
  );
  assert.deepEqual(tools.sort(), [
    "artifact_read",
    "device_acquire",
    "device_act",
    "device_list",
    "device_next",
    "device_plan",
    "device_release",
    "device_route",
    "device_start",
    "session_get",
    "session_list",
    "task_checkpoint",
    "task_create",
    "task_resume",
    "task_run",
    "task_status",
  ]);
  console.log(
    "Fresh verified account, no grant. MCP tools/list",
    tools.join(", "),
  );
  const linux = { os: "linux", kind: "vm", capabilities: ["files"] };
  assert.equal((await call("device_plan", linux)).access.role, "member");
  const create = await call("task_create", { key: "test", goal: "demo" });
  const task = create.task;
  const initial = await call("task_status", { task });
  assert.equal(initial.next, "files");
  assert.equal(initial.revision, 0);
  assert.equal(initial.leases.length, 0);
  assert.equal(initial.access.canBook, true);
  assert.match(
    initial.nextStep,
    /device_plan.*device_acquire.*task_checkpoint/,
  );
  const plan = await call("device_plan", { ...linux, minutes: 1, task });
  assert.equal(plan.selected.reservationCents, 25);
  assert.equal(plan.selected.priceSource, undefined);
  assert.equal(creates, 0);
  assert.equal(budget.status().daily.reservedCents, 0);
  console.log("Revision 0, files, no lease. Plan available, zero spend.");
  assert.match(create.nextStep, /device_acquire/);
  const input = {
    task,
    key: "stage",
    minutes: 1,
    ...linux,
    quoteId: plan.selected.quoteId,
    maxCents: 25,
  };
  for (const stranger of [
    visitor,
    bob,
    await sign("alice", "org_B"),
    await sign("alice"),
  ]) {
    assert.equal((await rpc(stranger)).tools.length, 16);
    await deny(stranger, "device_acquire", input, "NOT_FOUND");
    await deny(stranger, "task_status", { task }, "NOT_FOUND");
  }
  await deny(
    token,
    "device_acquire",
    { ...input, maxCents: 0 },
    "MAX_COST_EXCEEDED",
  );
  assert.equal(creates, 0);
  await deny(
    token,
    "device_acquire",
    { ...input, maxCents: undefined },
    "COST_CAP_REQUIRED",
  );
  assert.equal(creates, 0);
  const { lease } = await call("device_acquire", input);
  const viewer = t.mock.method(ops, "view");
  for (const auth of [token, visitor]) {
    const response = await realFetch(new URL("/viewer", resource), {
      method: "POST",
      headers: {
        authorization: "Bearer " + auth,
        "content-type": "application/json",
      },
      body: JSON.stringify({ op: "open", role: "control", task, lease }),
    });
    assert.equal(response.status, 403);
  }
  assert.equal(viewer.mock.callCount(), 0);
  viewer.mock.restore();
  const moved = await sign("alice", "org_B");
  const fresh = (await rpc(moved, "task_create", { key: "test", goal: "demo" }))
    .structuredContent;
  assert.notEqual(fresh.task, task);
  await deny(
    moved,
    "device_acquire",
    { ...input, task: fresh.task },
    "MEMBER_LEASE_OUTSTANDING",
  );
  assert.equal((await call("device_acquire", input)).lease, lease);
  const other = await call("task_create", { goal: "other", key: "other" });
  await deny(
    token,
    "device_acquire",
    { ...input, task: other.task },
    "MEMBER_LEASE_OUTSTANDING",
  );
  await deny(token, "inbox_read", { task, lease }, "TEAM_ACCESS_RESTRICTED");
  await deny(bob, "device_release", { task, lease }, "NOT_FOUND");
  await deny(
    token,
    "device_act",
    { task, lease, action: { type: "exec", cmd: "date" } },
    "MEMBER_ACTION_RESTRICTED",
  );
  await deny(
    token,
    "device_act",
    {
      task,
      lease,
      action: { type: "write", path: "a.txt", text: "password=fixture" },
    },
    "UNSAFE_FILE",
  );
  await call("device_act", {
    task,
    lease,
    action: { type: "marker", word: "Tide" },
  });
  await call("task_checkpoint", {
    task,
    lease,
    include: ["main.swift"],
    ifRevision: 0,
    next: "build-ios",
  });
  await call("device_release", { task, lease });
  for (const ifRevision of [1, 2]) {
    const next = await call("task_status", { task });
    assert.match(next.nextStep, /task_resume/);
    const resume = {
      task,
      key: "resume-" + ifRevision,
      ifRevision,
      minutes: 1,
    };
    await deny(token, "task_resume", resume, "COST_CAP_REQUIRED");
    const booked = await call("task_resume", {
      ...resume,
      maxCents: 72,
    });
    assert.equal(
      (await call("device_release", { task, lease: booked.lease })).state,
      "released",
    );
  }
  const done = await call("task_status", { task });
  assert.equal(done.next, "done");
  assert.match(done.nextStep, /artifact_read/);
  const read = { task, revision: 3, name: "screen" };
  const result = await call("artifact_read", read);
  assert.equal(
    Buffer.from(result.base64, "base64").toString(),
    "simulated frame: Tide",
  );
  await deny(bob, "artifact_read", read, "NOT_FOUND");
  assert.equal(creates, 3);
  assert.equal(destroys, 3);
  const run = {
    goal: "Save a note",
    key: "save",
    os: "linux",
    kind: "vm",
    minutes: 1,
    maxCents: 25,
    allowCharges: true,
    steps: [
      { type: "write", path: "note.txt", text: "Tide" },
      { type: "checkpoint", include: ["note.txt"] },
    ],
  };
  assert(tools.includes("task_run"));

  await deny(
    token,
    "task_run",
    { ...run, allowCharges: false },
    "CHARGES_NOT_ALLOWED",
  );
  await deny(token, "task_run", { ...run, maxCents: 24 }, "MAX_COST_EXCEEDED");
  const before = budget.status().daily.reservedCents;
  const guided = await call("task_run", run);
  assert.equal(guided.state, "completed");
  assert.equal(guided.release.state, "released");
  assert.equal(guided.results[1].revision, 1);
  const retry = await rpc(token, "task_run", run);
  assert(retry.isError);
  assert.equal(retry.structuredContent.state, "not_replayed");
  assert.equal(budget.status().daily.reservedCents - before, 25);
  const note = { task: guided.task, revision: 1, name: "note.txt" };
  await deny(bob, "artifact_read", note, "NOT_FOUND");
  assert.equal(
    (await call("artifact_read", note)).base64,
    Buffer.from("Tide").toString("base64"),
  );
  const book = { ...input, task: other.task };
  delete config.budget;
  await deny(
    token,
    "task_run",
    { ...run, key: "disabled" },
    "BOOKINGS_DISABLED",
  );
  const recovered = await rpc(token, "task_run", run);
  assert.equal(recovered.structuredContent.priorLease.state, "released");
  await deny(token, "device_acquire", book, "BOOKINGS_DISABLED");
  config.budget = budget;
  budget.reserve("fill", budget.status().daily.remainingCents! - 25);
  const release = providers[0].release;
  providers[0].release = async () => false;
  const finalRun = { ...run, key: "last", maxCents: undefined };
  const pending = (await rpc(token, "task_run", finalRun)).structuredContent;
  assert.equal(pending.state, "cleanup_pending");
  assert.equal(budget.status().daily.remainingCents, 0);
  const recoveredPending = (await rpc(token, "task_run", finalRun))
    .structuredContent;
  assert.equal(recoveredPending.task, pending.task);
  assert.equal(recoveredPending.priorLease.state, "cleanup");
  assert.equal(recoveredPending.priorLease.lease, pending.lease);
  providers[0].release = release;
  assert.equal(
    (await call("device_release", { task: pending.task, lease: pending.lease }))
      .state,
    "released",
  );
  await deny(token, "device_acquire", book, "SPENDING_LIMIT_REACHED");
  await deny(
    token,
    "task_run",
    { ...run, key: "blocked" },
    "SPENDING_LIMIT_REACHED",
  );
  config.publicAccess = false;
  assert.equal((await rpc(bob)).tools.length, 5);
  await deny(bob, "task_run", run, "TEAM_ACCESS_RESTRICTED");
  assert.equal((await rpc(visitor)).tools.length, 16);
  for (const auth of [token, await sign("visitor", "org_B")]) {
    const res = await realFetch(resource, {
      method: "POST",
      headers: { authorization: "Bearer " + auth },
    });
    assert.equal(res.status, 401);
  }
  assert.equal(creates, 5);
  assert.equal(destroys, 5);
  assert.equal(db.active().length, 0);
  assert(events.some((e) => e.outcome === "SPENDING_LIMIT_REACHED"));
  assert(!JSON.stringify(events).includes("Tide"));
  console.log(
    "MCP member verified •",
    tools.length,
    "tools • revision",
    done.revision,
    "•",
    creates,
    "created •",
    destroys,
    "released • cross-user, wrong org and excess spend denied",
  );
});
