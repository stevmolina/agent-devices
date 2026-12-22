import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Budget } from "../src/budget.js";
import { catalogs } from "../src/catalog.js";
import { serverConfig } from "../src/config.js";
import { guided, guidedSchema } from "../src/guided.js";
import { http } from "../src/http.js";
import { offline } from "../src/offline.js";
import { Operations } from "../src/operations.js";
import {
  BookingConflict,
  Fault,
  NotCreated,
  Registry,
  type AndroidNeeds,
  type Provider,
  type Target,
} from "../src/provider.js";
import { decide, quotePrice, type Offer, type Rate } from "../src/routing.js";
import { schemas } from "../src/schema.js";
import { metered } from "../src/spending.js";
import { Store } from "../src/store.js";

const linux: Target = { os: "linux", kind: "vm", capabilities: ["files"] };
const emulator: Target = {
  os: "android",
  kind: "emulator",
  capabilities: ["screen"],
};
const x86: AndroidNeeds = { nativeAbis: ["x86_64"], playServices: false };
const phone: Target = { ...emulator };
const container: Target = {
  os: "android",
  kind: "container",
  capabilities: ["screen"],
  limits: { abis: ["x86_64"], playServices: false },
};

type Fake = Provider & { creates: number };
// A provider with the real default rate, a create counter and a dispatch hook.
function fake(id: string, targets: Target[], extra: Partial<Provider> = {}) {
  const base = offline(id);
  const p: Fake = {
    ...base,
    rate: undefined,
    targets,
    accountTag: id + "-key",
    creates: 0,
    async acquire(input) {
      input.dispatch!();
      p.creates++;
      return base.acquire(input);
    },
    ...extra,
  };
  return p;
}
const priced = (id: string, rate: Omit<Rate, "source">, target = linux) =>
  fake(id, [target], { rate: () => ({ ...rate, source: "Test rate" }) });
const instabox = () => fake("instabox", [linux, container]);
const computer = () => fake("agent-computer", [linux]);
const limrun = () => fake("limrun", [phone]);
const refusing = (p: Fake, error: Error = new NotCreated("NO_ROOM")) => {
  p.acquire = async (input) => {
    input.dispatch!();
    p.creates++;
    throw error;
  };
  return p;
};

function setup(t: TestContext, providers: Provider[], routes = {}) {
  const dir = mkdtempSync(join(tmpdir(), "task-routing-"));
  let db = new Store(dir);
  const registry = new Registry(providers, routes);
  let ops = new Operations(db, () => registry);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    registry,
    get db() {
      return db;
    },
    get ops() {
      return ops;
    },
    restart() {
      db.close();
      db = new Store(dir);
      ops = new Operations(db, () => registry);
    },
    async task(key = "task", owner = "alice") {
      const made = await ops.call(owner, "task_create", { goal: "Work", key });
      assert("task" in made);
      return made.task as string;
    },
  };
}
const book = async (ops: Operations, body: object, member?: object) =>
  (await ops.call("alice", "device_acquire", body, member)) as any;

test("compatibility matrix for Android containers and emulators", () => {
  const registry = new Registry([instabox(), limrun()]);
  const reason = (android?: AndroidNeeds) =>
    registry
      .plan({ ...emulator, android })
      .find((o) => o.provider === "instabox" && o.target.os === "android")!
      .reason;
  assert.equal(reason(), "app needs not declared");
  assert.equal(reason(x86), null);
  assert.equal(reason({ nativeAbis: [], playServices: false }), null);
  assert.equal(
    reason({ nativeAbis: ["arm64-v8a", "x86_64"], playServices: false }),
    null,
  );
  assert.equal(
    reason({ nativeAbis: ["arm64-v8a"], playServices: false }),
    "app has no build for this processor",
  );
  assert.equal(
    reason({ ...x86, playServices: true }),
    "app needs Google Play services",
  );
  assert.equal(
    registry.plan(linux).find((o) => o.target.os === "android")!.reason,
    "wrong OS or kind",
  );
  for (const name of ["device_plan", "device_acquire"] as const) {
    const input = {
      task: "00000000-0000-4000-8000-000000000000",
      key: "k",
      minutes: 1,
      ...linux,
      android: x86,
    };
    const { task, key, ...plan } = input;
    assert(
      !schemas[name].safeParse(name === "device_plan" ? plan : input).success,
    );
  }
  const run = {
    goal: "g",
    key: "k",
    os: "linux",
    kind: "vm",
    steps: [{ type: "screen" }],
  };
  assert(!guidedSchema.safeParse({ ...run, android: x86 }).success);
});

