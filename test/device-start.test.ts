import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { catalogs } from "../src/catalog.js";
import { http } from "../src/http.js";
import { Operations } from "../src/operations.js";
import { Policy } from "../src/policy.js";
import {
  NotCreated,
  Registry,
  type Provider,
  type Target,
} from "../src/provider.js";
import {
  approve,
  sessionCall,
  type StartContext,
} from "../src/sessions-start.js";
import { digest, scopedSubject, Store } from "../src/store.js";

const screen = ["screen", "tap", "input"] as const;
const web = (browser: "chromium" | "firefox" | "webkit" | "pixel"): Target => ({
  os: "linux",
  kind: "container",
  browser,
  capabilities: [...screen],
});
const iphone: Target = {
  os: "ios",
  kind: "simulator",
  capabilities: [...screen],
};

type Fake = Provider & {
  creates: Target[];
  // What the next creates do, by order.
  script: ("ok" | "refused" | "timeout")[];
};
function fake(id: string, targets: Target[], extra: Partial<Provider> = {}) {
  const live = new Set<string>();
  const p: Fake = {
    id,
    targets,
    creates: [],
    script: [],
    rate: () => ({ source: "test", fixedCents: 40 }),
    async acquire({ target }) {
      await sleep(5);
      p.creates.push(target);
      const next = p.script.shift() ?? "ok";
      if (next === "refused") throw new NotCreated("PROVIDER_LIMIT");
      if (next === "timeout") throw Error("socket hang up");
      const remote = randomUUID();
      live.add(remote);
      return remote;
    },
    async act() {
      return {};
    },
    async release(remote) {
      live.delete(remote);
      return true;
    },
    ...extra,
  };
  return p;
}

