import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { offline } from "../src/offline.js";
import { Operations } from "../src/operations.js";
import { Registry, type Provider, type Target } from "../src/provider.js";
import { Store } from "../src/store.js";

const owner = "owner";
const linux: Target = { os: "linux", kind: "vm", capabilities: ["files"] };

function setup(t: TestContext, p: Provider, idleTimeoutMs = 180_000) {
  const dir = mkdtempSync(join(tmpdir(), "leases-"));
  const db = new Store(dir);
  const registry = new Registry([p]);
  const operations = () =>
    new Operations(db, () => registry, undefined, idleTimeoutMs);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { db, operations };
}

async function create(ops: Operations, key = "task", subject = owner) {
  const result = await ops.call(subject, "task_create", {
    goal: "Use a device",
    key,
  });
  assert("task" in result);
  return result.task;
}

test("one task reuses a compatible quote without another creation or reservation", async (t) => {
  const provider = offline();
  const acquire = provider.acquire;
  const samples: Array<[number, boolean]> = [];
  let creates = 0;
  let price = 3;
  provider.rate = () => ({ source: "fixture rate", fixedCents: price });
  provider.acquire = async (input) => {
    creates++;
    return acquire(input);
  };
  provider.observe = (_target, ms, ok) => {
    samples.push([ms, ok]);
  };
  provider.actualCents = async () => 2;
  const { db, operations } = setup(t, provider);
  const ops = operations();
  const task = await create(ops);
  const plan = await ops.call(owner, "device_plan", {
    ...linux,
    task,
    minutes: 5,
  });
  assert("selected" in plan && plan.selected);
  const input = {
    ...linux,
    task,
    minutes: 5,
    key: "first",
    quoteId: plan.selected.quoteId,
  };
  const first = await ops.call(owner, "device_acquire", input);
  assert("lease" in first);
  assert.equal(first.reservationCents, 3);
  assert.equal(first.requestedQuoteId, input.quoteId);
  price = 4;
  assert.deepEqual(await ops.call(owner, "device_acquire", input), first);

  const reusePlan = await ops.call(owner, "device_plan", {
    ...linux,
    task,
    minutes: 1,
  });
  assert("selected" in reusePlan && reusePlan.selected);
  assert.equal(reusePlan.selected.reuseLease, first.lease);
  const secondInput = {
    ...input,
    minutes: 1,
    key: "second",
    quoteId: reusePlan.selected.quoteId,
  };
  const second = await ops.call(owner, "device_acquire", secondInput);
  assert("lease" in second && second.reused);
  assert.equal(second.lease, first.lease);
  assert.equal(second.until, first.until);
  assert.equal(second.reservationCents, 0);
  assert.equal(second.quoteId, secondInput.quoteId);
  assert.equal(second.key, "second");
  assert.deepEqual(
    await operations().call(owner, "device_acquire", secondInput),
    second,
  );
  await assert.rejects(
    ops.call(owner, "device_acquire", { ...secondInput, minutes: 2 }),
    /KEY_CONFLICT/,
  );
  await assert.rejects(
    ops.call("other", "device_plan", { ...linux, task }),
    /NOT_FOUND/,
  );
  const anotherTask = await create(ops, "another");
  const separate = await ops.call(owner, "device_plan", {
    ...linux,
    task: anotherTask,
    minutes: 1,
  });
  assert(
    "selected" in separate &&
      separate.selected &&
      !separate.selected.reuseLease,
  );
  const tooLong = await ops.call(owner, "device_plan", {
    ...linux,
    task,
    minutes: 6,
  });
  assert("selected" in tooLong && tooLong.selected === null);
  assert.equal(creates, 1);
  assert.equal(samples.length, 1);
  assert(samples[0][0] >= 0);
  assert.equal(samples[0][1], true);
  assert.equal(db.get(owner, task).leases.length, 1);
  const released = await ops.call(owner, "device_release", {
    task,
    lease: first.lease,
  });
  assert("lease" in released && released.state === "released");
  assert.equal(released.actualCents, 2);
});