test("real default rates choose InstaBox only when it can run the task", () => {
  const registry = new Registry([instabox(), computer(), limrun()]);
  const vm = registry.select(linux);
  assert.equal(vm.provider, "instabox");
  assert.equal(vm.expectedCents, 0.2833);
  assert.equal(vm.estimatedCents, 1);
  assert.equal(vm.reservationCents, 10);
  const app = registry.select({ ...emulator, android: x86 });
  assert.equal(app.provider, "instabox");
  // 300 s of work and 20 s of billed boot.
  assert.equal(app.expectedCents, 0.3022);
  for (const android of [
    { ...x86, playServices: true },
    { nativeAbis: ["arm64-v8a" as const], playServices: false },
    undefined,
  ])
    assert.equal(registry.select({ ...emulator, android }).provider, "limrun");
  const hidden = registry
    .plan(emulator)
    .find((o) => o.provider === "instabox" && o.target.os === "android")!;
  assert.match(
    hidden.explanation,
    /Declare android\.nativeAbis and android\.playServices to consider it\./,
  );
  assert.equal(
    new Registry([instabox(), limrun()], {
      "android.emulator": "limrun",
    }).select({ ...emulator, android: x86 }).provider,
    "limrun",
  );
  assert.equal(
    quotePrice({ id: "instabox" }, linux, 5, 0, Date.UTC(2027, 2, 22)).stale,
    true,
  );
  assert.equal(quotePrice({ id: "instabox" }, linux, 15).reservationCents, 10);
});

test("minimums, increments and startup change the winner with the length of work", () => {
  const registry = new Registry([
    priced("minimum", { centsPerMinute: 1, minimumSeconds: 900 }),
    priced("plain", { centsPerMinute: 4, billStartup: false }),
    priced("slow-boot", { centsPerMinute: 2, startupSeconds: 120 }),
  ]);
  const winner = (expectedSeconds: number) =>
    registry.select(linux, { minutes: 15, expectedSeconds }).provider;
  assert.equal(winner(30), "plain");
  assert.equal(winner(900), "minimum");
  assert.equal(winner(240), "slow-boot");
  // Without it, every offer is priced for the whole booking.
  assert.equal(registry.select(linux, { minutes: 15 }).provider, "minimum");
  assert.equal(
    registry.select(linux, { minutes: 1, expectedSeconds: 900 }).expectedCents,
    registry.select(linux, { minutes: 1 }).expectedCents,
  );
});

test("expectedSeconds is part of the quote and history is not", () => {
  const p = priced("cloud", { centsPerMinute: 6, billStartup: false });
  let past = 0;
  let typical: number | undefined;
  p.metrics = () => (past ? { startupMs: past, reliability: 1, runs: 5 } : {});
  const registry = new Registry([p], {}, false, {
    typicalSeconds: () => typical,
  });
  const before = registry.select(linux);
  past = 90_000;
  typical = 60;
  const after = registry.select(linux, { quoteId: before.quoteId });
  assert.equal(after.quoteId, before.quoteId);
  assert.equal(after.expectedCents, 6);
  assert.equal(after.estimatedCents, 30);
  assert.throws(
    () =>
      registry.select(linux, {
        quoteId: before.quoteId,
        expectedSeconds: 60,
      }),
    /ROUTE_CHANGED/,
  );
});