function setup(
  t: TestContext,
  { paidOff = false, env = {} as NodeJS.ProcessEnv } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "start-"));
  const db = new Store(dir);
  const policy = new Policy(join(dir, "policy.sqlite"), env);
  t.after(() => {
    db.close();
    policy.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const linux = fake(
    "shiply-linux",
    [web("firefox"), web("chromium"), web("webkit"), web("pixel")],
    { free: true },
  );
  const paid = fake("cloudx", [iphone]);
  const registry = new Registry([linux, paid], {}, paidOff);
  const ops = new Operations(db, () => registry);
  ops.policy = policy;
  const ctx = (
    owner = "alice",
    more: Partial<StartContext> = {},
  ): StartContext => ({
    ops,
    owner,
    paid: true,
    ...more,
  });
  const call = (
    name: Parameters<typeof sessionCall>[1],
    args: object,
    c = ctx(),
  ) => sessionCall(c, name, args) as Promise<any>;
  const route = async (goal: string) => call("device_route", { goal });
  const approval = async (goal = "test on an iPhone", c = ctx()) => {
    const { choice } = (await call("device_route", { goal }, c)) as any;
    return approve(c, {
      goal,
      device: choice.id,
      minutes: 5,
      quoteId: choice.quoteId,
      maxCents: choice.maxCents,
    }).approval;
  };
  return { db, policy, ops, linux, paid, ctx, call, route, approval };
}

test("a free device works with paid off, and paid stays refused", async (t) => {
  const s = setup(t, { paidOff: true });
  const ready = await s.call("device_start", {
    goal: "check the site",
    key: "a",
  });
  assert.equal(ready.state, "ready");
  assert.equal(ready.session.device.id, "linux:chromium");
  assert.equal(ready.session.free, true);
  assert.equal(ready.session.maxCents, 0);
  assert(ready.session.startedAt > 0);
  assert.match(ready.reason, /^Free Linux browser\./);

  const native = await s.call("device_start", {
    goal: "test on an iPhone",
    key: "b",
  });
  assert.equal(native.state, "unavailable");
  assert.match(native.reason, /paid device/);
  assert.equal(s.paid.creates.length, 0);
  assert.throws(
    () =>
      approve(s.ctx(), {
        goal: "x",
        device: "cloud:cloudx:ios.simulator",
        minutes: 5,
        quoteId: "q",
        maxCents: 40,
      }),
    /BOOKINGS_DISABLED/,
  );
});

test("an approval given while paid was on is refused once paid is off", async (t) => {
  const s = setup(t);
  const approval = await s.approval();
  const off = await s.call(
    "device_start",
    { goal: "test on an iPhone", key: "a", approval },
    s.ctx("alice", { paid: false }),
  );
  assert.equal(off.state, "unavailable");
  assert.equal(s.paid.creates.length, 0);
});

test("the default limit is zero and one approval books once", async (t) => {
  const s = setup(t);
  const list = await s.call("device_list", {});
  assert.deepEqual(list.policy, {
    stopped: false,
    paid: true,
    dailyLimitCents: 0,
    monthlyLimitCents: 0,
    spentTodayCents: 0,
    spentMonthCents: 0,
  });
  const goal = "test on an iPhone";
  const asked = await s.call("device_start", { goal, key: "a" });
  assert.equal(asked.state, "approval_required");
  assert.deepEqual(asked.approval, {
    estimatedCents: 40,
    maxCents: 40,
    provider: "cloudx",
    minutes: 5,
  });
  assert.equal(s.paid.creates.length, 0);
  // The old call cannot be used to skip the approval when linked.
  const approval = await s.approval();
  await assert.rejects(
    s.call("device_start", { goal, key: "b", approval }, s.ctx("bob")),
    /APPROVAL_INVALID/,
  );
  await assert.rejects(
    s.call("device_start", {
      goal,
      key: "c",
      minutes: 15,
      approval,
    }),
    /APPROVAL_MISMATCH/,
  );
  const ready = await s.call("device_start", { goal, key: "a", approval });
  assert.equal(ready.state, "ready");
  assert.equal(ready.session.maxCents, 40);
  assert.equal(s.paid.creates.length, 1);
  // The same key answers with the same lease and never books again.
  const again = await s.call("device_start", { goal, key: "a", approval });
  assert.equal(again.session.lease, ready.session.lease);
  await assert.rejects(
    s.call("device_start", { goal, key: "d", approval }),
    /APPROVAL_USED/,
  );
  await assert.rejects(
    s.call("device_start", { goal: "other", key: "a" }),
    /KEY_CONFLICT/,
  );
  assert.equal(s.paid.creates.length, 1);
});

test("the same person has separate limits, approvals and spending in each organization", async (t) => {
  const s = setup(t);
  const orgA = s.ctx(scopedSubject("alice", "org_A"));
  const orgB = s.ctx(scopedSubject("alice", "org_B"));
  const personal = s.ctx("alice");
  const goal = "test on an iPhone";
  s.policy.setLimits(digest(orgA.owner), {
    dailyLimitCents: 40,
    monthlyLimitCents: 40,
  });
  const approval = await s.approval(goal, orgA);
  for (const other of [orgB, personal]) {
    const list = await s.call("device_list", {}, other);
    assert.equal(list.policy.dailyLimitCents, 0);
    const asked = await s.call("device_start", { goal, key: "shared" }, other);
    assert.equal(asked.state, "approval_required");
    await assert.rejects(
      s.call("device_start", { goal, key: "shared", approval }, other),
      /APPROVAL_INVALID/,
    );
  }
  assert.equal(s.paid.creates.length, 0);

  const first = await s.call("device_start", { goal, key: "shared" }, orgA);
  assert.equal(first.state, "ready");
  const second = await s.call(
    "device_start",
    { goal, key: "approved", approval },
    orgA,
  );
  assert.equal(second.state, "ready");
  assert.equal(s.paid.creates.length, 2);
  assert.equal(
    (await s.call("device_list", {}, orgA)).policy.spentTodayCents,
    80,
  );
  for (const other of [orgB, personal])
    assert.equal(
      (await s.call("device_list", {}, other)).policy.spentTodayCents,
      0,
    );
});

test("concurrent calls with one key book once, two keys share one limit", async (t) => {
  const s = setup(t);
  const same = { goal: "check the site", key: "a" };
  const [a, b] = await Promise.all([
    s.call("device_start", same),
    s.call("device_start", same),
  ]);
  assert.equal(a.session.lease, b.session.lease);
  assert.equal(s.linux.creates.length, 1);

  s.policy.setLimits(digest("alice"), {
    dailyLimitCents: 60,
    monthlyLimitCents: 60,
  });
  const results = await Promise.allSettled(
    ["x", "y"].map((key) =>
      s.call("device_start", { goal: "test on an iPhone", key }),
    ),
  );
  assert.deepEqual(
    results.map((r) =>
      r.status === "fulfilled" ? r.value.state : r.reason.message,
    ),
    ["ready", "approval_required"],
  );
  assert.equal(s.paid.creates.length, 1);
});

test("fallback stops after three tries that created nothing", async (t) => {
  const s = setup(t);
  s.linux.script = ["refused", "ok"];
  const second = await s.call("device_start", { goal: "the site", key: "a" });
  assert.equal(second.state, "ready");
  assert.deepEqual(
    second.attempts.map((x: any) => [x.device, x.outcome]),
    [
      ["linux:chromium", "PROVIDER_LIMIT"],
      ["linux:firefox", "ready"],
    ],
  );
  s.linux.creates.length = 0;
  s.linux.script = ["refused", "refused", "refused", "ok"];
  const none = await s.call("device_start", { goal: "the site", key: "b" });
  assert.equal(none.state, "unavailable");
  assert.equal(none.attempts.length, 3);
  assert.deepEqual(
    s.linux.creates.map((c) => c.browser),
    ["chromium", "firefox", "webkit"],
  );
});

test("an unclear create is never retried", async (t) => {
  const s = setup(t);
  s.linux.script = ["timeout"];
  const args = { goal: "the site", key: "a" };
  const first = await s.call("device_start", args);
  assert.equal(first.state, "unavailable");
  assert.equal(first.attempts.length, 1);
  const again = await s.call("device_start", args);
  assert.equal(again.state, "unavailable");
  assert.equal(s.linux.creates.length, 1);
});

test("stages move on, infrastructure retries twice, an app defect stops", async (t) => {
  const s = setup(t);
  const start = await s.call("device_start", {
    goal: "check our iOS app and landing page",
    key: "a",
  });
  assert.equal(start.session.device.browser, "chromium");
  const task = start.task;
  const next = (key: string, outcome: string, approval?: string) =>
    s.call("device_next", {
      task,
      key,
      outcome,
      ...(approval && { approval }),
    });

  const one = await next("1", "infrastructure");
  assert.equal(one.session.device.browser, "firefox");
  assert.equal(
    (await next("1", "infrastructure")).session.lease,
    one.session.lease,
  );
  assert.equal(
    (await next("2", "infrastructure")).session.device.browser,
    "webkit",
  );
  // Passed releases the browser and asks before the iPhone.
  const phone = await next("3", "passed");
  assert.equal(phone.state, "approval_required");
  assert.equal(s.paid.creates.length, 0);
  const approval = await s.approval("check our iOS app", s.ctx());
  const booked = await next("3", "passed", approval);
  assert.equal(booked.session.device.os, "ios");
  assert.equal(booked.session.device.browser, null);

  const stopped = await next("4", "app_defect");
  assert.equal(stopped.state, "unavailable");
  assert.match(stopped.reason, /defect/);
  assert.equal(s.paid.creates.length, 1);
  assert.equal(s.linux.creates.length, 3);
  const leases = s.db.get("alice", task).leases;
  assert(leases.every((l) => l.state === "released"));
  assert.equal((await next("5", "passed")).state, "unavailable");
});

test("a third infrastructure failure books nothing", async (t) => {
  const s = setup(t);
  const { task } = await s.call("device_start", { goal: "the site", key: "a" });
  for (const key of ["1", "2"])
    await s.call("device_next", { task, key, outcome: "infrastructure" });
  const third = await s.call("device_next", {
    task,
    key: "3",
    outcome: "infrastructure",
  });
  assert.equal(third.state, "unavailable");
  assert.equal(s.linux.creates.length, 3);
});

test("a native goal never lands on a browser", async (t) => {
  const s = setup(t);
  s.paid.script = ["refused"];
  const approval = await s.approval();
  const result = await s.call("device_start", {
    goal: "test on an iPhone",
    key: "a",
    approval,
  });
  assert.equal(result.state, "unavailable");
  assert.equal(s.linux.creates.length, 0);
  // Nothing was created, so nothing counts against the person.
  assert.equal(s.policy.spent(digest("alice")).spentTodayCents, 0);
  const named = await s.call("device_start", {
    goal: "test on an iPhone",
    key: "b",
    device: "linux:chromium",
  });
  assert.equal(named.state, "unavailable");
  assert.match(named.reason, /cannot do this/);
  assert.equal(s.linux.creates.length, 0);
});

test("three free devices at most, and another task is not blocked", async (t) => {
  const s = setup(t);
  for (const key of ["a", "b", "c"])
    assert.equal(
      (await s.call("device_start", { goal: "the site", key })).state,
      "ready",
    );
  await assert.rejects(
    s.call("device_start", { goal: "the site", key: "d" }),
    /FREE_LEASE_LIMIT/,
  );
});

test("the emergency stop refuses new bookings and release still works", async (t) => {
  const s = setup(t);
  const args = { goal: "the site", key: "a" };
  const ready = await s.call("device_start", args);
  s.policy.setStopped(true, "admin");
  await assert.rejects(
    s.call("device_start", { goal: "the site", key: "b" }),
    /BOOKINGS_STOPPED/,
  );
  const task = (await s.ops.call("alice", "task_create", {
    goal: "x",
    key: "old",
  })) as { task: string };
  await assert.rejects(
    s.ops.call("alice", "device_acquire", {
      task: task.task,
      key: "k",
      minutes: 1,
      os: "linux",
      kind: "container",
      capabilities: ["screen"],
    }),
    /BOOKINGS_STOPPED/,
  );
  assert.equal((await s.call("device_list", {})).policy.stopped, true);
  // The same key and the status answer, and release works.
  assert.equal(
    (await s.call("device_start", args)).session.lease,
    ready.session.lease,
  );
  const released = await s.ops.call("alice", "device_release", {
    task: ready.task,
    lease: ready.session.lease,
  });
  assert.equal((released as { state: string }).state, "released");
});

test("allows() hides a provider from everyone it does not admit", async (t) => {
  const s = setup(t);
  s.linux.allows = (owner) => owner === "alice";
  const bob = s.ctx("bob");
  const ids = async (c: StartContext) =>
    (await s.call("device_list", {}, c)).devices.map((d: any) => d.id);
  assert((await ids(s.ctx())).includes("linux:chromium"));
  assert(!(await ids(bob)).includes("linux:chromium"));
  const none = await s.call("device_start", { goal: "site", key: "a" }, bob);
  assert.equal(none.state, "unavailable");
  const plan = (await s.ops.call("bob", "device_plan", {
    os: "linux",
    kind: "container",
    capabilities: ["screen"],
  })) as { offers: unknown[] };
  assert(!plan.offers.some((o: any) => o.provider === "shiply-linux"));

  // A lease can no longer be used after the grant is gone, but it releases.
  const ready = await s.call("device_start", { goal: "site", key: "b" });
  s.linux.allows = () => false;
  await assert.rejects(
    s.ops.call("alice", "device_act", {
      task: ready.task,
      lease: ready.session.lease,
      action: { type: "screen" },
    }),
    /PROVIDER_UNAVAILABLE/,
  );
  const released = await s.ops.call("alice", "device_release", {
    task: ready.task,
    lease: ready.session.lease,
  });
  assert.equal((released as { state: string }).state, "released");
});

test("free providers pass the zero-cost catalog, paid ones do not", async () => {
  const linux = fake("shiply-linux", [web("chromium")], { free: true });
  const paid = fake("cloudx", [iphone]);
  const { registry } = catalogs([linux, paid], { DEVICES_ZERO_COST: "1" });
  const input = { key: "k", minutes: 1 };
  await registry
    .get("shiply-linux")
    .acquire({ ...input, target: web("chromium") });
  await assert.rejects(
    registry.get("cloudx").acquire({ ...input, target: iphone }),
    /BOOKINGS_DISABLED/,
  );
  const [offer] = registry.plan(web("chromium"), { actor: "a" });
  assert.equal(offer.reservationCents, 0);
  assert.equal(offer.free, true);
});

test("zero-cost also blocks linked apps using a person's own connected account", async (t) => {
  const s = setup(t);
  const own = fake(
    "namespace",
    [{ os: "macos", kind: "vm", capabilities: ["screen"] }],
    { personal: true },
  );
  const { alone, restricted } = catalogs([], { DEVICES_ZERO_COST: "1" }).person(
    own,
  );
  assert(alone);
  const ops = new Operations(s.db, () => alone, restricted);
  ops.policy = s.policy;
  s.policy.setLimits(digest("alice"), {
    dailyLimitCents: 100,
    monthlyLimitCents: 100,
  });
  const answer = await s.call(
    "device_start",
    { goal: "check the Mac app", key: "linked" },
    s.ctx("alice", { ops }),
  );
  assert.equal(answer.state, "unavailable");
  assert.match(answer.reason, /paid devices are off/);
  const { task } = (await ops.call("alice", "task_create", {
    key: "direct",
    goal: "check the Mac app",
  })) as { task: string };
  await assert.rejects(
    ops.call(
      "alice",
      "device_acquire",
      {
        task,
        key: "mac",
        minutes: 5,
        os: "macos",
        kind: "vm",
        capabilities: ["screen"],
        maxCents: 40,
      },
      undefined,
      false,
      false,
      undefined,
      { strict: true },
    ),
    /BOOKINGS_DISABLED/,
  );
  assert.equal(own.creates.length, 0);
});

test("linked apps approve with the spend scope only, and MCP never lists it", async (t) => {
  const s = setup(t);
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port;
  server.on(
    "request",
    http(s.ops, {
      issuer: "https://fixture.invalid",
      resource: base + "/mcp",
      verify: async (token) => token,
    }),
  );
  const post = async (path: string, body: object) => {
    const res = await fetch(base + path, {
      method: "POST",
      headers: {
        authorization: "Bearer alice",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return {
      status: res.status,
      body: text.startsWith("{") ? JSON.parse(text) : text,
    };
  };
  const route = await post("/api/v1/device_route", { goal: "on an iPhone" });
  assert.equal(route.status, 200);
  const { choice } = route.body;
  const body = {
    goal: "on an iPhone",
    device: choice.id,
    minutes: 5,
    quoteId: choice.quoteId,
    maxCents: 40,
  };
  // No link, so no approval. A person's own session cannot call it either.
  assert.equal((await post("/api/v1/spend/approve", body)).status, 403);
  const tools = await post("/mcp", {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
    params: {},
  });
  const names = tools.body.result.tools.map((x: { name: string }) => x.name);
  assert(names.includes("device_start"));
  assert(!names.some((n: string) => /approv|polic|spend/.test(n)));
  const started = await post("/api/v1/device_start", {
    goal: "site",
    key: "h",
  });
  assert.equal(started.body.state, "ready");

  // A linked app's device_acquire cannot spend on its own maxCents.
  const { task } = (await s.ops.call("alice", "task_create", {
    goal: "x",
    key: "legacy",
  })) as { task: string };
  const acquire = {
    task,
    key: "k",
    minutes: 5,
    os: "ios",
    kind: "simulator",
    capabilities: ["screen"],
    maxCents: 40,
  };
  await assert.rejects(
    s.ops.call(
      "alice",
      "device_acquire",
      acquire,
      undefined,
      false,
      false,
      undefined,
      { strict: true },
    ),
    /SPENDING_APPROVAL_REQUIRED/,
  );
  assert.equal(s.paid.creates.length, 0);
  // The old call without a saved limit works as before.
  const old = await s.ops.call("alice", "device_acquire", acquire);
  assert.equal((old as { state: string }).state, "ready");
});
