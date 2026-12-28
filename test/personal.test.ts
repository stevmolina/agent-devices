import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { test, type TestContext } from "node:test";
import express from "express";
import { SignJWT, generateKeyPair, exportJWK, createLocalJWKSet } from "jose";
import { verifyWith } from "../src/auth.js";
import { Budget } from "../src/budget.js";
import { catalogs } from "../src/catalog.js";
import { Connections } from "../src/connections.js";
import { guidance } from "../src/access.js";
import { http } from "../src/http.js";
import { offline } from "../src/offline.js";
import { Operations } from "../src/operations.js";
import {
  Fault,
  Registry,
  type Provider,
  type Target,
} from "../src/provider.js";
import { planOffers, selectOffer } from "../src/routing.js";
import { Store, digest } from "../src/store.js";
import { connectError, FakeAccount, KEY } from "./namespace-fake.js";

const KEY_B = "nsc_other_KEY_zyxwvutsrqponmlkjihg";
const KEY_C = "nsc_third_KEY_0000111122223333aaaa";
const secret = randomBytes(32).toString("base64");
const mac = { os: "macos", kind: "vm" } as const;

type Options = {
  env?: NodeJS.ProcessEnv;
  allowBookings?: boolean;
  noBudget?: boolean;
};

// The whole service, wired the way start.ts wires it, with a fake Namespace
// behind every key and fake shared providers behind the budget.
async function world(t: TestContext, options: Options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "personal-"));
  const db = new Store(dir);
  const budget = new Budget(join(dir, "budget.sqlite"));
  const accounts = new Map<string, FakeAccount>();
  const account = (key: string) => {
    let a = accounts.get(key);
    if (!a) accounts.set(key, (a = new FakeAccount()));
    return a;
  };
  const connections = new Connections(
    join(dir, "connections.sqlite"),
    secret,
    db,
    account,
  );
  let creates = 0;
  const shared = ["agent-computer", "limrun"].map((name, i) => {
    const p = offline(name);
    p.targets = p.targets.filter((d) => (d.os === "linux") === (i === 0));
    p.targets.forEach((d) => (d.capabilities = [...d.capabilities]));
    delete p.rate;
    p.accountTag = "fixture";
    const create = p.acquire;
    p.acquire = async (input) => {
      input.dispatch!();
      creates++;
      return create(input);
    };
    return p;
  });
  const env = options.env ?? {};
  const { person, idleTimeoutMs } = catalogs(shared, env, budget);
  const ops = new Operations(
    db,
    (subject) => person(connections.provider(subject)).registry,
    (subject) => person(connections.provider(subject)).registry,
    idleTimeoutMs,
  );
  const restrictedOps = new Operations(
    db,
    (subject) => {
      const own = person(connections.provider(subject)).alone;
      if (!own) throw new Fault("PROVIDER_UNAVAILABLE");
      return own;
    },
    (subject) => person(connections.provider(subject)).restricted,
  );
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const base = "http://127.0.0.1:" + addr.port,
    resource = base + "/mcp",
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
      .setExpirationTime("5m")
      .sign(privateKey);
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
  const events: Record<string, unknown>[] = [];
  const config: Parameters<typeof http>[1] = {
    issuer,
    resource,
    allowedOwner: "owner",
    verify,
    executorEmails: new Set([
      "alice@example.org",
      "bob@example.org",
      "erin@example.org",
    ]),
    executorOrg: "org_A",
    teamEmails: new Set(["carol@example.org"]),
    checkFreeTask: (sub, key) => db.checkFreeTask(sub, key),
    allowBookings: options.allowBookings ?? true,
    budget: options.noBudget ? undefined : budget,
    audit: (event) => events.push(event),
    restrictedOps,
    connections,
  };
  // A stand-in for Studio that only reports what Studio would be told.
  const router = express.Router();
  router.get("/who", async (req, res) => {
    const who = String(req.query.as);
    const access = await res.locals.studioAccess(
      { subject: who, org: "org_A" },
      { email: who + "@example.org", role: "member" },
    );
    res.json({ book: access.book, execute: access.execute });
  });
  config.studio = Object.assign(router, {
    qaEnabled: () => false,
    taskUrl: (task: string) => base + "/t/" + task,
  }) as never;
  server.on("request", http(ops, config));
  t.after(() => {
    server.closeAllConnections();
    server.close();
    connections.close();
    db.close();
    budget.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const tokens: Record<string, string> = {
    owner: await sign("owner"),
    alice: await sign("alice", "org_A"),
    bob: await sign("bob", "org_A"),
    erin: await sign("erin", "org_A"),
    carol: await sign("carol", "org_A"),
    visitor: await sign("visitor", "org_A"),
  };
  // Every byte any caller was ever sent.
  const seen: string[] = [];
  const post = async (who: string, op: string, body: object = {}) => {
    const res = await realFetch(base + "/api/v1/" + op, {
      method: "POST",
      headers: {
        authorization: "Bearer " + tokens[who],
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    seen.push(text);
    return { status: res.status, body: JSON.parse(text) };
  };
  const rpc = async (who: string, name?: string, args: object = {}) => {
    const res = await realFetch(resource, {
      method: "POST",
      headers: {
        authorization: "Bearer " + tokens[who],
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
    const text = await res.text();
    seen.push(text);
    return JSON.parse(text).result;
  };
  // Success, or the error code.
  const ok = async (who: string, op: string, body: object = {}) => {
    const r = await post(who, op, body);
    assert.equal(r.status, 200, who + " " + op + " " + JSON.stringify(r.body));
    return r.body;
  };
  const refused = async (
    who: string,
    op: string,
    body: object,
    code: string,
  ) => {
    const r = await post(who, op, body);
    assert.notEqual(r.status, 200, who + " " + op);
    assert.equal(r.body.error, code, who + " " + op);
    return r.body;
  };
  const subjectOf = (who: string) =>
    who === "owner" ? "owner" : "org-scope:" + digest(who) + ":org_A";
  const connect = (who: string, key: string) =>
    connections.connect(subjectOf(who), key);
  // Plan, then book a Mac on the person's own account.
  async function bookMac(
    who: string,
    name: string,
    capabilities: string[] = ["exec", "files", "screen"],
    minutes = 1,
  ) {
    const { task } = await ok(who, "task_create", { key: name, goal: name });
    const want = { ...mac, capabilities, minutes, task };
    const plan = await ok(who, "device_plan", want);
    assert.equal(plan.selected?.provider, "namespace", JSON.stringify(plan));
    const booked = await ok(who, "device_acquire", {
      ...want,
      key: name + "-book",
      quoteId: plan.selected.quoteId,
      maxCents: plan.selected.reservationCents,
    });
    return { task, lease: booked.lease as string, plan, booked };
  }
  // A shared Linux worker, for the shared side of every comparison.
  async function bookShared(who: string, name: string) {
    const { task } = await ok(who, "task_create", { key: name, goal: name });
    const want = {
      os: "linux",
      kind: "vm",
      capabilities: ["files"],
      minutes: 1,
      task,
    };
    const plan = await ok(who, "device_plan", want);
    const booked = await ok(who, "device_acquire", {
      ...want,
      key: name + "-book",
      quoteId: plan.selected.quoteId,
      maxCents: 25,
    });
    return { task, lease: booked.lease as string };
  }
  const subject = (who: string) => subjectOf(who);
  return {
    db,
    budget,
    connections,
    accounts,
    account,
    events,
    seen,
    ops,
    config,
    base,
    tokens,
    post,
    rpc,
    ok,
    refused,
    connect,
    bookMac,
    bookShared,
    subject,
    dir,
    created: () => creates,
    realFetch,
  };
}
type World = Awaited<ReturnType<typeof world>>;

const pair = (o: { task: string; lease: string }) => ({
  task: o.task,
  lease: o.lease,
});
const exec = (cmd: string) => ({ type: "exec", cmd });
const act = (
  w: World,
  who: string,
  task: string,
  lease: string,
  action: object,
) => w.post(who, "device_act", { task, lease, action });
const nothingLeaked = (w: World) => {
  const all = w.seen.join("\n") + JSON.stringify(w.events);
  assert(!all.includes(KEY) && !all.includes(KEY_B) && !all.includes(KEY_C));
  assert(!/nsc_/.test(all), "no key text at all");
};

test("two people never plan, book, see, act on or release each other's Mac", async (t) => {
  const w = await world(t);
  await w.connect("alice", KEY);
  await w.connect("bob", KEY_B);
  const a = await w.bookMac("alice", "alice-mac");
  assert.equal(w.accounts.get(KEY)!.boxes.size, 1);
  assert.equal(w.accounts.get(KEY_B)!.boxes.size, 0);
  const proof = await doAct(w, "alice", a, exec("echo hi"));
  assert.equal(proof.exitCode, 0);

  // Bob cannot reach Alice's task or lease by any route.
  await w.refused("bob", "task_status", { task: a.task }, "NOT_FOUND");
  await w.refused("bob", "device_release", pair(a), "NOT_FOUND");
  await w.refused(
    "bob",
    "device_act",
    { task: a.task, lease: a.lease, action: exec("id") },
    "NOT_FOUND",
  );
  await w.refused(
    "bob",
    "artifact_read",
    { task: a.task, revision: 1, name: "screen" },
    "NOT_FOUND",
  );
  await assert.rejects(
    w.ops.view(w.subject("bob"), true, {
      op: "open",
      role: "watch",
      task: a.task,
      lease: a.lease,
    }),
    (e) => e instanceof Fault && e.message === "NOT_FOUND",
  );
  // The owner and the viewer route are closed to non-admins as well.
  const viewer = await w.realFetch(w.base + "/viewer", {
    method: "POST",
    headers: {
      authorization: "Bearer " + w.tokens.bob,
      "content-type": "application/json",
    },
    body: JSON.stringify({ op: "open", role: "watch", ...a }),
  });
  assert.equal(viewer.status, 403);
  assert.equal(w.accounts.get(KEY)!.boxes.size, 1, "Alice's Mac untouched");

  // Bob's plan is his own: another tag, so Alice's quote means nothing to him.
  const { task } = await w.ok("bob", "task_create", { key: "b", goal: "b" });
  const want = { ...mac, capabilities: ["exec"], minutes: 1, task };
  const plan = await w.ok("bob", "device_plan", want);
  assert.notEqual(plan.selected.quoteId, a.plan.selected.quoteId);
  await w.refused(
    "bob",
    "device_acquire",
    {
      ...want,
      key: "stolen",
      quoteId: a.plan.selected.quoteId,
      maxCents: 99,
    },
    "ROUTE_CHANGED",
  );
  assert.equal(w.accounts.get(KEY_B)!.creates.length, 0);
  assert.notEqual(
    w.connections.provider(w.subject("alice"))!.accountTag,
    w.connections.provider(w.subject("bob"))!.accountTag,
  );
  // Someone with no key has no Mac to plan with, and no way to pin one.
  const { task: other } = await w.ok("erin", "task_create", {
    key: "e",
    goal: "e",
  });
  const none = await w.ok("erin", "device_plan", {
    ...mac,
    capabilities: ["exec"],
    task: other,
  });
  assert.equal(none.selected, null);
  assert(
    !none.offers.some((o: { provider: string }) => o.provider === "namespace"),
  );
  await w.refused(
    "erin",
    "device_acquire",
    {
      ...want,
      task: other,
      key: "pin",
      expectedProvider: "namespace",
      maxCents: 99,
    },
    "MEMBER_ACTION_RESTRICTED",
  );
  const released = await w.ok("alice", "device_release", pair(a));
  assert.equal(released.state, "released");
  assert.equal(w.accounts.get(KEY)!.boxes.size, 0);
  nothingLeaked(w);
});
const doAct = async (
  w: World,
  who: string,
  a: { task: string; lease: string },
  action: object,
) => {
  const r = await act(w, who, a.task, a.lease, action);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};

test("a member runs commands on their own Mac and never on a shared one", async (t) => {
  const w = await world(t);
  // Before a key: a shared lease with no shell, and no way to ask for one.
  const early = await w.bookShared("alice", "early");
  await w.refused(
    "alice",
    "device_act",
    { ...early, action: exec("id") },
    "MEMBER_ACTION_RESTRICTED",
  );
  await w.ok("alice", "device_release", pair(early));
  const plan = await w.ok("erin", "device_plan", {
    ...mac,
    capabilities: ["exec"],
  });
  assert.equal(
    plan.connect,
    "Connect your own Namespace account in Studio, Connections, to use a cloud Mac.",
  );
  const interactive = await w.ok("erin", "device_plan", {
    ...mac,
    capabilities: ["exec", "files", "screen", "input", "install"],
  });
  assert.equal(interactive.connect, undefined);
  assert.doesNotMatch(interactive.nextStep, /Namespace/);
  const linux = await w.ok("erin", "device_plan", {
    os: "linux",
    kind: "vm",
    capabilities: ["files"],
  });
  assert.equal("connect" in linux, false);

  await w.connect("alice", KEY);
  const lateShared = await w.bookShared("alice", "late");
  // Shared lease booked after connecting: still no shell, in the store too.
  assert(
    !w.db
      .get(w.subject("alice"), lateShared.task)
      .leases[0].target.capabilities.includes("exec"),
  );
  await w.refused(
    "alice",
    "device_act",
    { ...lateShared, action: exec("id") },
    "MEMBER_ACTION_RESTRICTED",
  );
  // Asking for a shell on a shared device is refused whatever else is true,
  // including when the quote and provider are pinned.
  const { task } = await w.ok("alice", "task_create", {
    key: "t2",
    goal: "t2",
  });
  const linuxPlan = await w.ok("alice", "device_plan", {
    os: "linux",
    kind: "vm",
    capabilities: ["files"],
    minutes: 1,
  });
  await w.ok("alice", "device_release", pair(lateShared));
  for (const extra of [
    {},
    { quoteId: linuxPlan.selected.quoteId },
    { expectedProvider: linuxPlan.selected.provider },
  ])
    await w.refused(
      "alice",
      "device_acquire",
      {
        task,
        key: "sh" + JSON.stringify(extra).length,
        os: "linux",
        kind: "vm",
        capabilities: ["files", "exec"],
        minutes: 1,
        maxCents: 25,
        ...extra,
      },
      "MEMBER_ACTION_RESTRICTED",
    );
  assert.equal(w.created(), 2, "no shared Mac was made for those");
  // Their own Mac: a shell, with the lease marked as theirs.
  const own = await w.bookMac("alice", "mine", ["exec", "files"], 3);
  assert.equal(own.booked.personal, true);
  assert.equal(own.plan.selected.personal, true);
  assert(own.plan.selected.target.capabilities.includes("exec"));
  const shell = await doAct(w, "alice", own, exec("echo hi"));
  assert.equal(shell.text, "ok\n");
  assert.equal(
    (
      await doAct(w, "alice", own, {
        type: "write",
        path: "a.txt",
        text: "password=hunter2",
      })
    ).exitCode,
    undefined,
    "source checks are not applied to their own Mac",
  );
  // Asking again with a new key reuses the same Mac.
  const again = await w.ok("alice", "device_acquire", {
    task: own.task,
    key: "mine-again",
    ...mac,
    capabilities: ["exec"],
    minutes: 1,
    maxCents: 99,
  });
  assert.equal(again.lease, own.lease);
  assert.equal(again.reused, true);
  assert.equal((await doAct(w, "alice", own, exec("echo again"))).exitCode, 0);
  await w.ok("alice", "device_release", pair(own));
  nothingLeaked(w);
});

test("a team caller keeps plan, create and status, and gains only their own Mac", async (t) => {
  const w = await world(t);
  const tools = (r: { tools: { name: string }[] }) =>
    r.tools.map((x) => x.name).sort();
  assert.deepEqual(tools(await w.rpc("carol")), [
    "device_plan",
    "session_get",
    "session_list",
    "task_create",
    "task_status",
  ]);
  await w.refused(
    "carol",
    "device_acquire",
    { task: "6d9c3c7e-1c0b-4a31-8a5d-0b9d4a0f6e11" },
    "TEAM_ACCESS_RESTRICTED",
  );
  const hint = await w.ok("carol", "device_plan", {
    ...mac,
    capabilities: ["exec"],
  });
  assert.match(hint.connect, /Connect your own Namespace account/);
  assert.equal(hint.selected, null);

  await w.connect("carol", KEY_C);
  assert(tools(await w.rpc("carol")).includes("device_act"));
  // Shared devices stay closed to her, whatever she asks for.
  const { task } = await w.ok("carol", "task_create", { key: "c", goal: "c" });
  const linux = await w.ok("carol", "device_plan", {
    os: "linux",
    kind: "vm",
    capabilities: ["files"],
    task,
  });
  assert.equal(linux.selected, null);
  assert(
    linux.offers
      .filter((o: { provider: string }) => o.provider !== "namespace")
      .every(
        (o: { reason: string }) => o.reason === "member action restricted",
      ),
  );
  await w.refused(
    "carol",
    "device_acquire",
    {
      task,
      key: "c-shared",
      os: "linux",
      kind: "vm",
      capabilities: ["files"],
      minutes: 1,
      maxCents: 99,
    },
    "MEMBER_ACTION_RESTRICTED",
  );
  assert.equal(w.created(), 0);
  const own = await w.bookMac("carol", "c-mac");
  assert.equal((await doAct(w, "carol", own, exec("echo c"))).exitCode, 0);
  // A team caller with a key is still not told she can book shared devices.
  const studio = async (who: string) =>
    (await w.realFetch(w.base + "/studio-api/who?as=" + who)).json();
  assert.deepEqual(await studio("carol"), { book: false, execute: true });
  assert.deepEqual(await studio("alice"), { book: true, execute: true });
  await w.ok("carol", "device_release", pair(own));
  // A shared lease she somehow holds (from before she was demoted) stays out
  // of reach: her calls never see the shared providers.
  const subject = w.subject("carol");
  const { task: old } = (await w.ops.call(subject, "task_create", {
    key: "old",
    goal: "old",
  })) as { task: string };
  const { lease: oldLease } = (await w.ops.call(subject, "device_acquire", {
    task: old,
    key: "old-1",
    os: "linux",
    kind: "vm",
    capabilities: ["files"],
    minutes: 1,
  })) as { lease: string };
  const stale = { task: old, lease: oldLease };
  const poke = await act(w, "carol", old, oldLease, {
    type: "write",
    path: "a.txt",
    text: "x",
  });
  assert.notEqual(poke.status, 200);
  assert.equal(poke.body.error, "PROVIDER_UNAVAILABLE");
  await w.ops.call(subject, "device_release", stale);
  nothingLeaked(w);
});

test("zero-cost, disabled bookings and a spent or broken budget never stop an own Mac", async (t) => {
  for (const mode of ["zero-cost", "off", "spent", "broken", "no-budget"]) {
    const w = await world(t, {
      env: mode === "zero-cost" ? { DEVICES_ZERO_COST: "1" } : {},
      allowBookings: mode !== "off" && mode !== "zero-cost",
      noBudget: mode === "no-budget",
    });
    await w.connect("alice", KEY);
    await w.connect("owner", KEY_B);
    if (mode === "spent")
      w.budget.reserve("fill", w.budget.status().daily.remainingCents!);
    if (mode === "broken")
      t.mock.method(w.budget, "status", () => {
        throw new Error("budget broken");
      });
    const before = mode === "broken" ? undefined : w.budget.status();
    for (const who of ["alice", "owner"]) {
      const own = await w.bookMac(who, who + "-" + mode);
      assert.equal(
        (await doAct(w, who, own, exec("echo hi"))).exitCode,
        0,
        mode,
      );
      assert.equal(
        (await w.ok(who, "device_release", pair(own))).state,
        "released",
      );
    }
    if (before) assert.deepEqual(w.budget.status(), before, mode);
    // Shared devices keep their own refusal, for someone with and without a key.
    const shared = {
      os: "linux",
      kind: "vm",
      capabilities: ["files"],
      minutes: 1,
      maxCents: 25,
    };
    for (const who of ["alice", "bob"]) {
      const { task } = await w.ok(who, "task_create", { key: "s", goal: "s" });
      const r = await w.post(who, "device_acquire", {
        ...shared,
        task,
        key: "s1",
      });
      assert.notEqual(r.status, 200, mode + who);
      assert.equal(
        r.body.error,
        mode === "spent"
          ? "SPENDING_LIMIT_REACHED"
          : mode === "broken"
            ? "BUDGET_UNAVAILABLE"
            : "BOOKINGS_DISABLED",
        mode + " " + who,
      );
      if (who === "alice" && mode !== "spent") {
        assert.equal(r.body.access.canBook, true);
        assert.equal(r.body.access.ownMacs, true);
      }
    }
    assert.equal(w.created(), 0, mode);
    nothingLeaked(w);
  }
});

test("personal bookings leave the shared ledger exactly as it was", async (t) => {
  const w = await world(t);
  await w.connect("alice", KEY);
  const before = JSON.stringify(w.budget.status());
  const own = await w.bookMac("alice", "ledger");
  await doAct(w, "alice", own, exec("date"));
  await w.ok("alice", "device_release", pair(own));
  assert.equal(JSON.stringify(w.budget.status()), before);
  // A shared booking next to it does move the ledger, by its own amount.
  const shared = await w.bookShared("alice", "shared");
  assert.notEqual(JSON.stringify(w.budget.status()), before);
  await w.ok("alice", "device_release", pair(shared));
  // Only one shared lease at a time, but a Mac alongside it is allowed.
  const first = await w.bookShared("alice", "first");
  const mac2 = await w.bookMac("alice", "second");
  await w.ok("alice", "device_release", pair(mac2));
  await w.ok("alice", "device_release", pair(first));
});

test("upload and download exist only on a person's own Mac, for every role", async (t) => {
  const w = await world(t);
  await w.connect("alice", KEY);
  await w.connect("owner", KEY_B);
  const bytes = Buffer.from("hello from shiply\n");
  const up = {
    type: "upload",
    path: "notes/a.txt",
    base64: bytes.toString("base64"),
  };
  const down = { type: "download", path: "notes/a.txt" };
  const sharedBy = {
    alice: await w.bookShared("alice", "sh-a"),
    owner: await w.bookShared("owner", "sh-o"),
  };
  for (const [who, lease] of Object.entries(sharedBy))
    for (const action of [up, down]) {
      const r = await act(w, who, lease.task, lease.lease, action);
      assert.equal(r.status, 400, who);
      assert.equal(r.body.error, "UNSUPPORTED_ACTION", who);
    }
  for (const [who, lease] of Object.entries(sharedBy))
    await w.ok(who, "device_release", pair(lease));
  for (const who of ["alice", "owner"]) {
    const own = await w.bookMac(who, "own-" + who);
    await doAct(w, who, own, up);
    await doAct(w, who, own, { ...up, append: true });
    const got = await doAct(w, who, own, down);
    assert.equal(
      Buffer.from(got.base64, "base64").toString(),
      bytes.toString() + bytes.toString(),
    );
    await w.ok(who, "device_release", pair(own));
  }
  // Bad inputs never reach a Mac.
  const own = await w.bookMac("alice", "bad");
  for (const bad of [
    { ...up, base64: "not base64!" },
    { ...up, base64: "abc" },
    { ...up, path: "a\0b" },
    { ...up, path: "" },
    { ...up, extra: 1 },
  ]) {
    const r = await act(w, "alice", own.task, own.lease, bad);
    assert.equal(r.body.error, "INVALID_INPUT");
  }
  await w.ok("alice", "device_release", pair(own));
});

test("a key cannot be disconnected while its Mac runs, and a restart still cleans up", async (t) => {
  const w = await world(t);
  await w.connect("alice", KEY);
  const own = await w.bookMac("alice", "restart");
  const box = w.accounts.get(KEY)!;
  assert.equal(w.connections.status(w.subject("alice")).macs, 1);
  assert.throws(
    () => w.connections.disconnect(w.subject("alice")),
    (e) => e instanceof Fault && e.message === "MAC_RUNNING",
  );
  // The server restarts: new connections object, new operations, same files.
  const stored = w.db.get(w.subject("alice"), own.task);
  stored.leases[0].until = Date.now() - 1;
  // And the booking reply was lost before it was saved.
  delete stored.leases[0].remote;
  stored.leases[0].state = "pending";
  w.db.save(stored);
  // A restart: the old process is gone, and a new one reads the same files.
  w.connections.close();
  const connections = new Connections(
    join(w.dir, "connections.sqlite"),
    secret,
    w.db,
    (key) => w.account(key),
  );
  t.after(() => connections.close());
  const { person } = catalogs([], {});
  const restarted = new Operations(
    w.db,
    (s) => person(connections.provider(s)).registry,
  );
  await restarted.sweep();
  assert.equal(box.boxes.size, 0);
  assert.equal(
    w.db.get(w.subject("alice"), own.task).leases[0].state,
    "released",
  );
  connections.disconnect(w.subject("alice"));
  assert.equal(connections.connected(w.subject("alice")), false);
});

test("a cancelled key closes the lease only after the Mac has shut itself down", async (t) => {
  const w = await world(t);
  await w.connect("alice", KEY);
  const own = await w.bookMac("alice", "cancelled");
  w.accounts.get(KEY)!.getError = () => connectError(16);
  const set = (ms: number) => {
    const stored = w.db.get(w.subject("alice"), own.task);
    stored.leases[0].until = Date.now() - ms;
    w.db.save(stored);
  };
  set(60_000);
  await w.ops.sweep();
  assert.equal(
    w.db.get(w.subject("alice"), own.task).leases[0].state,
    "cleanup",
  );
  set(31 * 60_000);
  await w.ops.sweep();
  const lease = w.db.get(w.subject("alice"), own.task).leases[0];
  assert.equal(lease.state, "released");
  assert.match(lease.releaseNote!, /Key cancelled/);
  const status = await w.ok("alice", "task_status", { task: own.task });
  assert.match(status.leases[0].releaseNote, /set to shut itself down/);
  w.connections.disconnect(w.subject("alice"));
  nothingLeaked(w);
});

test("Namespace refusals read as codes, create nothing to clean up, and leak no key", async (t) => {
  const w = await world(t);
  await w.connect("alice", KEY);
  const box = w.accounts.get(KEY)!;
  const attempt = async (name: string, code: string) => {
    const { task } = await w.ok("alice", "task_create", {
      key: name,
      goal: name,
    });
    const want = { ...mac, capabilities: ["exec"], minutes: 1, task };
    const plan = await w.ok("alice", "device_plan", want);
    const r = await w.post("alice", "device_acquire", {
      ...want,
      key: name,
      quoteId: plan.selected.quoteId,
      maxCents: 99,
    });
    assert.equal(r.body.error, code, name);
    return w.ok("alice", "task_status", { task });
  };
  box.createError = () => connectError(8);
  let status = await attempt("limit", "NAMESPACE_LIMIT_REACHED");
  assert.equal(status.leases[0].state, "unbooked");
  assert.match(
    (await w.post("alice", "device_acquire", { task: status.task })).body
      .nextStep ?? "",
    /./,
  );
  box.createError = () => connectError(16);
  status = await attempt("rejected", "NAMESPACE_KEY_REJECTED");
  assert.equal(status.leases[0].state, "unbooked");
  // A lost reply that still made the Mac is found by its label and deleted.
  box.createError = () => connectError(14);
  box.createCommits = true;
  await attempt("lost", "NAMESPACE_UNAVAILABLE");
  assert.equal(box.boxes.size, 0);
  nothingLeaked(w);
});

test("no key reaches any reply, audit event or error over REST and MCP", async (t) => {
  const w = await world(t);
  await w.connect("alice", KEY);
  const mcp = await w.rpc("alice");
  const names = mcp.tools.map((x: { name: string }) => x.name);
  assert(names.includes("device_act"));
  const act = mcp.tools.find((x: { name: string }) => x.name === "device_act");
  assert.match(act.description, /your own connected Mac/);
  const other = (await w.rpc("erin")).tools.find(
    (x: { name: string }) => x.name === "device_act",
  );
  assert.doesNotMatch(other.description, /own connected Mac/);
  const { task } = (
    await w.rpc("alice", "task_create", { key: "m", goal: "m" })
  ).structuredContent;
  const want = { ...mac, capabilities: ["exec"], minutes: 1, task };
  const plan = (await w.rpc("alice", "device_plan", want)).structuredContent;
  const booked = (
    await w.rpc("alice", "device_acquire", {
      ...want,
      key: "m1",
      quoteId: plan.selected.quoteId,
      maxCents: 99,
    })
  ).structuredContent;
  const run = await w.rpc("alice", "device_act", {
    task,
    lease: booked.lease,
    action: exec("echo hi"),
  });
  assert.equal(run.isError, undefined);
  await w.rpc("alice", "device_release", { task, lease: booked.lease });
  await w.rpc("erin", "task_create", { key: "x", goal: "x" });
  assert(w.events.some((e) => e.personal === true));
  assert(w.events.some((e) => e.personal === undefined));
  nothingLeaked(w);
});

// Routing, on its own.
function personalProvider(): Provider {
  const p = offline("namespace");
  p.targets = [{ ...mac, capabilities: ["exec", "files"] }];
  p.personal = true;
  p.accountTag = "own";
  delete p.rate;
  return p;
}
const sharedMac = (): Provider => {
  const p = offline("shared");
  p.targets = [{ ...mac, capabilities: ["exec", "files"] }];
  p.rate = () => ({ source: "test", fixedCents: 1 });
  p.budgetRemainingCents = () => {
    throw new Error("budget read");
  };
  return p;
};
const want: Target = { ...mac, capabilities: ["files"] };

test("routing closes shared offers without reading the budget, and keeps own ones", () => {
  const providers = new Map(
    [personalProvider(), sharedMac()].map((p) => [p.id, p]),
  );
  // The shared budget would throw if it were read.
  assert.throws(() => planOffers(providers, want, undefined, {}));
  for (const [reason, code] of [
    ["shared bookings are disabled", "BOOKINGS_DISABLED"],
    ["member action restricted", "MEMBER_ACTION_RESTRICTED"],
    ["shared budget unavailable", "BUDGET_UNAVAILABLE"],
  ]) {
    const options = { personalOnly: reason, minutes: 1 };
    const offers = planOffers(providers, want, undefined, options);
    assert.equal(offers.find((o) => o.provider === "shared")!.reason, reason);
    const own = offers.find((o) => o.provider === "namespace")!;
    assert.equal(own.reason, null);
    assert.equal(own.personal, true);
    assert.equal(selectOffer(providers, offers, options).provider, "namespace");
    // Nothing of the person's own fits: the reason names the real cause.
    const linux: Target = { os: "linux", kind: "vm", capabilities: ["files"] };
    assert.throws(
      () =>
        selectOffer(
          providers,
          planOffers(providers, linux, undefined, options),
          options,
        ),
      (e) => e instanceof Fault && e.message === code,
    );
  }
  // A configured route does not close the person's own account.
  const routed = planOffers(providers, want, "shared", {
    personalOnly: "shared bookings are disabled",
  });
  assert.equal(routed.find((o) => o.provider === "namespace")!.reason, null);
  // A strategy that wants a private device still excludes it.
  const priv = planOffers(providers, want, undefined, {
    strategy: "private-only",
    personalOnly: "shared bookings are disabled",
  }).find((o) => o.provider === "namespace")!;
  assert.equal(priv.reason, "private device required");
  // A changed quote on the person's own Mac is not blamed on the switch.
  const options = {
    personalOnly: "shared bookings are disabled",
    quoteId: "old",
  };
  assert.throws(
    () =>
      selectOffer(
        providers,
        planOffers(providers, want, undefined, options),
        options,
      ),
    (e) => e instanceof Fault && e.message === "ROUTE_CHANGED",
  );
});

test("a Mac on the person's own account is priced as an estimate that does not expire", () => {
  const providers = new Map([[personalProvider().id, personalProvider()]]);
  const [offer] = planOffers(providers, want, undefined, { minutes: 5 });
  assert.equal(offer.estimatedCents, 36);
  assert.equal(offer.reservationCents, 42);
  assert.match(offer.priceSource!, /Namespace macOS M list price/);
  assert.equal(offer.reason, null);
});

test("hasPersonal says whether a registry holds an own provider", () => {
  assert.equal(new Registry([sharedMac()]).hasPersonal, false);
  assert.equal(
    new Registry([sharedMac(), personalProvider()]).hasPersonal,
    true,
  );
});

test("the next step books an own Mac, or says how to get one", async (t) => {
  const w = await world(t, { allowBookings: false });
  const plan = (who: string) =>
    w.ok(who, "device_plan", { ...mac, capabilities: ["exec"], minutes: 15 });
  assert.match((await plan("erin")).nextStep, /Connect your own Namespace/);
  assert.match((await plan("carol")).nextStep, /Connect your own Namespace/);
  const linux = await w.ok("erin", "device_plan", {
    os: "linux",
    kind: "vm",
    capabilities: ["files"],
  });
  assert.match(linux.nextStep, /Contact the operator/);
  await w.connect("alice", KEY);
  const own = await plan("alice");
  assert.equal(own.selected.provider, "namespace");
  assert.match(own.nextStep, /task_create.*device_acquire.*maxCents/);
  // The Mac is deleted at the booked time, so idle time costs nothing.
  const idle = await w.ok("alice", "device_plan", {
    ...mac,
    capabilities: ["exec"],
    minutes: 15,
    idleSeconds: 600,
  });
  assert.equal(idle.selected.estimatedCents, 96);
  assert.equal(own.selected.estimatedCents, 96);
});

test("an own Mac screenshot is a picture over MCP and base64 over REST", async (t) => {
  const w = await world(t);
  await w.connect("alice", KEY);
  const own = await w.bookMac("alice", "shot");
  const args = { ...pair(own), action: { type: "screen" } };
  const rest = await w.ok("alice", "device_act", args);
  assert.match(rest.base64, /^iVBORw0KGgo/);
  const mcp = await w.rpc("alice", "device_act", args);
  assert.deepEqual(mcp.content[0], {
    type: "image",
    data: rest.base64,
    mimeType: "image/png",
  });
  assert.match(mcp.content[1].text, /1280x800.*pixels of this image/);
  assert.deepEqual(mcp.structuredContent, { width: 1280, height: 800 });
  assert.equal(JSON.stringify(mcp).split(rest.base64).length, 2);
  // Other results and shared devices stay as they were.
  const ran = await w.rpc("alice", "device_act", {
    ...pair(own),
    action: exec("echo hi"),
  });
  assert.equal(ran.content[0].type, "text");
});

test("busy and slow transfers say what to do without releasing", () => {
  const caller = { subject: "s", account: "s", role: "member" } as const;
  const step = (error: string) => guidance(caller, false, {}, error).nextStep;
  assert.match(step("BUSY"), /same action again\. Do not release/);
  assert.match(step("TRANSFER_TIMEOUT"), /split -b 4m.*download the parts/);
});

// A booking whose create timed out, with nothing to find yet.
async function uncertain(w: World) {
  await w.connect("alice", KEY);
  const box = w.account(KEY);
  box.createError = () => connectError(14);
  const { task } = await w.ok("alice", "task_create", { key: "u", goal: "u" });
  const want = { ...mac, capabilities: ["exec"], minutes: 1, task };
  const plan = await w.ok("alice", "device_plan", want);
  await w.refused(
    "alice",
    "device_acquire",
    { ...want, key: "u1", quoteId: plan.selected.quoteId, maxCents: 99 },
    "UNKNOWN_ALLOCATION",
  );
  box.createError = undefined;
  const lease = () => w.db.get(w.subject("alice"), task).leases[0];
  const age = (ms: number) => {
    const stored = w.db.get(w.subject("alice"), task);
    stored.leases[0].until = Date.now() - ms;
    w.db.save(stored);
  };
  return { box, task, lease, age };
}

test("a Mac that appears late after a timed out create is still deleted", async (t) => {
  const w = await world(t);
  const { box, task, lease, age } = await uncertain(w);
  age(2 * 60_000);
  await w.ops.sweep();
  assert.equal(lease().state, "cleanup");
  await w.ok("alice", "device_release", { task, lease: lease().id });
  await box.create({
    name: "late",
    label: digest(lease().allocation).slice(0, 32),
  });
  await w.ops.sweep();
  assert.equal(box.boxes.size, 0);
  assert.equal(lease().state, "released");
});

test("a create that never made a Mac is closed after 30 minutes", async (t) => {
  const w = await world(t);
  const { lease, age } = await uncertain(w);
  age(31 * 60_000);
  await w.ops.sweep();
  assert.equal(lease().state, "unbooked");
});

test("a lost stored key closes an own lease after 30 minutes and allows reconnecting", async (t) => {
  const w = await world(t);
  await w.connect("alice", KEY);
  await w.connect("bob", KEY_B);
  const armed = await w.bookMac("alice", "lost");
  const unready = await w.bookMac("bob", "lost-b");
  const file = join(w.dir, "connections.sqlite");
  const changed = new Connections(
    file,
    randomBytes(32).toString("base64"),
    w.db,
    (key) => w.account(key),
  );
  t.after(() => changed.close());
  const { person } = catalogs([], {});
  const restarted = new Operations(
    w.db,
    (s) => person(changed.provider(s)).registry,
  );
  const age = (who: string, task: string, ms: number) => {
    const stored = w.db.get(w.subject(who), task);
    stored.leases[0].until = Date.now() - ms;
    if (who === "bob") delete stored.leases[0].lastActivityAt;
    w.db.save(stored);
  };
  const lease = (who: string, task: string) =>
    w.db.get(w.subject(who), task).leases[0];
  age("alice", armed.task, 60_000);
  age("bob", unready.task, 60_000);
  await restarted.sweep();
  assert.equal(lease("alice", armed.task).state, "cleanup");
  age("alice", armed.task, 31 * 60_000);
  age("bob", unready.task, 31 * 60_000);
  await restarted.sweep();
  assert.equal(lease("alice", armed.task).state, "released");
  assert.match(
    lease("alice", armed.task).releaseNote!,
    /Stored key unavailable.*set to shut itself down/,
  );
  assert.match(lease("bob", unready.task).releaseNote!, /Check your devboxes/);
  assert.doesNotMatch(lease("bob", unready.task).releaseNote!, /shut itself/);
  changed.disconnect(w.subject("alice"));
  await changed.connect(w.subject("alice"), KEY_C);
  assert(changed.connected(w.subject("alice")));
});

test("actions on an own Mac take turns, and shared devices still refuse", async (t) => {
  const w = await world(t);
  await w.connect("alice", KEY);
  const own = await w.bookMac("alice", "turns");
  const act = (n: number) =>
    w.post("alice", "device_act", { ...pair(own), action: exec("echo " + n) });
  const all = await Promise.all([1, 2, 3, 4, 5].map(act));
  assert.deepEqual(
    all.map((r) => r.status),
    [200, 200, 200, 200, 200],
  );
  // A release that lands during an action waits for it.
  const last = act(6);
  const release = w.post("alice", "device_release", pair(own));
  await last;
  assert.equal((await release).body.state, "released");
  assert.equal(w.db.turns.size, 0);
  // The line is short, so nobody can pile up requests.
  const more = await w.bookMac("alice", "crowd");
  w.db.busy.add(more.task);
  setTimeout(() => w.db.busy.delete(more.task), 300);
  const crowd = await Promise.all(
    Array.from({ length: 12 }, () =>
      w.post("alice", "device_act", { ...pair(more), action: exec("true") }),
    ),
  );
  assert.equal(crowd.filter((r) => r.status === 200).length, 8);
  assert.equal(crowd.filter((r) => r.body.error === "BUSY").length, 4);
  const shared = await w.bookShared("alice", "shared");
  w.db.busy.add(shared.task);
  await w.refused("alice", "device_release", pair(shared), "BUSY");
  w.db.busy.delete(shared.task);
});