test("stale dispatch quote stops creation and concurrent requests share the task lock", async (t) => {
  const provider = offline();
  provider.accountTag = "fixture account";
  let price = 3;
  let creates = 0;
  const gate = Promise.withResolvers<void>();
  const acquire = provider.acquire;
  provider.rate = () => ({ source: "fixture rate", fixedCents: price });
  provider.acquire = async (input) => {
    await gate.promise;
    input.dispatch!();
    creates++;
    return acquire(input);
  };
  const { db, operations } = setup(t, provider);
  const ops = operations();
  const second = operations();
  const task = await create(ops);
  const input = { ...linux, task, key: "one", minutes: 1 };
  const pending = ops.call(owner, "device_acquire", input);
  await assert.rejects(
    second.call(owner, "device_acquire", { ...input, key: "two" }),
    /BUSY/,
  );
  await second.sweep();
  const plan = await second.call(owner, "device_plan", {
    ...linux,
    task,
    minutes: 1,
  });
  assert("selected" in plan && plan.selected === null);
  price = 4;
  gate.resolve();
  await assert.rejects(pending, /ROUTE_CHANGED/);
  assert.equal(creates, 0);
  assert.equal(db.get(owner, task).leases[0].state, "unbooked");
  const result = await ops.call(owner, "device_acquire", {
    ...input,
    key: "three",
  });
  assert("lease" in result && result.state === "ready");
  assert.equal(creates, 1);
});

test("idle sweep protects work, recordings and viewers until their idle period", async (t) => {
  const provider = offline();
  provider.targets[0].capabilities.push("record");
  const act = provider.act;
  const gate = Promise.withResolvers<void>();
  provider.act = async (id, action) => {
    if (action.type === "record") return {};
    if (action.type === "write") await gate.promise;
    return act(id, action);
  };
  const { db, operations } = setup(t, provider, 1000);
  const ops = operations();
  const task = await create(ops);
  const input = { ...linux, task, key: "one", minutes: 2 };
  const result = await ops.call(owner, "device_acquire", input);
  assert("lease" in result);
  const { lease } = result;
  const record = (state: "start" | "stop") =>
    ops.call(owner, "device_act", {
      task,
      lease,
      action: { type: "record", state },
    });
  const age = () => {
    const saved = db.get(owner, task);
    saved.leases[0].lastActivityAt = Date.now() - 1500;
    db.save(saved);
  };
  const state = () => db.get(owner, task).leases[0].state;
  age();
  const work = ops.call(owner, "device_act", {
    task,
    lease,
    action: { type: "write", path: "note.txt", text: "hello" },
  });
  await ops.sweep();
  assert.equal(state(), "ready");
  gate.resolve();
  await work;
  await ops.sweep();
  assert.equal(state(), "ready");

  await record("start");
  age();
  await operations().sweep();
  assert.equal(state(), "ready");
  await assert.rejects(
    ops.call(owner, "device_acquire", {
      ...input,
      minutes: 1,
      key: "recording",
    }),
    /LEASE_OUTSTANDING/,
  );
  await record("stop");
  await ops.sweep();
  assert.equal(state(), "ready");

  age();
  const allocation = db.get(owner, task).leases[0].allocation;
  const peers = new Map([["viewer", allocation]]);
  Object.assign(ops, { activePeers: () => peers });
  await ops.sweep();
  assert.equal(state(), "ready");
  const plan = await ops.call(owner, "device_plan", {
    ...linux,
    task,
    minutes: 1,
  });
  assert("selected" in plan && plan.selected === null);
  peers.clear();
  await ops.sweep();
  assert.equal(state(), "released");
});

test("preflight cannot spend after the deadline", async (t) => {
  const provider = offline();
  provider.accountTag = "account";
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  let dispatches = 0;
  provider.acquire = async (input) => {
    t.mock.method(Date, "now", () => now + 61000);
    input.dispatch!();
    dispatches++;
    return "late";
  };
  const ops = setup(t, provider).operations();
  const task = await create(ops);
  await assert.rejects(
    ops.call(owner, "device_acquire", {
      task,
      ...linux,
      key: "delay",
      minutes: 1,
    }),
    /LEASE_EXPIRED/,
  );
  assert.equal(dispatches, 0);
});

