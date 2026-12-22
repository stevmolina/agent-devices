import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { guided, guidedSchema } from "../src/guided.js";
import { offline } from "../src/offline.js";
import { Operations } from "../src/operations.js";
import {
  Fault,
  NotCreated,
  Registry,
  type Provider,
  type Target,
} from "../src/provider.js";
import type { Rate } from "../src/routing.js";
import { Store } from "../src/store.js";

const linux: Target = { os: "linux", kind: "vm", capabilities: ["files"] };

type Fake = Provider & { creates: number };
function priced(id: string, rate: Omit<Rate, "source">) {
  const base = offline(id);
  const p: Fake = {
    ...base,
    rate: () => ({ ...rate, source: "Test rate" }),
    targets: [linux],
    accountTag: id + "-key",
    creates: 0,
    async acquire(input) {
      input.dispatch!();
      p.creates++;
      return base.acquire(input);
    },
  };
  return p;
}
const refusing = (p: Fake, error: Error = new NotCreated("NO_ROOM")) => {
  p.acquire = async (input) => {
    input.dispatch!();
    p.creates++;
    throw error;
  };
  return p;
};

function setup(t: TestContext, providers: Provider[], routes = {}) {
  const dir = mkdtempSync(join(tmpdir(), "failover-"));
  let db = new Store(dir);
  const registry = new Registry(providers, routes);
  let ops = new Operations(db, () => registry);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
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
    async task() {
      const made = await ops.call("alice", "task_create", {
        goal: "Work",
        key: "task",
      });
      assert("task" in made);
      return made.task as string;
    },
  };
}
const book = async (ops: Operations, body: object) =>
  (await ops.call("alice", "device_acquire", body)) as any;

test("acquisition shows who refused, why switching was safe, who took over and the reservation impact", async (t) => {
  const first = refusing(priced("first", { fixedCents: 1 }));
  const second = priced("second", { fixedCents: 5 });
  const s = setup(t, [first, second]);
  const task = await s.task();
  const input = { ...linux, task, key: "k", minutes: 1 };

  const lease = await book(s.ops, input);
  assert.equal(lease.provider, "second");
  assert.equal(lease.state, "ready");
  // The decision keeps its old shape.
  assert.deepEqual(lease.decision.failedOver, [
    { provider: "first", error: "NO_ROOM" },
  ]);
  assert.equal(lease.recovery.tookOver, "second");
  assert.equal(lease.recovery.tookOverReservationCents, 5);
  assert.equal(lease.recovery.refusedReservationCents, 1);
  assert.deepEqual(
    lease.recovery.refused.map((r: any) => ({
      provider: r.provider,
      error: r.error,
      safety: r.safety,
      dispatched: r.dispatched,
      reservationCents: r.reservationCents,
    })),
    [
      {
        provider: "first",
        error: "NO_ROOM",
        safety: "not_created",
        dispatched: true,
        reservationCents: 1,
      },
    ],
  );
  assert.match(lease.recovery.refused[0].safetyReason, /created nothing/);
  assert.match(lease.recovery.summary, /first refused \(NO_ROOM\)/);
  assert.match(lease.recovery.summary, /second took over/);
  assert.match(lease.recovery.summary, /reserved 1 cent\..*reserves 5 cents/);

  // The same record survives status, a restart, an idempotent retry
  // and release, and the refused lease itself claims no takeover.
  const status = (await s.ops.call("alice", "task_status", { task })) as any;
  assert.deepEqual(
    status.leases.map((l: any) => [l.provider, l.state, !!l.recovery]),
    [
      ["first", "unbooked", false],
      ["second", "ready", true],
    ],
  );
  assert.deepEqual(status.leases[1].recovery, lease.recovery);
  s.restart();
  assert.deepEqual(await book(s.ops, input), lease);
  const released = (await s.ops.call("alice", "device_release", {
    task,
    lease: lease.lease,
  })) as any;
  assert.equal(released.state, "released");
  assert.deepEqual(released.recovery, lease.recovery);
});

test("a preflight refusal is shown as never dispatched", async (t) => {
  const first = priced("first", { fixedCents: 1 });
  first.acquire = async () => {
    first.creates++;
    throw new Error("preflight says no, token abc123");
  };
  const second = priced("second", { fixedCents: 5 });
  const s = setup(t, [first, second]);
  const task = await s.task();
  const lease = await book(s.ops, { ...linux, task, key: "k", minutes: 1 });
  assert.equal(lease.provider, "second");
  assert.equal(lease.recovery.refused[0].safety, "preflight");
  assert.equal(lease.recovery.refused[0].dispatched, false);
  assert.equal(lease.recovery.refusedReservationCents, 0);
  assert.equal(lease.recovery.refused[0].error, "PREFLIGHT_FAILED");
  assert.match(lease.recovery.refused[0].safetyReason, /before a create/);
  assert(!JSON.stringify(lease).includes("abc123"));
});