test("a quote never books a higher reservation than it showed", () => {
  const p = priced("cloud", { centsPerMinute: 6 });
  const registry = new Registry([p]);
  const { quoteId } = registry.select(linux);
  p.metrics = () => ({ startupMs: 90_000, reliability: 1, runs: 5 });
  assert.throws(() => registry.select(linux, { quoteId }), /ROUTE_CHANGED/);
});

test("a negotiated rate shows members whole cents only", async (t) => {
  const s = setup(t, [
    priced("agent-computer", { centsPerMinute: 0.1234 }),
    instabox(),
  ]);
  const seen = async (member?: object) =>
    (await s.ops.call("alice", "device_plan", linux, member)) as any;
  const cents = (r: any) =>
    r.decision.alternatives.find((a: any) => a.provider === "agent-computer")
      .expectedCents;
  assert.equal(cents(await seen()), 0.617);
  assert.equal(cents(await seen({})), 1);
});

test("demotion ranks an unreliable provider last but keeps it usable", () => {
  const a = priced("cheap", { fixedCents: 1 });
  const b = priced("dear", { fixedCents: 5 });
  let measured = { reliability: 0.4, runs: 5 };
  a.metrics = () => measured;
  const registry = new Registry([a, b]);
  const [first, second] = registry.plan(linux);
  assert.equal(first.provider, "dear");
  assert.equal(second.reason, null);
  assert.match(second.explanation, /recent starts failed/);
  assert.equal(
    registry.select(linux, { strategy: "fastest" }).provider,
    "cheap",
  );
  measured = { reliability: 0.4, runs: 2 };
  assert.equal(registry.select(linux).provider, "cheap");
  measured = { reliability: 1, runs: 5 };
  assert.equal(registry.select(linux).provider, "cheap");
});

test("refresh runs before planning, is bounded, and unknown capacity blocks", async (t) => {
  const p = priced("instabox", { fixedCents: 1 });
  const other = priced("other", { fixedCents: 5 });
  let state: "unknown" | "saturated" | "available" = "unknown";
  p.availability = () => state;
  let refreshed = 0;
  p.refresh = async () => {
    refreshed++;
    state = "saturated";
  };
  const s = setup(t, [p, other]);
  const task = await s.task();
  const plan = (await s.ops.call("alice", "device_plan", linux)) as any;
  assert.equal(refreshed, 1);
  assert.equal(plan.selected.provider, "other");
  assert.equal(
    plan.offers.find((o: Offer) => o.provider === "instabox").reason,
    "provider is at capacity",
  );
  await book(s.ops, { ...linux, task, key: "a", minutes: 1 });
  assert(refreshed >= 2);
  state = "unknown";
  assert.equal(
    s.registry.plan(linux).find((o) => o.provider === "instabox")!.reason,
    "provider availability is unknown",
  );
  assert.equal(new Registry([other]).refresh(), undefined);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  p.refresh = () => new Promise(() => {});
  const stuck = s.registry.refresh()!;
  t.mock.timers.tick(6000);
  await stuck;
  p.refresh = async () => {
    throw new Error("down");
  };
  await s.registry.refresh();
  const blocked = catalogs([p], { DEVICES_ZERO_COST: "1" }).registry;
  assert.equal(blocked.refresh(), undefined);
});

test("a proven refusal moves to the next provider once, and keeps the key", async (t) => {
  for (const [name, break_] of [
    ["NotCreated", (p: Fake) => refusing(p)],
    [
      "preflight",
      (p: Fake) => {
        p.acquire = async () => {
          p.creates++;
          throw new Error("preflight says no");
        };
        return p;
      },
    ],
  ] as const) {
    await t.test(name, async (t) => {
      const first = break_(priced("first", { fixedCents: 1 }));
      const second = priced("second", { fixedCents: 5 });
      const third = priced("third", { fixedCents: 9 });
      const s = setup(t, [first, second, third]);
      const task = await s.task();
      const input = { ...linux, task, key: "k", minutes: 1 };
      const lease = await book(s.ops, input);
      assert.equal(lease.provider, "second");
      assert.equal(lease.state, "ready");
      assert.deepEqual(lease.decision.failedOver, [
        {
          provider: "first",
          error: name === "NotCreated" ? "NO_ROOM" : "PREFLIGHT_FAILED",
        },
      ]);
      assert.deepEqual(
        s.db.get("alice", task).leases.map((l) => l.state),
        ["unbooked", "ready"],
      );
      assert.deepEqual(await book(s.ops, input), lease);
      s.restart();
      assert.deepEqual(await book(s.ops, input), lease);
      await assert.rejects(
        book(s.ops, { ...input, minutes: 2 }),
        /KEY_CONFLICT/,
      );
      assert.deepEqual(
        [first.creates, second.creates, third.creates],
        [1, 1, 0],
      );
    });
  }
});

