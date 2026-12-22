import { execFile } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Budget } from "../src/budget.js";
import { metered, reserveCents, alertSender } from "../src/spending.js";
import { Registry, type Target } from "../src/provider.js";
import { Store } from "../src/store.js";
import { http } from "../src/http.js";
import { Operations } from "../src/operations.js";
import { offline } from "../src/offline.js";
import { serverConfig } from "../src/config.js";

const linux: Target = { os: "linux", kind: "vm", capabilities: ["files"] };
const env = {
  DEVICES_OWNER: "owner",
  DEVICES_LIVE: "1",
  COMPUTER_API_KEY: "fixture",
  DEVICES_ADMIN_EMAILS:
    "One@example.org, two@example.org,three@example.org,owner@example.org",
  DEVICES_PUBLIC_ACCESS: "1",
};

test("public and admin access are explicit and default to no spending", () => {
  const config = serverConfig(env);
  assert(config.publicAccess);
  assert.equal(config.adminEmails.size, 4);
  assert.equal(config.allowBookings, false);
  assert.equal(
    serverConfig({ ...env, DEVICES_ALLOW_BOOKINGS: "1" }).allowBookings,
    true,
  );
  assert.equal(serverConfig({}).publicAccess, false);
  assert.throws(
    () => serverConfig({ ...env, DEVICES_PUBLIC_ACCESS: "yes" }),
    /DEVICES_PUBLIC_ACCESS/,
  );
  assert.throws(
    () => serverConfig({ ...env, DEVICES_ADMIN_EMAILS: "*@example.org" }),
    /DEVICES_ADMIN_EMAILS/,
  );
  assert.throws(
    () => serverConfig({ DEVICES_PUBLIC_ACCESS: "1" }),
    /requires a live owner/,
  );
});

test("costs allow for provider deadlines and SDK retries, reject unknown prices", () => {
  assert.equal(reserveCents("agent-computer", linux, 1), 25);
  for (const model of ["ipad", "watch"] as const)
    assert.equal(
      reserveCents(
        "limrun",
        { os: "ios", kind: "simulator", model, capabilities: ["screen"] },
        1,
      ),
      72,
    );
  for (const model of ["tablet", "foldable"] as const)
    assert.equal(
      reserveCents(
        "limrun",
        { os: "android", kind: "emulator", model, capabilities: ["screen"] },
        1,
      ),
      36,
    );
  assert.equal(
    reserveCents(
      "limrun",
      { os: "ios", kind: "simulator", capabilities: [] },
      5,
    ),
    216,
  );
  assert.equal(
    reserveCents(
      "limrun",
      { os: "macos", kind: "sandbox", capabilities: [] },
      5,
    ),
    216,
  );
  assert.equal(
    reserveCents(
      "limrun",
      { os: "android", kind: "emulator", capabilities: [] },
      5,
    ),
    108,
  );
  assert.throws(
    () =>
      reserveCents("limrun", { os: "macos", kind: "vm", capabilities: [] }, 1),
    /UNKNOWN_PRICE/,
  );
  assert.throws(() => reserveCents("unknown", linux, 1), /UNKNOWN_PRICE/);
});

test("private notices retry on failure and contain no user or task data", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "private-alert-"));
  const budget = new Budget(join(dir, "budget.sqlite"));
  t.after(() => {
    budget.close();
    rmSync(dir, { recursive: true, force: true });
  });
  budget.reserve("private-booking", 500);
  assert.throws(
    () => alertSender(budget, "https://example.com"),
    /INVALID_SPENDING_WEBHOOK/,
  );
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    calls++;
    assert.equal(init.redirect, "error");
    assert(!String(init.body).includes("private-booking"));
    return new Response(null, { status: calls === 1 ? 503 : 202 });
  });
  const deliver = alertSender(budget, "https://test.t3.codes/alert");
  await deliver();
  assert.equal(budget.pending().length, 1);
  await Promise.all([deliver(), deliver()]);
  assert.equal(calls, 2);
  assert.equal(budget.pending().length, 0);
});

