import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { catalogs } from "../src/catalog.js";
import { Connections } from "../src/connections.js";
import { http } from "../src/http.js";
import { offline } from "../src/offline.js";
import { Operations } from "../src/operations.js";
import { Policy } from "../src/policy.js";
import { Fault } from "../src/provider.js";
import { Store, digest, scopedSubject } from "../src/store.js";
import { studioApi } from "../src/studio-api.js";
import { connectError, FakeAccount, KEY } from "./namespace-fake.js";

const KEY_B = "nsc_other_KEY_zyxwvutsrqponmlkjihg";
const path = "/studio-api/connections";

// Studio and MCP on one server, wired as start.ts wires them. Every person
// signs in to organization org_A. Carol is a viewer in Studio.
async function world(t: TestContext, configured = true) {
  const dir = mkdtempSync(join(tmpdir(), "connections-api-"));
  const store = new Store(dir);
  const accounts = new Map<string, FakeAccount>();
  const account = (key: string) => {
    let a = accounts.get(key);
    if (!a) accounts.set(key, (a = new FakeAccount()));
    return a;
  };
  const connections = configured
    ? new Connections(
        join(dir, "connections.sqlite"),
        randomBytes(32).toString("base64"),
        store,
        account,
      )
    : undefined;
  const shared = offline("agent-computer");
  shared.accountTag = "fixture";
  const { person } = catalogs([shared], {});
  const ops = new Operations(
    store,
    (subject) => person(connections?.provider(subject)).registry,
  );
  const restrictedOps = new Operations(store, (subject) => {
    const own = person(connections?.provider(subject)).alone;
    if (!own) throw new Fault("PROVIDER_UNAVAILABLE");
    return own;
  });
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port;
  const events: Record<string, unknown>[] = [];
  const audit = (event: Record<string, unknown>) => events.push(event);
  const policy = new Policy(join(dir, "policy.sqlite"));
  ops.policy = policy;
  const studio = studioApi(
    base,
    ":memory:",
    {
      client: "fixture",
      async exchange(code) {
        const [subject, org = "org_A"] = code.split(":");
        return {
          subject,
          org,
          sid: randomUUID(),
          expires: Date.now() + 3600000,
        };
      },
      async member({ subject }) {
        return {
          email: subject + "@example.org",
          role: subject === "carol" ? "viewer" : "member",
        };
      },
      async revoke() {},
    },
    store,
    undefined,
    undefined,
    undefined,
    connections,
    audit,
    undefined,
    policy,
  );
  const issuer = "https://fixture.invalid";
  const realFetch = globalThis.fetch;
  t.mock.method(
    globalThis,
    "fetch",
    async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (String(url) !== issuer + "/oauth2/userinfo")
        return realFetch(url, init);
      const who = new Headers(init?.headers).get("authorization")!.slice(7);
      return Response.json({
        sub: who,
        email: who + "@example.org",
        email_verified: true,
      });
    },
  );
  server.on(
    "request",
    http(ops, {
      issuer,
      resource: base + "/mcp",
      allowedOwner: "owner",
      // The token is the person's name.
      verify: async (token) => ({ subject: token, org: "org_A" }),
      executorEmails: new Set(
        ["alice", "bob", "carol"].map((who) => who + "@example.org"),
      ),
      executorOrg: "org_A",
      allowBookings: false,
      connections,
      restrictedOps,
      studio,
      audit,
    }),
  );
  t.after(() => {
    server.closeAllConnections();
    server.close();
    connections?.close();
    policy.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  // Every byte and header any caller was sent.
  const seen: string[] = [];
  const send = async (url: string, init: RequestInit = {}) => {
    const res = await realFetch(base + url, { redirect: "manual", ...init });
    const text = await res.text();
    seen.push(text);
    res.headers.forEach((value, name) => seen.push(name + ": " + value));
    let body: any;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    return { status: res.status, body, headers: res.headers };
  };
  async function signIn(who: string) {
    const start = await send("/studio-api/login");
    const flow = start.headers.getSetCookie()[0].split(";")[0];
    const verifier = flow.slice(flow.indexOf("=") + 1);
    const state = createHash("sha256")
      .update("state:" + verifier)
      .digest("base64url");
    const done = await send(
      "/studio-api/callback?" + new URLSearchParams({ code: who, state }),
      { headers: { cookie: flow } },
    );
    assert.equal(done.status, 303);
    const cookie = done.headers
      .getSetCookie()
      .find((c) => c.includes("-session="))!
      .split(";")[0];
    const workspace = await send("/studio-api/workspace", {
      headers: { cookie },
    });
    const headers = {
      cookie,
      origin: base,
      "x-studio": workspace.body.binding as string,
      "content-type": "application/json",
    };
    const request = (url: string, method = "GET", body?: string) =>
      send(url, { method, headers, body });
    return {
      headers,
      request,
      status: () => request(path),
      connect: (key: string) =>
        request(path + "/namespace", "PUT", JSON.stringify({ key })),
      disconnect: () => request(path + "/namespace", "DELETE"),
    };
  }
  const mcp = async (who: string, op: string, body: object) =>
    send("/api/v1/" + op, {
      method: "POST",
      headers: {
        authorization: "Bearer " + who,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  const mac = { os: "macos", kind: "vm", capabilities: ["exec"], minutes: 1 };
  async function book(who: string) {
    const made = await mcp(who, "task_create", { key: "mac", goal: "Mac" });
    const task = made.body.task as string;
    const plan = await mcp(who, "device_plan", { ...mac, task });
    assert.equal(plan.body.selected?.provider, "namespace");
    const booked = await mcp(who, "device_acquire", {
      ...mac,
      task,
      key: "mac-book",
      quoteId: plan.body.selected.quoteId,
      maxCents: plan.body.selected.reservationCents,
    });
    assert.equal(booked.status, 200, JSON.stringify(booked.body));
    return { task, lease: booked.body.lease as string };
  }
  const clean = () => {
    const all = seen.join("\n") + JSON.stringify(events);
    assert(!/nsc_/.test(all), "no key text in any response or audit event");
  };
  return {
    send,
    signIn,
    mcp,
    mac,
    book,
    clean,
    events,
    accounts,
    account,
    connections,
    store,
    base,
  };
}

test("a key connected in Studio works for that person's MCP login and nobody else", async (t) => {
  const w = await world(t);
  const alice = await w.signIn("alice"),
    bob = await w.signIn("bob");
  assert.deepEqual((await alice.status()).body, {
    available: true,
    connected: false,
    macs: 0,
  });
  const done = await alice.connect("  " + KEY + "\n");
  assert.equal(done.status, 200);
  assert.equal(done.body.connected, true);
  assert.equal(typeof done.body.since, "number");
  assert.equal((await alice.status()).body.connected, true);
  assert.equal((await bob.status()).body.connected, false);
  const { task } = await w.book("alice");
  assert.equal(w.accounts.get(KEY)!.boxes.size, 1);
  assert.equal((await alice.status()).body.macs, 1);
  assert.equal((await bob.status()).body.macs, 0);
  const other = await w.mcp("bob", "device_plan", w.mac);
  assert(!JSON.stringify(other.body).includes('"provider":"namespace"'));
  assert.equal((await w.mcp("bob", "task_status", { task })).status, 400);
  // Bob's own account never touches hers.
  assert.equal((await bob.connect(KEY_B)).status, 200);
  assert.equal((await bob.disconnect()).status, 200);
  assert.equal((await alice.status()).body.connected, true);
  assert.equal(w.accounts.get(KEY)!.boxes.size, 1);
  const names = w.events
    .filter((e) => String(e.operation).endsWith("_namespace"))
    .map((e) => [e.operation, e.outcome, e.subject]);
  const who = (name: string) => digest(scopedSubject(name, "org_A"));
  assert.deepEqual(names, [
    ["connect_namespace", "OK", who("alice")],
    ["connect_namespace", "OK", who("bob")],
    ["disconnect_namespace", "OK", who("bob")],
  ]);
  w.clean();
});

test("disconnect and a foreign key are refused while a Mac runs", async (t) => {
  const w = await world(t);
  const alice = await w.signIn("alice");
  await alice.connect(KEY);
  const booked = await w.book("alice");
  for (const r of [await alice.disconnect(), await alice.connect(KEY_B)]) {
    assert.equal(r.status, 409);
    assert.deepEqual(r.body, { error: "MAC_RUNNING" });
  }
  assert.equal((await alice.status()).body.connected, true);
  const stop = await alice.request(
    "/studio-api/live",
    "POST",
    JSON.stringify({ ...booked, op: "stop" }),
  );
  assert.deepEqual(stop.body, { state: "released" });
  const gone = await alice.disconnect();
  assert.equal(gone.status, 200);
  assert.deepEqual(gone.body, { available: true, connected: false, macs: 0 });
  w.clean();
});

test("Studio passes on the warning when a release could not be checked", async (t) => {
  const w = await world(t);
  const alice = await w.signIn("alice");
  await alice.connect(KEY);
  const booked = await w.book("alice");
  const task = w.store.get(scopedSubject("alice", "org_A"), booked.task);
  task.leases[0].state = "released";
  task.leases[0].releaseNote = "Check your devboxes on Namespace.";
  w.store.save(task);
  const stop = await alice.request(
    "/studio-api/live",
    "POST",
    JSON.stringify({ ...booked, op: "stop" }),
  );
  assert.deepEqual(stop.body, {
    state: "released",
    releaseNote: "Check your devboxes on Namespace.",
  });
  w.clean();
});

test("a viewer connects and stops their own Mac and writes nothing else", async (t) => {
  const w = await world(t);
  const carol = await w.signIn("carol");
  // Before connecting, /live gives a viewer nothing.
  const nothing = await carol.request(
    "/studio-api/live",
    "POST",
    JSON.stringify({ task: randomUUID(), lease: randomUUID(), op: "stop" }),
  );
  assert.equal(nothing.status, 403);
  assert.equal((await carol.connect(KEY)).status, 200);
  assert.equal((await carol.status()).body.connected, true);
  const booked = await w.book("carol");
  const live = await carol.request("/studio-api/live");
  assert.equal(live.body.execute, true);
  assert.equal(live.body.book, false);
  for (const [url, method, body] of [
    ["/studio-api/workspace", "PUT", "{}"],
    ["/studio-api/devices", "PUT", "{}"],
    ["/studio-api/clips", "POST", "{}"],
    ["/studio-api/beta/runs", "POST", "{}"],
    ["/studio-api/connectionsx", "POST", "{}"],
    [
      "/studio-api/live",
      "POST",
      JSON.stringify({ op: "quote", os: "android" }),
    ],
  ])
    assert.equal((await carol.request(url, method, body)).status, 403, url);
  // A shared device from before they became a viewer stays out of reach.
  const task = w.store.get(scopedSubject("carol", "org_A"), booked.task);
  const lease = task.leases[0];
  delete lease.personal;
  w.store.save(task);
  const shared = await carol.request(
    "/studio-api/live",
    "POST",
    JSON.stringify({ ...booked, op: "stop" }),
  );
  assert.equal(shared.status, 403);
  lease.personal = true;
  w.store.save(task);
  const stop = await carol.request(
    "/studio-api/live",
    "POST",
    JSON.stringify({ ...booked, op: "stop" }),
  );
  assert.deepEqual(stop.body, { state: "released" });
  assert.equal((await carol.disconnect()).status, 200);
  w.clean();
});

test("every route needs the session and the tab binding", async (t) => {
  const w = await world(t);
  const alice = await w.signIn("alice");
  const body = JSON.stringify({ key: KEY });
  for (const [url, method] of [
    [path, "GET"],
    [path + "/namespace", "PUT"],
    [path + "/namespace", "DELETE"],
  ]) {
    const call = (headers: Record<string, string>) =>
      w.send(url, {
        method,
        headers,
        body: method === "PUT" ? body : undefined,
      });
    const { "x-studio": binding, origin, cookie, ...rest } = alice.headers;
    assert.equal((await call({ ...rest, origin, cookie })).status, 403);
    assert.equal(
      (await call({ ...alice.headers, "x-studio": "other" })).status,
      403,
    );
    assert.equal(
      (await call({ ...rest, origin, "x-studio": binding })).status,
      401,
    );
    if (method !== "GET") {
      const foreign = { ...alice.headers, origin: "https://example.test" };
      assert.equal((await call(foreign)).status, 403);
      assert.equal(
        (await call({ ...rest, cookie, "x-studio": binding })).status,
        403,
      );
    }
  }
  assert.equal(w.connections!.connected("alice"), false);
  w.clean();
});

test("bad input and Namespace failures answer with a code and never the input", async (t) => {
  const w = await world(t);
  const alice = await w.signIn("alice");
  const put = (body: string) => alice.request(path + "/namespace", "PUT", body);
  for (const [body, status] of [
    ['{"key":"' + KEY, 400],
    ['"' + KEY + '"', 400],
    [JSON.stringify({ key: KEY, subject: "bob" }), 400],
    [JSON.stringify({ key: 7 }), 400],
    [JSON.stringify({ key: "short" }), 400],
    [JSON.stringify({ key: KEY + " " + KEY }), 400],
    [JSON.stringify({ key: KEY.repeat(400) }), 413],
  ] as const) {
    const r = await put(body);
    assert.equal(r.status, status, body.slice(0, 40));
    assert.deepEqual(r.body, { error: "INVALID_KEY" });
  }
  const form = await w.send(path + "/namespace", {
    method: "PUT",
    headers: { ...alice.headers, "content-type": "text/plain" },
    body: KEY,
  });
  assert.deepEqual(form.body, { error: "INVALID_KEY" });
  for (const [code, status, error] of [
    [16, 400, "NAMESPACE_KEY_REJECTED"],
    [7, 400, "NAMESPACE_KEY_TOO_LIMITED"],
    [14, 502, "NAMESPACE_UNAVAILABLE"],
  ] as const) {
    w.account(KEY).findError = () => connectError(code);
    const r = await put(JSON.stringify({ key: KEY }));
    assert.equal(r.status, status);
    assert.deepEqual(r.body, { error });
    assert.equal(w.events.at(-1)!.outcome, error);
  }
  assert.equal((await alice.status()).body.connected, false);
  w.clean();
});

test("one check at a time, and a sign-out during it saves nothing", async (t) => {
  const w = await world(t);
  const alice = await w.signIn("alice");
  const account = w.account(KEY);
  let reached!: () => void, answer!: () => void;
  const started = new Promise<void>((resolve) => (reached = resolve));
  const reply = new Promise<void>((resolve) => (answer = resolve));
  account.find = async () => {
    reached();
    await reply;
    return [];
  };
  const first = alice.connect(KEY);
  await started;
  const second = await alice.connect(KEY);
  assert.equal(second.status, 409);
  assert.deepEqual(second.body, { error: "BUSY" });
  const out = await alice.request("/studio-api/logout", "POST");
  assert.equal(out.status, 204);
  answer();
  assert.equal((await first).status, 401);
  assert.equal(w.connections!.connected("alice"), false);
  assert.equal(w.events.at(-1)!.outcome, "SESSION_ENDED");
  w.clean();
});

test("a server without connections says so", async (t) => {
  const w = await world(t, false);
  const alice = await w.signIn("alice");
  assert.deepEqual((await alice.status()).body, {
    available: false,
    connected: false,
    macs: 0,
  });
  for (const r of [await alice.connect(KEY), await alice.disconnect()]) {
    assert.equal(r.status, 503);
    assert.deepEqual(r.body, { error: "UNAVAILABLE" });
  }
  w.clean();
});

test("each person sets their own limits and only the owner can stop bookings", async (t) => {
  const w = await world(t);
  const alice = await w.signIn("alice");
  const owner = await w.signIn("owner");
  const url = "/studio-api/policy";
  const put = (who: typeof alice, body: object) =>
    who.request(url, "PUT", JSON.stringify(body));
  const first = await alice.request(url);
  assert.equal(first.body.dailyLimitCents, 0);
  assert.equal(first.body.admin, false);
  const limits = { dailyLimitCents: 500, monthlyLimitCents: 900 };
  assert.equal((await put(alice, limits)).body.monthlyLimitCents, 900);
  assert.equal((await owner.request(url)).body.dailyLimitCents, 0);
  assert.equal((await put(alice, { stopped: true })).status, 403);
  assert.equal((await put(owner, { stopped: true })).body.stopped, true);
  assert.equal((await alice.request(url)).body.stopped, true);
});

test("Studio spending limits follow the organization of the signed-in person", async (t) => {
  const w = await world(t);
  const first = await w.signIn("owner");
  const same = await w.signIn("owner");
  const other = await w.signIn("owner:org_B");
  const url = "/studio-api/policy";
  const limits = { dailyLimitCents: 500, monthlyLimitCents: 900 };
  assert.equal(
    (await first.request(url, "PUT", JSON.stringify(limits))).status,
    200,
  );
  assert.equal((await same.request(url)).body.dailyLimitCents, 500);
  const untouched = await other.request(url);
  assert.equal(untouched.status, 200);
  assert.equal(untouched.body.dailyLimitCents, 0);
  assert.equal(untouched.body.monthlyLimitCents, 0);
});