test("pins, quotes, routes and ambiguous failures never fail over", async (t) => {
  const check = async (
    t: TestContext,
    error: Error | undefined,
    extra: (registry: Registry) => object,
    expected: RegExp,
    routes = {},
  ) => {
    const first = refusing(priced("first", { fixedCents: 1 }), error);
    const second = priced("second", { fixedCents: 5 });
    const s = setup(t, [first, second], routes);
    const task = await s.task();
    await assert.rejects(
      book(s.ops, {
        ...linux,
        task,
        key: "k",
        minutes: 1,
        ...extra(s.registry),
      }),
      expected,
    );
    assert.deepEqual([first.creates, second.creates], [1, 0]);
  };
  await t.test("pin", (t) =>
    check(t, undefined, () => ({ expectedProvider: "first" }), /NO_ROOM/),
  );
  await t.test("quote", (t) =>
    check(
      t,
      undefined,
      (r) => ({ quoteId: r.select(linux, { minutes: 1 }).quoteId }),
      /NO_ROOM/,
    ),
  );
  await t.test("route", (t) =>
    check(t, undefined, () => ({}), /NO_ROOM/, { "linux.vm": "first" }),
  );
  for (const [name, error, code] of [
    ["timeout", new Error("timed out"), /PROVIDER_FAILED|UNKNOWN_ALLOCATION/],
    ["conflict", new BookingConflict("x"), /BOOKING_CONFLICT/],
    ["fault after create", new Fault("LOST_REPLY"), /LOST_REPLY|UNKNOWN_/],
  ] as const)
    await t.test(name, (t) => check(t, error, () => ({}), code));
});

test("an adapter without a dispatch hook is ambiguous", async (t) => {
  const first = priced("first", { fixedCents: 1 });
  first.accountTag = undefined;
  first.acquire = async () => {
    first.creates++;
    throw new Error("who knows");
  };
  const second = priced("second", { fixedCents: 5 });
  const s = setup(t, [first, second]);
  const task = await s.task();
  await assert.rejects(
    book(s.ops, { ...linux, task, key: "k", minutes: 1 }),
    /UNKNOWN_ALLOCATION|PROVIDER_FAILED/,
  );
  assert.equal(second.creates, 0);
});

test("the last refusal's error is kept when nothing else can take it", async (t) => {
  const first = refusing(priced("first", { fixedCents: 1 }));
  const second = refusing(
    priced("second", { fixedCents: 2 }),
    new NotCreated("ALSO_FULL"),
  );
  const s = setup(t, [first, second]);
  const task = await s.task();
  await assert.rejects(
    book(s.ops, { ...linux, task, key: "k", minutes: 1 }),
    /NO_ROOM/,
  );
  assert.deepEqual([first.creates, second.creates], [1, 1]);
});