test("public tasks are private, four admins share one spending limit across REST and MCP", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "public-mcp-"));
  const budget = new Budget(join(dir, "budget.sqlite"));
  const db = new Store(dir);
  const provider = offline("agent-computer");
  provider.accountTag = "test";
  let creates = 0;
  const create = provider.acquire;
  provider.acquire = async (input) => {
    input.dispatch!();
    creates++;
    return create(input);
  };
  const registry = new Registry([metered(provider, budget)]);
  const ops = new Operations(db, () => registry);
  const config = serverConfig(env);
  const issuer = "https://test.authkit.app";
  const realFetch = globalThis.fetch;
  t.mock.method(
    globalThis,
    "fetch",
    async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (String(url) !== issuer + "/oauth2/userinfo")
        return realFetch(url, init);
      const sub = new Headers(init?.headers)
        .get("authorization")!
        .split(" ")[1];
      return Response.json({
        sub,
        email: sub + "@example.org",
        email_verified: sub !== "invalid",
      });
    },
  );
  const shared: Parameters<typeof http>[1] = {
    issuer,
    resource: "http://127.0.0.1/mcp",
    verify: async (t) => t,
    allowedOwner: "owner",
    adminEmails: config.adminEmails,
    publicAccess: true,
    allowBookings: true,
    budget,
    checkFreeTask: (sub, key) => db.checkFreeTask(sub, key),
    restrictedOps: new Operations(
      db,
      () => assert.fail("unauthorized provider use"),
      registry,
    ),
  };
  const { createServer } = await import("node:http");
  const server = createServer();
  const client = new Client({ name: "spending-test", version: "1" });
  t.after(async () => {
    await client.close();
    server.closeAllConnections();
    server.close();
    budget.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const base = "http://127.0.0.1:" + addr.port;
  shared.resource = base + "/mcp";
  server.on("request", http(ops, shared));
  const post = async (token: string, command: string, body: object) =>
    (
      await realFetch(base + "/api/v1/" + command, {
        method: "POST",
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      })
    ).json();
  const taskInput = { key: "one", goal: "private" };
  const free = await post("visitor", "task_create", taskInput);
  assert(free.task && !free.spending);
  assert.equal(
    (await post("invalid", "task_create", taskInput)).error,
    "UNAUTHORIZED",
  );
  for (const token of ["owner", "one", "two", "three"]) {
    const r = await post(token, "task_status", { task: free.task });
    assert.equal(r.error, "NOT_FOUND");
    assert.equal(r.spending.daily.limitCents, 1000);
  }
  assert.equal(free.access.role, "member");
  assert.equal(free.access.canBook, true);
  const denied = await post("visitor", "inbox_read", { task: free.task });
  assert.equal(denied.error, "TEAM_ACCESS_RESTRICTED");
  assert.match(denied.nextStep, /inbox/);
  for (let n = 1; n <= 50; n++) {
    const result = await post("visitor", "task_create", {
      ...taskInput,
      key: "p" + n,
    });
    assert(result.task && result.task !== free.task);
  }
  assert.equal(
    (await post("visitor", "task_create", taskInput)).task,
    free.task,
  );
  assert.equal(creates, 0);
  console.log("51 private tasks for one verified visitor, no bookings");
  const own = await post("two", "task_create", taskInput);
  const args = { task: own.task, ...linux, minutes: 1, key: "run" };
  await client.connect(
    new StreamableHTTPClientTransport(new URL(shared.resource), {
      requestInit: { headers: { authorization: "Bearer two" } },
    }),
  );
  assert.equal((await client.listTools()).tools.length, 13);
  budget.reserve("seed", 975);
  const run = await client.callTool({
    name: "device_acquire",
    arguments: args,
  });
  assert(!run.isError);
  const booked = run.structuredContent as {
    lease: string;
    spending: ReturnType<Budget["status"]>;
  };
  assert.equal(booked.spending.daily.remainingCents, 0);
  assert.equal((await post("two", "device_acquire", args)).lease, booked.lease);
  assert.equal(creates, 1);
  await post("two", "device_act", {
    task: own.task,
    lease: booked.lease,
    action: { type: "write", path: "a.txt", text: "tiny" },
  });
  await post("two", "task_checkpoint", {
    task: own.task,
    lease: booked.lease,
    include: ["a.txt"],
    next: "files",
    ifRevision: 0,
  });
  assert.equal(
    (
      await post("two", "device_release", {
        task: own.task,
        lease: booked.lease,
      })
    ).state,
    "released",
  );
  const resume = await post("two", "task_resume", {
    task: own.task,
    key: "again",
    minutes: 1,
    destination: { os: "linux", kind: "vm" },
    ifRevision: 1,
  });
  assert.equal(resume.error, "SPENDING_LIMIT_REACHED");
  assert(resume.spending.daily.denied);
  const third = await post("three", "task_create", taskInput);
  assert.equal(
    (await post("three", "device_acquire", { ...args, task: third.task }))
      .error,
    "SPENDING_LIMIT_REACHED",
  );
  assert.equal(creates, 1);
  assert.equal(db.active().length, 0);
  assert.deepEqual(
    (await post("one", "device_plan", linux)).spending.daily.warnings,
    [50, 80],
  );
  const cli = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "src/cli.ts", "device_plan", JSON.stringify(linux)],
    { env: { ...process.env, DEVICES_URL: base, DEVICES_TOKEN: "one" } },
  );
  assert.match(cli.stderr, /Spending alert.*daily.*10.00/);
  assert.equal(JSON.parse(cli.stdout).spending.daily.remainingCents, 0);
  config.adminEmails.delete("two@example.org");
  const downgraded = (await client.listTools()).tools;
  assert.equal(downgraded.length, 12);
  assert(!downgraded.some((tool) => tool.name === "inbox_read"));
  assert.equal((await post("two", "device_acquire", args)).lease, booked.lease);
  assert.equal(creates, 1);
  assert.equal((await post("two", "device_plan", linux)).spending, undefined);
  delete shared.budget;
  assert.equal(
    (await post("owner", "device_acquire", args)).error,
    "BOOKINGS_DISABLED",
  );
  config.adminEmails.delete("owner@example.org");
  assert.equal(
    (await post("owner", "device_acquire", args)).error,
    "BOOKINGS_DISABLED",
  );
  assert.equal((await post("owner", "device_plan", linux)).spending, undefined);
});
