import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { catalogs } from "../src/catalog.js";
import { History } from "../src/history.js";
import { offline } from "../src/offline.js";
import { Operations } from "../src/operations.js";
import { NotCreated, type Provider, type Target } from "../src/provider.js";
import { Store } from "../src/store.js";

const linux: Target = { os: "linux", kind: "vm", capabilities: ["files"] };
const hour = 60 * 60_000;

function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function provider(id: string, fixedCents: number): Provider {
  const base = offline(id);
  return {
    ...base,
    targets: [linux],
    accountTag: id,
    rate: () => ({ source: "Test", fixedCents }),
    async acquire(input) {
      input.dispatch!();
      return base.acquire(input);
    },
  };
}

test("reliability is one day, startup one week, and the median needs five", (t) => {
  const file = join(folder(t), "routing.sqlite");
  let now = Date.UTC(2026, 11, 22);
  const history = new History(file, () => now);
  t.after(() => history.close());
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(history.metrics("a", linux), {});
  history.start("a", linux, 4000, true);
  history.start("a", linux, 9000, false);
  assert.deepEqual(history.metrics("a", linux), {
    startupMs: 4000,
    reliability: 0.5,
    runs: 2,
  });
  now += 25 * hour;
  assert.deepEqual(history.metrics("a", linux), { startupMs: 4000 });
  for (let i = 0; i < 25; i++) history.start("a", linux, 1000, true);
  assert.equal(history.metrics("a", linux).runs, 20);
  for (const seconds of [10, 20, 30, 40]) history.used("a", linux, seconds);
  assert.equal(history.typicalSeconds("linux", "vm"), undefined);
  history.used("b", linux, 1000);
  assert.equal(history.typicalSeconds("linux", "vm"), 30);
  assert.equal(history.typicalSeconds("linux", "container"), undefined);
  now += 31 * 24 * hour;
  history.start("a", linux, 1, true);
  assert.equal(history.typicalSeconds("linux", "vm"), undefined);
});

test("bookings feed history, which demotes, recovers and survives a restart", async (t) => {
  const dir = folder(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 22) });
  const file = join(dir, "routing.sqlite");
  let history = new History(file);
  const db = new Store(join(dir, "tasks"));
  t.after(() => {
    history.close();
    db.close();
  });
  const flaky = provider("flaky", 1);
  const good = provider("good", 5);
  flaky.acquire = async (input) => {
    input.dispatch!();
    throw new NotCreated("FULL");
  };
  const build = () => catalogs([flaky, good], {}, undefined, history).registry;
  let registry = build();
  const ops = new Operations(db, () => registry);
  async function run(key: string) {
    const made = (await ops.call("alice", "task_create", {
      goal: "g",
      key,
    })) as any;
    const lease = (await ops.call("alice", "device_acquire", {
      ...linux,
      task: made.task,
      key,
      minutes: 5,
    })) as any;
    t.mock.timers.tick(45_000);
    await ops.call("alice", "device_release", {
      task: made.task,
      lease: lease.lease,
    });
    return lease.provider as string;
  }
  for (let i = 0; i < 6; i++) assert.equal(await run("k" + i), "good");
  // Three refusals, then it ranks last and is not tried again.
  assert.equal(history.metrics("flaky", linux).runs, 3);
  history.close();
  history = new History(file);
  registry = build();
  assert.equal(registry.select(linux).provider, "good");
  const [best] = registry.plan(linux);
  assert.equal(best.provider, "good");
  assert.equal(history.typicalSeconds("linux", "vm"), 45);
  assert.equal(registry.typicalSeconds(linux), 45);
  t.mock.timers.tick(25 * hour);
  assert.equal(registry.select(linux).provider, "flaky");
});

test("a person's own account stays out of shared history", async (t) => {
  const history = new History(join(folder(t), "routing.sqlite"));
  t.after(() => history.close());
  history.start("mine", linux, 7000, false);
  const own = { ...provider("mine", 1), personal: true };
  const wrapped = catalogs([own], {}, undefined, history).registry.get("mine");
  assert.deepEqual(wrapped.metrics!(linux), {});
  wrapped.observe!(linux, 100, true);
  wrapped.observeUse!(linux, 10);
  assert.equal(history.metrics("mine", linux).runs, 1);
});

test("a broken history never affects a booking or release", async (t) => {
  const dir = folder(t);
  writeFileSync(join(dir, "bad"), "not a database".repeat(100));
  assert.throws(() => new History(join(dir, "bad")));
  const history = new History(join(dir, "routing.sqlite"));
  history.close();
  const db = new Store(join(dir, "tasks"));
  t.after(() => db.close());
  const { registry } = catalogs([provider("cloud", 1)], {}, undefined, history);
  const ops = new Operations(db, () => registry);
  const made = (await ops.call("a", "task_create", {
    goal: "g",
    key: "k",
  })) as any;
  const lease = (await ops.call("a", "device_acquire", {
    ...linux,
    task: made.task,
    key: "k",
    minutes: 1,
  })) as any;
  assert.equal(lease.state, "ready");
  const released = (await ops.call("a", "device_release", {
    task: made.task,
    lease: lease.lease,
  })) as any;
  assert.equal(released.state, "released");
});