test("the cap covers every dispatched reservation, in the shared ledger too", async (t) => {
  for (const [maxCents, books] of [
    [39, false],
    [40, true],
  ] as const) {
    await t.test(String(maxCents), async (t) => {
      const dir = mkdtempSync(join(tmpdir(), "cap-"));
      const budget = new Budget(join(dir, "budget.sqlite"));
      t.after(() => {
        budget.close();
        rmSync(dir, { recursive: true, force: true });
      });
      const first = refusing(instabox());
      const second = computer();
      const limited = [{ ...first, targets: [linux] }, second] as Provider[];
      // 10 cents for InstaBox and 25 for Agent Computer, plus 5 spare.
      const s = setup(
        t,
        limited.map((p) => metered(p, budget)),
      );
      const task = await s.task();
      const input = {
        ...linux,
        task,
        key: "k",
        minutes: 1,
        maxCents: maxCents - 5,
      };
      if (books) {
        const lease = await book(s.ops, input);
        assert.equal(lease.provider, "agent-computer");
        assert.equal(budget.status().daily.reservedCents, 35);
      } else {
        await assert.rejects(book(s.ops, input), /NO_ROOM/);
        assert.equal(second.creates, 0);
        assert.equal(budget.status().daily.reservedCents, 10);
      }
    });
  }
});

test("a failure never moves a private or own-account booking to someone else's bill", async (t) => {
  const own = refusing(priced("private", { fixedCents: 1 }));
  own.privateOwner = "alice";
  const cloud = priced("cloud", { fixedCents: 5 });
  const s = setup(t, [own, cloud]);
  const task = await s.task();
  await assert.rejects(
    book(s.ops, {
      ...linux,
      task,
      key: "k",
      minutes: 1,
      strategy: "private-only",
    }),
    /NO_ROOM/,
  );
  const mine = refusing(priced("mine", { fixedCents: 1 }));
  mine.personal = true;
  const s2 = setup(t, [mine, cloud]);
  await assert.rejects(
    book(s2.ops, { ...linux, task: await s2.task(), key: "k", minutes: 1 }),
    /NO_ROOM/,
  );
  assert.equal(cloud.creates, 0);
});

test("decision explains the choice and its savings", async (t) => {
  const s = setup(t, [instabox(), computer()]);
  const task = await s.task();
  const plan = (await s.ops.call("alice", "device_plan", {
    ...linux,
    task,
  })) as any;
  assert.equal(
    plan.decision.summary,
    "InstaBox is the cheapest that fits: about $0.003 for 5 minutes, $0.016 less than Agent Computer (85%).",
  );
  assert.deepEqual(plan.decision.savings, {
    cents: 1.6367,
    percent: 85,
    versus: "agent-computer",
  });
  assert.equal(plan.decision.basis.source, "booked");
  assert.equal(plan.decision.alternatives.length, 1);
  // Pinning the dearer one costs more, and says so.
  const pinned = (await s.ops.call("alice", "device_plan", {
    ...linux,
    expectedProvider: "agent-computer",
  })) as any;
  assert.match(pinned.decision.summary, /pinned.*more than InstaBox/);
  assert(pinned.decision.savings.cents < 0);
  const lease = await book(s.ops, {
    ...linux,
    task,
    key: "k",
    minutes: 5,
    quoteId: plan.selected.quoteId,
    expectedProvider: "instabox",
  });
  assert.equal(lease.decision.summary, plan.decision.summary);
  // Reuse compares with a new booking.
  const again = await book(s.ops, { ...linux, task, key: "r", minutes: 1 });
  assert.equal(again.decision.kind, "reuse");
  assert.equal(again.decision.expectedCents, 0);
  assert.equal(again.decision.savings.versus, "agent-computer");
  assert.match(again.decision.summary, /Reusing the running InstaBox/);
  const reuse = (await s.ops.call("alice", "device_plan", {
    ...linux,
    task,
    minutes: 1,
  })) as any;
  assert.equal(reuse.decision.kind, "reuse");
  assert(reuse.decision.savings.cents > 0);
  const only = new Registry([computer()]);
  const offers = only.plan(linux);
  const { decide } = await import("../src/routing.js");
  assert.match(
    decide(offers, offers[0], {})!.summary,
    /Agent Computer is the only provider/,
  );
  assert.equal(decide(offers, null, {}), null);
});

