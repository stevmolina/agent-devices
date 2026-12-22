import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { JOB, namespace } from "../src/namespace.js";
import { Operations } from "../src/operations.js";
import { Fault, Registry, type Provider } from "../src/provider.js";
import { schemas } from "../src/schema.js";
import { withRouting } from "../src/spending.js";
import { Store } from "../src/store.js";
import {
  FakeAccount,
  FakeBox,
  KEY,
  open,
  RealBox,
  STATE,
} from "./namespace-fake.js";

const code = (c: string) => (e: unknown) =>
  e instanceof Fault && e.message === c;
const fast = { pollMs: 2, pollMaxMs: 5, releaseMs: 200, commandMs: 400 };
const mac = {
  os: "macos",
  kind: "vm",
  capabilities: ["exec", "files"],
} as const;
const request = { ...mac, capabilities: [...mac.capabilities] };

// A shared provider offering the same target, which keeps the old limit.
const shared: Provider = {
  id: "shared",
  targets: [request],
  rate: () => ({ centsPerMinute: 1, source: "test" }),
  acquire: async () => "x",
  act: async () => ({}),
  release: async () => true,
};

function setup(t: TestContext) {
  const account = new FakeAccount();
  const own = namespace(KEY, "tag", open(account), fast);
  const registry = new Registry([withRouting(own), shared]);
  const dir = mkdtempSync(join(tmpdir(), "long-mac-"));
  const store = new Store(dir);
  const ops = new Operations(store, () => registry);
  t.after(() => {
    own.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { account, registry, store, ops };
}

// A booked Mac whose background commands run until the test finishes them.
async function booked(t: TestContext, minutes = 60) {
  const rig = setup(t);
  const jobs: string[] = [];
  const make = rig.account.make;
  rig.account.make = (id, label) => {
    const box = make(id, label) as FakeBox;
    box.program = (argv, b, dir) => {
      if (argv[2]?.includes("ran past its time limit")) {
        jobs.push(dir);
        b.files.set(dir + "/out", Buffer.from("building\n"));
        b.files.set(dir + "/pid", Buffer.from("1\n"));
        return "hang";
      }
      if (argv[2]?.startsWith("tail -c")) {
        b.files.set(argv[4] + "/tail", b.files.get(argv[4] + "/out")!);
        return { code: 0 };
      }
    };
    return box;
  };
  const call = (name: any, args: object) =>
    rig.ops.call("me", name, args) as Promise<any>;
  const { task } = await call("task_create", { goal: "g", key: "k" });
  const { lease } = await call("device_acquire", {
    task,
    key: "a",
    ...request,
    minutes,
  });
  const act = (action: object) =>
    call("device_act", { task, lease, action }) as Promise<any>;
  const saved = () => rig.store.get("me", task).leases[0];
  const edit = (change: (l: ReturnType<typeof saved>) => void) => {
    const copy = rig.store.get("me", task);
    change(copy.leases[0]);
    rig.store.save(copy);
  };
  const goIdle = () =>
    edit((l) => void (l.lastActivityAt = Date.now() - 10 * 60_000));
  return { ...rig, jobs, task, lease, act, saved, edit, goIdle };
}

test("only an own Mac books past 15 minutes, and its price covers it", (t) => {
  const { registry } = setup(t);
  const offers = registry.plan(request, { minutes: 120 });
  const own = offers.find((o) => o.provider === "namespace")!;
  assert.equal(own.reason, null);
  // 120 booked, one to start and one spare, at 6 cents.
  assert.equal(own.reservationCents, 122 * 6);
  assert.match(
    offers.find((o) => o.provider === "shared")!.reason!,
    /too long/,
  );
  assert.throws(
    () => registry.select(request, { minutes: 120, maxCents: 100 }),
    code("MAX_COST_EXCEEDED"),
  );
  assert.throws(
    () => registry.select(request, { minutes: 16, expectedProvider: "shared" }),
    code("INVALID_DURATION"),
  );
  assert.throws(
    () => registry.plan(request, { minutes: 121 }),
    code("INVALID_DURATION"),
  );
});

test("the request schema stops at 120 minutes and 30 per command", () => {
  const plan = (minutes: number) =>
    schemas.device_plan.safeParse({ ...request, minutes }).success;
  assert.deepEqual([plan(120), plan(121)], [true, false]);
  const start = (minutes: number) =>
    schemas.device_act.safeParse({
      task: "4d2f6f0a-6b0c-4c8e-9c53-0f3f2f5d9a11",
      lease: "4d2f6f0a-6b0c-4c8e-9c53-0f3f2f5d9a11",
      action: { type: "exec-start", cmd: "true", minutes },
    }).success;
  assert.deepEqual([start(30), start(31)], [true, false]);
});

test("a background command is started, polled and finished", async (t) => {
  const r = await booked(t);
  const { job } = await r.act({ type: "exec-start", cmd: "make", minutes: 30 });
  assert.equal(r.jobs[0], `${STATE}/${job}`);
  assert.equal(r.account.only.runs.at(-1)![4], "1800");
  assert(r.saved().command!.until > Date.now() + 30 * 60_000);
  const running = await r.act({ type: "exec-status", job });
  assert.equal(running.text, "building\n");
  assert.equal(running.exitCode, undefined);
  await assert.rejects(
    r.act({ type: "exec-start", cmd: "second" }),
    code("COMMAND_RUNNING"),
  );
  r.account.only.finish(r.jobs[0], 3);
  assert.equal((await r.act({ type: "exec-status", job })).exitCode, 3);
  assert.equal(r.saved().command, undefined);
  await assert.rejects(
    r.act({
      type: "exec-status",
      job: "4d2f6f0a-6b0c-4c8e-9c53-0f3f2f5d9a11",
    }),
    code("UNKNOWN_JOB"),
  );
});

test("the idle sweep keeps a running command, then releases", async (t) => {
  const r = await booked(t);
  await r.act({ type: "exec-start", cmd: "make", minutes: 30 });
  r.goIdle();
  await r.ops.sweep();
  assert.equal(r.saved().state, "ready");
  assert(Date.now() - r.saved().lastActivityAt! < 5000);
  // It ended unseen. One more idle period to read it, then the Mac goes.
  r.account.only.finish(r.jobs[0], 0);
  r.goIdle();
  await r.ops.sweep();
  assert.equal(r.saved().state, "ready");
  assert.equal(r.saved().command, undefined);
  r.goIdle();
  await r.ops.sweep();
  assert.equal(r.saved().state, "released");
});

test("neither the booked end nor the command limit can be outrun", async (t) => {
  const ended = await booked(t);
  await ended.act({ type: "exec-start", cmd: "make", minutes: 30 });
  ended.edit((l) => void (l.until = Date.now() - 1));
  await ended.ops.sweep();
  assert.equal(ended.saved().state, "released");

  // Past its own limit a command no longer holds an idle Mac.
  const stale = await booked(t);
  await stale.act({ type: "exec-start", cmd: "make", minutes: 1 });
  stale.goIdle();
  stale.edit((l) => void (l.command!.until = Date.now() - 1));
  await stale.ops.sweep();
  assert.equal(stale.saved().state, "released");
});

test("a command whose start reply is lost stays tracked", async (t) => {
  const r = await booked(t);
  const box = r.account.only;
  const exists = box.exists.bind(box);
  box.launchLose = () => true;
  box.exists = async () => {
    throw new Error("network down");
  };
  await assert.rejects(r.act({ type: "exec-start", cmd: "make", minutes: 30 }));
  box.launchLose = undefined;
  box.exists = exists;
  const job = r.saved().command!.job;
  const status = (await r.ops.call("me", "task_status", {
    task: r.task,
  })) as any;
  assert.equal(status.leases[0].job, job);
  r.goIdle();
  await r.ops.sweep();
  assert.equal(r.saved().state, "ready");
  assert.equal((await r.act({ type: "exec-status", job })).text, "building\n");
});

test("a command that never started holds nothing", async (t) => {
  const r = await booked(t);
  r.edit((l) => {
    l.command = {
      job: "4d2f6f0a-6b0c-4c8e-9c53-0f3f2f5d9a11",
      until: Date.now() + 60_000,
    };
  });
  await r.act({ type: "exec-start", cmd: "make" });
  assert.equal(r.jobs.length, 1);
});

const real = process.platform === "darwin" && existsSync("/bin/zsh");
test(
  "real shell: a background command reports, and stops at its limit",
  { skip: !real },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), "long-home-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(join(home, "shiply"));
    const account = new FakeAccount();
    let box!: RealBox;
    account.make = (id, l) => (box = new RealBox(id, l, home));
    const provider = namespace(KEY, "t", open(account), {
      ...fast,
      commandMs: 10_000,
    });
    t.after(() => provider.close());
    const label = "a".repeat(32);
    await account.create({ name: "n", label });
    const handle = `mac:${box.id}:${label}`;
    const poll = async (job: string) => {
      for (let i = 0; i < 100; i++) {
        const status = await provider.act(handle, {
          type: "exec-status",
          job,
        });
        if (status.exitCode !== undefined) return status;
        await new Promise((done) => setTimeout(done, 100));
      }
      throw new Error("never finished");
    };
    const quick = await provider.act(handle, {
      type: "exec-start",
      job: randomUUID(),
      cmd: `echo "it's $((1+2))"; echo oops >&2; exit 7`,
    });
    assert.deepEqual(await poll(quick.job!), {
      job: quick.job,
      text: "it's 3\noops\n",
      exitCode: 7,
    });
  },
);

test(
  "real shell: the time limit stops the command and a detached child",
  { skip: !real },
  (t) => {
    const home = mkdtempSync(join(tmpdir(), "long-limit-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(join(home, "shiply"));
    // The subshell exits at once, so its sleep loses its parent.
    const cmd = '(sleep 41 & echo $! > "$HOME/pid"); sleep 42';
    const run = spawnSync("/bin/sh", ["-c", JOB, "sh", "2", cmd], {
      env: { HOME: home, PATH: process.env.PATH },
      encoding: "utf8",
      timeout: 20_000,
    });
    assert.equal(run.status, 137);
    assert.match(run.stdout, /ran past its time limit/);
    const pid = Number(readFileSync(join(home, "pid"), "utf8"));
    assert.throws(() => process.kill(pid, 0));
  },
);