test("a raw provider message never reaches the failover record", async (t) => {
  const first = refusing(
    priced("first", { fixedCents: 1 }),
    new NotCreated("denied for account secret@example.com with key xyz"),
  );
  const second = priced("second", { fixedCents: 5 });
  const s = setup(t, [first, second]);
  const task = await s.task();
  const lease = await book(s.ops, { ...linux, task, key: "k", minutes: 1 });
  assert.equal(lease.provider, "second");
  assert.equal(lease.recovery.refused[0].error, "PROVIDER_REFUSED");
  assert.equal(lease.decision.failedOver[0].error, "PROVIDER_REFUSED");
  const shown = JSON.stringify(lease);
  assert(!shown.includes("secret@example.com") && !shown.includes("xyz"));
});

test("unsafe and pinned refusals never switch provider", async (t) => {
  // Failure after dispatch with no proof nothing was created.
  const first = priced("first", { fixedCents: 1 });
  first.acquire = async (input) => {
    input.dispatch!();
    first.creates++;
    throw new Error("timed out");
  };
  const second = priced("second", { fixedCents: 5 });
  const s = setup(t, [first, second]);
  const task = await s.task();
  await assert.rejects(
    book(s.ops, { ...linux, task, key: "k", minutes: 1 }),
    /PROVIDER_FAILED|UNKNOWN_ALLOCATION/,
  );
  assert.deepEqual([first.creates, second.creates], [1, 0]);

  // A pinned provider is never replaced either.
  const pinnedFirst = refusing(priced("first", { fixedCents: 1 }));
  const pinnedSecond = priced("second", { fixedCents: 5 });
  const s2 = setup(t, [pinnedFirst, pinnedSecond]);
  await assert.rejects(
    book(s2.ops, {
      ...linux,
      task: await s2.task(),
      key: "k",
      minutes: 1,
      expectedProvider: "first",
    }),
    /NO_ROOM/,
  );
  assert.deepEqual([pinnedFirst.creates, pinnedSecond.creates], [1, 0]);
});

test("guided task runs show the failover and only move with an approved cap", async (t) => {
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
      if (!capped) {
        await assert.rejects(run, /NO_ROOM/);
        assert.equal(second.creates, 0);
        return;
      }
      const result = (await run) as any;
      assert.equal(result.state, "completed");
      assert.equal(result.provider, "second");
      assert.equal(result.recovery.tookOver, "second");
      assert.equal(result.recovery.refused[0].provider, "first");
      assert.equal(result.recovery.refused[0].safety, "not_created");
      assert.equal(result.recovery.refusedReservationCents, 1);
      assert.equal(result.recovery.tookOverReservationCents, 5);
      assert(!JSON.stringify(result).includes("Test rate"));
    });
  }
});

test("a run without failover carries no recovery record", async (t) => {
  const only = priced("only", { fixedCents: 1 });
  const s = setup(t, [only]);
  const task = await s.task();
  const lease = await book(s.ops, { ...linux, task, key: "k", minutes: 1 });
  assert.equal("recovery" in lease, false);
  const result = (await guided(
    (name, body) => s.ops.call("alice", name, body),
    guidedSchema.parse({
      goal: "g",
      key: "g1",
      os: "linux",
      kind: "vm",
      allowCharges: true,
      maxCents: 6,
      steps: [{ type: "write", path: "a.txt", text: "a" }],
    }),
  )) as any;
  assert.equal(result.state, "completed");
  assert.equal("recovery" in result, false);
});

test("sanitiser keeps bare codes and drops everything else", async () => {
  const { sanitizeRefusalError } = await import("../src/recovery.js");
  assert.equal(sanitizeRefusalError(new Fault("NO_ROOM")), "NO_ROOM");
  assert.equal(
    sanitizeRefusalError(new Fault("leak: hunter2"), "not_created"),
    "PROVIDER_REFUSED",
  );
  assert.equal(
    sanitizeRefusalError(new Error("boom"), "preflight"),
    "PREFLIGHT_FAILED",
  );
});