test("a cost limit does not hide what the choice saved", async (t) => {
  const { ops, task } = setup(t, [instabox(), limrun()]);
  const request = { ...emulator, android: x86, minutes: 5, maxCents: 10 };
  const plan = (await ops.call("alice", "device_plan", request)) as any;
  const lease = await book(ops, {
    ...request,
    task: await task(),
    key: "capped",
    quoteId: plan.selected.quoteId,
  });
  for (const { decision } of [plan, lease]) {
    assert.equal(decision.savings.versus, "limrun");
    assert.match(decision.summary, /cheapest that fits/);
    assert.equal(
      decision.alternatives[0].reason,
      "reservation exceeds your cost limit",
    );
  }
  // A cheaper offer over the limit is not reported as a saving.
  const costly = new Registry([
    priced("a", { fixedCents: 5 }),
    fake("instabox", [linux]),
  ]);
  const options = { minutes: 5, maxCents: 6 };
  const offers = costly.plan(linux, options);
  const decision = decide(offers, costly.select(linux, options), options)!;
  assert.equal(decision.savings, null);
  assert.match(decision.summary, /only provider within the cost limit/);
});

test("released leases report real use, priced at the booked rate", async (t) => {
  const s = setup(t, [instabox()]);
  const task = await s.task();
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 22) });
  const lease = await book(s.ops, { ...linux, task, key: "k", minutes: 5 });
  assert.equal(lease.usedSeconds, undefined);
  t.mock.timers.tick(90_000);
  const done = (await s.ops.call("alice", "device_release", {
    task,
    lease: lease.lease,
  })) as any;
  assert.equal(done.usedSeconds, 90);
  assert.equal(done.measuredCents, 0.085);
  assert(!JSON.stringify(done).includes("centsPerMinute"));
});

test("a late sweep does not count time after the machine deleted itself", async (t) => {
  const p = instabox();
  p.selfDeletes = true;
  const s = setup(t, [p]);
  const task = await s.task();
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 22) });
  const { lease } = await book(s.ops, { ...linux, task, key: "k", minutes: 5 });
  t.mock.timers.tick(9 * 3_600_000);
  const done = (await s.ops.call("alice", "device_release", {
    task,
    lease,
  })) as any;
  assert.equal(done.usedSeconds, 600);
});

test("a self-deleting provider's lost create is closed after its end", async (t) => {
  const p = priced("instabox", { fixedCents: 1 });
  p.selfDeletes = true;
  p.reconcile = async () => undefined;
  p.acquire = async (input) => {
    input.dispatch!();
    throw new Error("lost");
  };
  const s = setup(t, [p]);
  const task = await s.task();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  await assert.rejects(
    book(s.ops, { ...linux, task, key: "k", minutes: 1 }),
    /UNKNOWN_ALLOCATION/,
  );
  await s.ops.sweep();
  assert.equal(s.db.get("alice", task).leases[0].state, "cleanup");
  t.mock.timers.tick(32 * 60_000);
  await s.ops.sweep();
  assert.equal(s.db.get("alice", task).leases[0].state, "unbooked");
});

test("guided runs move provider only with an approved cap", async (t) => {
  for (const capped of [true, false]) {
    await t.test(String(capped), async (t) => {
      const first = refusing(priced("first", { fixedCents: 1 }));
      const second = priced("second", { fixedCents: 5 });
      const s = setup(t, [first, second]);
      const input = guidedSchema.parse({
        goal: "g",
        key: "k",
        os: "linux",
        kind: "vm",
        allowCharges: true,
        ...(capped ? { maxCents: 6 } : {}),
        steps: [{ type: "write", path: "a.txt", text: "a" }],
      });
      const run = guided(
        (name, body) => s.ops.call("alice", name, body),
        input,
      );
      if (!capped) return assert.rejects(run, /NO_ROOM/);
      const result = (await run) as any;
      assert.equal(result.state, "completed");
      assert.equal(result.provider, "second");
      assert.equal(result.decision.provider, "second");
      assert.equal(result.decision.failedOver[0].provider, "first");
    });
  }
});