test("reassignment blocks the previous owner and rejected actions do not reset idle time", async (t) => {
  const provider = offline();
  provider.privateOwner = owner;
  const { db, operations } = setup(t, provider, 1000);
  const ops = operations();
  const task = await create(ops);
  const booked = await ops.call(owner, "device_acquire", {
    task,
    ...linux,
    key: "local",
    minutes: 2,
  });
  assert("lease" in booked);
  const saved = db.get(owner, task);
  saved.leases[0].lastActivityAt = Date.now() - 2000;
  db.save(saved);
  provider.privateOwner = "other";
  await assert.rejects(
    ops.call(owner, "device_act", {
      task,
      lease: booked.lease,
      action: { type: "write", text: "test", path: "a.txt" },
    }),
    /ACCOUNT_CHANGED/,
  );
  await ops.sweep();
  assert.equal(db.get(owner, task).leases[0].state, "released");
});

test("retry recovers the last lease even if its reservation exhausted the budget", async (t) => {
  const { handoff } = await import("../src/handoff.js");
  const provider = offline();
  const { db, operations } = setup(t, provider);
  const ops = operations();
  let lost = false;
  const run = () =>
    handoff(
      async (name, args) => {
        const reply = await ops.call(owner, name, args);
        if (
          name === "task_resume" &&
          "ifRevision" in args &&
          args.ifRevision === 2 &&
          !lost
        ) {
          lost = true;
          provider.rate = () => undefined;
          throw new Error("lost reply");
        }
        return reply;
      },
      "Blue",
      "retry",
      false,
    );
  await assert.rejects(run(), /lost reply/);
  assert.equal(db.active().length, 1);
  assert.equal((await run()).observed, "Blue");
  assert.equal(db.active().length, 0);
});

test("two tasks cannot both take the last reservation during concurrent preflight", async (t) => {
  const { Budget } = await import("../src/budget.js");
  const { metered } = await import("../src/spending.js");
  const dir = mkdtempSync(join(tmpdir(), "route-race-"));
  const budget = new Budget(join(dir, "budget.sqlite"));
  t.after(() => {
    budget.close();
    rmSync(dir, { recursive: true, force: true });
  });
  budget.reserve("prior", 975);
  const provider = offline("agent-computer");
  provider.accountTag = "account";
  const gate = Promise.withResolvers<void>();
  let starts = 0;
  provider.acquire = async (input) => {
    await gate.promise;
    input.dispatch!();
    starts++;
    return input.key;
  };
  const ops = setup(t, metered(provider, budget)).operations();
  const tasks = await Promise.all(["a", "b"].map((key) => create(ops, key)));
  const runs = tasks.map((task) =>
    ops.call(owner, "device_acquire", {
      task,
      ...linux,
      key: "begin",
      minutes: 1,
    }),
  );
  gate.resolve();
  const results = await Promise.allSettled(runs);
  assert.equal(starts, 1);
  assert.equal(budget.status().daily.remainingCents, 0);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.match(
    results.find((r) => r.status === "rejected")!.reason.message,
    /SPENDING_LIMIT_REACHED/,
  );
});

test("Android failed or repeated recording starts never suppress idle cleanup", async (t) => {
  const p = offline();
  const target: Target = {
    os: "android",
    kind: "emulator",
    capabilities: ["record"],
  };
  p.targets = [target];
  const { db, operations } = setup(t, p, 1000);
  const ops = operations();
  let starts = 0;
  p.act = async (_, action) => {
    if (action.type === "record" && action.state === "start" && ++starts === 1)
      throw Error("start failed");
    return {};
  };
  for (const key of ["failed", "completed"]) {
    const task = await create(ops, key);
    const booked = await ops.call(owner, "device_acquire", {
      task,
      key,
      minutes: 2,
      ...target,
    });
    assert("lease" in booked);
    const record = (state: "start" | "stop") =>
      ops.call(owner, "device_act", {
        task,
        lease: booked.lease,
        action: { type: "record", state },
      });
    if (key === "failed") await assert.rejects(record("start"), /start failed/);
    else {
      await record("start");
      await record("stop");
    }
    await assert.rejects(record("start"), /RECORDING_ALREADY_ATTEMPTED/);
    const saved = db.get(owner, task);
    assert.equal(saved.leases[0].recording, false);
    saved.leases[0].lastActivityAt = Date.now() - 1500;
    db.save(saved);
    await operations().sweep();
    assert.equal(db.get(owner, task).leases[0].state, "released");
  }
  assert.equal(starts, 2);
});