test("members see no reliability, price source or private provider", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "member-routing-"));
  const db = new Store(dir);
  const budget = new Budget(join(dir, "budget.sqlite"));
  const cheap = priced("instabox", { fixedCents: 1 });
  cheap.metrics = () => ({ reliability: 0.25, runs: 8, startupMs: 1234 });
  const private_ = priced("private", { fixedCents: 0 });
  private_.privateOwner = "owner";
  const registry = new Registry([
    metered(cheap, budget),
    metered(computer(), budget),
    private_,
  ]);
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
  const resource = "http://127.0.0.1:" + addr.port + "/mcp";
  const issuer = "https://fixture.invalid";
  const realFetch = globalThis.fetch;
  t.mock.method(
    globalThis,
    "fetch",
    async (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
      String(url) === issuer + "/oauth2/userinfo"
        ? Response.json({
            sub: "alice",
            email: "alice@example.org",
            email_verified: true,
          })
        : realFetch(url, init),
  );
  server.on(
    "request",
    http(ops, {
      ...serverConfig({
        DEVICES_LIVE: "1",
        DEVICES_OWNER: "owner",
        COMPUTER_API_KEY: "x",
        DEVICES_PUBLIC_ACCESS: "1",
      }),
      issuer,
      resource,
      verify: async () => "alice",
      allowedOwner: "owner",
      allowBookings: true,
      budget,
    }),
  );
  const call = async (name: string, body: object) => {
    const response = await realFetch(
      resource.replace("/mcp", "/api/v1/" + name),
      {
        method: "POST",
        headers: {
          authorization: "Bearer t",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      },
    );
    return (await response.json()) as any;
  };
  const plan = await call("device_plan", linux);
  assert.equal(plan.selected.provider, "agent-computer");
  assert.equal(
    plan.decision.summary.startsWith("Agent Computer ranks first"),
    true,
  );
  // A pin keeps its comparison, as it does for everyone else.
  const pinned = await call("device_plan", {
    ...linux,
    expectedProvider: "agent-computer",
  });
  assert.equal(pinned.decision.savings.versus, "instabox");
  assert(pinned.decision.savings.cents < 0);
  const { task } = await call("task_create", { goal: "g", key: "t" });
  const lease = await call("device_acquire", {
    ...linux,
    task,
    key: "k",
    minutes: 1,
    maxCents: 30,
  });
  assert.equal(lease.state, "ready");
  const status = await call("task_status", { task });
  for (const seen of [plan, pinned, lease, status]) {
    const text = JSON.stringify(seen);
    assert(
      !/fail|reliab|1234|"runs"|private|priceSource|Test rate/i.test(text),
      text,
    );
  }
});

test("MCP plan, booking, status and release all show the decision", async (t) => {
  const s = setup(t, [instabox(), computer()]);
  const server = createServer();
  const client = new Client({ name: "routing", version: "1" });
  t.after(async () => {
    await client.close();
    server.closeAllConnections();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const resource = "http://127.0.0.1:" + addr.port + "/mcp";
  server.on(
    "request",
    http(s.ops, {
      issuer: "https://example.invalid",
      resource,
      verify: async () => "local",
    }),
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(resource), {
      requestInit: { headers: { authorization: "Bearer x" } },
    }),
  );
  const call = async (name: string, args: Record<string, unknown>) => {
    const reply = await client.callTool({ name, arguments: args });
    assert(!reply.isError, JSON.stringify(reply.content));
    return reply.structuredContent as any;
  };
  const request = { ...linux, minutes: 3, expectedSeconds: 60 };
  const plan = await call("device_plan", request);
  assert.equal(plan.decision.provider, "instabox");
  assert.deepEqual(plan.decision.basis, { seconds: 60, source: "caller" });
  const { task } = await call("task_create", { goal: "g", key: "t" });
  const lease = await call("device_acquire", {
    ...request,
    task,
    key: "k",
    quoteId: plan.selected.quoteId,
  });
  assert.equal(lease.decision.summary, plan.decision.summary);
  const status = await call("task_status", { task });
  assert.deepEqual(status.leases[0].decision, lease.decision);
  const released = await call("device_release", { task, lease: lease.lease });
  assert.deepEqual(released.decision, lease.decision);
  assert.equal(typeof released.usedSeconds, "number");
});
