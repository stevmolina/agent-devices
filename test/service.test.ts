import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { offline } from "../src/offline.js";
import { Operations } from "../src/operations.js";
import { Registry, type Provider, type Target } from "../src/provider.js";
import { digest, Store } from "../src/store.js";
import { scenario } from "../src/scenario.js";

const linux: Target = { os: "linux", kind: "vm", capabilities: ["files"] };
const owner = "alice";
function setup(t: TestContext, p: Provider = offline()) {
  const dir = mkdtempSync(join(tmpdir(), "devices-"));
  const r = new Registry([p]);
  let db = new Store(dir);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    db,
    ops: new Operations(db, () => r),
    restart(fn?: () => void) {
      db.close();
      fn?.();
      db = new Store(dir);
      return new Operations(db, () => r);
    },
  };
}
async function create(ops: Operations) {
  const result = await ops.call(owner, "task_create", {
    goal: "handoff",
    key: "one",
  });
  assert("task" in result);
  return result.task;
}
async function begin(ops: Operations) {
  const task = await create(ops);
  const input = { ...linux, task, key: "first", minutes: 2 };
  const result = await ops.call(owner, "device_acquire", input);
  assert("lease" in result);
  return { task, lease: result.lease, input };
}
for (const keep of [false, true])
  test("whole handoff with grant retained = " + keep, async (t) => {
    const { ops } = setup(t);
    const r = await scenario(ops, owner, "Azul", keep);
    assert.equal(r.observed, "Azul");
    assert.deepEqual(
      r.inbox,
      keep ? { decision: "OK", calls: 2 } : { decision: "DENIED", calls: 1 },
    );
    assert.deepEqual(
      r.leases.map((l) => l.at(-1)),
      ["released", "released", "released"],
    );
    assert.equal(r.leases.length, 3);
    await assert.rejects(
      ops.call(owner, "task_resume", {
        task: r.task,
        key: "new",
        minutes: 1,
        ifRevision: 3,
      }),
      /ALREADY_COMPLETE/,
    );
  });
test("durable files, stale leases, ownership, unsupported actions and tampering", async (t) => {
  const provider = offline();
  const tablet: Target = {
    os: "android",
    kind: "emulator",
    model: "tablet",
    capabilities: ["files"],
  };
  provider.targets.push(tablet);
  const { ops, restart, dir } = setup(t, provider);
  const { task, lease, input } = await begin(ops);
  assert.equal(await create(ops), task);
  await assert.rejects(
    ops.call(owner, "task_create", { goal: "other", key: "one" }),
    /KEY_CONFLICT/,
  );
  await assert.rejects(
    ops.call(owner, "device_acquire", { ...input, minutes: 1 }),
    /KEY_CONFLICT/,
  );
  await assert.rejects(
    ops.call(owner, "device_act", {
      task,
      lease,
      action: { type: "tap", x: 0, y: 0 },
    }),
    /UNSUPPORTED_ACTION/,
  );
  const checkpoint = {
    task,
    lease,
    ifRevision: 0,
    include: ["note.txt"],
    next: "files",
  };
  await assert.rejects(
    ops.call(owner, "task_checkpoint", {
      ...checkpoint,
      include: ["../note.txt"],
    }),
    /INVALID_INPUT/,
  );
  const write = (text: string) =>
    ops.call(owner, "device_act", {
      task,
      lease,
      action: { type: "write", path: "note.txt", text },
    });
  await write("token = fake");
  await assert.rejects(
    ops.call(owner, "task_checkpoint", checkpoint),
    /UNSAFE_FILE/,
  );
  await write("a real file");
  await ops.call(owner, "task_checkpoint", checkpoint);
  await assert.rejects(
    ops.call(owner, "task_checkpoint", checkpoint),
    /STALE_REVISION/,
  );
  for (const [name, args] of [
    ["task_status", { task }],
    ["device_release", { task, lease }],
    ["artifact_read", { task, revision: 1, name: "note.txt" }],
    ["inbox_read", { task, lease }],
    ["task_checkpoint", checkpoint],
  ] as const)
    await assert.rejects(ops.call("bob", name, args), /NOT_FOUND/);
  await ops.call(owner, "device_release", { task, lease });
  const next = restart();
  const resume = {
    task,
    key: "again",
    minutes: 1,
    ifRevision: 1,
    destination: { os: "android", kind: "emulator", model: "tablet" },
  };
  const n = await next.call(owner, "task_resume", resume);
  assert("lease" in n && "target" in n);
  assert.deepEqual(n.target, tablet);
  assert.deepEqual(await next.call(owner, "task_resume", resume), n);
  await assert.rejects(
    next.call(owner, "task_resume", {
      ...resume,
      destination: { ...resume.destination, model: "foldable" },
    }),
    /KEY_CONFLICT/,
  );
  const action = { type: "read", path: "note.txt" };
  await assert.rejects(
    next.call(owner, "device_act", { task, lease, action }),
    /STALE_LEASE/,
  );
  const file = await next.call(owner, "device_act", {
    task,
    lease: n.lease,
    action,
  });
  assert(
    "base64" in file &&
      file.base64 === Buffer.from("a real file").toString("base64"),
  );
  await next.call(owner, "device_release", { task, lease: n.lease });
  const corrupt = restart(() => {
    const db = new DatabaseSync(join(dir, "tasks.sqlite"));
    db.prepare("UPDATE blobs SET data=?").run(Buffer.from("tampered"));
    db.close();
  });
  await assert.rejects(
    corrupt.call(owner, "task_resume", { ...resume, key: "retry" }),
    /INTEGRITY_FAILURE/,
  );
});
test("lost booking response blocks replacements across restart, then sweeps by label", async (t) => {
  const p = offline();
  let count = 0,
    found = false;
  p.acquire = async () => {
    count++;
    throw Error("lost");
  };
  p.reconcile = async () => (found ? "remote" : undefined);
  const { ops, restart, db } = setup(t, p);
  const task = await create(ops);
  const input = { ...linux, task, key: "first", minutes: 1 };
  await assert.rejects(
    ops.call(owner, "device_acquire", input),
    /UNKNOWN_ALLOCATION/,
  );
  const legacy = {
    task,
    key: "first",
    minutes: 1,
    ...linux,
    operation: "device_acquire",
  };
  assert.equal(
    db.get(owner, task).leases[0].fingerprint,
    digest(JSON.stringify(legacy)),
  );
  const next = restart();
  const retry = await next.call(owner, "device_acquire", input);
  assert("state" in retry && retry.state === "cleanup");
  await assert.rejects(
    next.call(owner, "device_acquire", { ...input, key: "new" }),
    /LEASE_OUTSTANDING/,
  );
  assert.equal(count, 1);
  found = true;
  await next.sweep();
  const done = await next.call(owner, "task_status", { task });
  assert("leases" in done && done.leases[0].state === "released");
});
test("one writer and expiry block actions before cleanup confirmation", async (t) => {
  const p = offline();
  const ipad: Target = {
    os: "ios",
    kind: "simulator",
    model: "ipad",
    capabilities: ["screen"],
  };
  p.targets.push(ipad, {
    ...ipad,
    model: "watch",
    capabilities: ["screen", "tap"],
  });
  const acquire = p.acquire;
  const gate = Promise.withResolvers<void>();
  let count = 0;
  p.acquire = async (a) => {
    count++;
    await gate.promise;
    return acquire(a);
  };
  p.release = async () => false;
  const { ops, db } = setup(t, p);
  const task = await create(ops);
  const input = { ...ipad, task, key: "first", minutes: 1 };
  const first = ops.call(owner, "device_acquire", input);
  await assert.rejects(ops.call(owner, "device_acquire", input), /BUSY/);
  await assert.rejects(
    ops.call(owner, "device_acquire", {
      ...input,
      model: "watch",
      key: "second",
    }),
    /BUSY/,
  );
  gate.resolve();
  const result = await first;
  assert("lease" in result && "target" in result);
  assert.deepEqual(result.target, ipad);
  assert.deepEqual(await ops.call(owner, "device_acquire", input), result);
  await assert.rejects(
    ops.call(owner, "device_acquire", { ...input, model: "watch" }),
    /KEY_CONFLICT/,
  );
  assert.equal(count, 1);
  const stored = db.get(owner, task);
  stored.leases[0].until = 0;
  db.save(stored);
  await assert.rejects(
    ops.call(owner, "inbox_read", { task, lease: result.lease }),
    /LEASE_EXPIRED/,
  );
  await ops.sweep();
  assert.equal(db.get(owner, task).leases[0].state, "cleanup");
  p.release = async () => true;
  await ops.sweep();
  assert.equal(db.get(owner, task).leases[0].state, "released");
});
test("no silent fallback from physical phones or unknown routes", () => {
  const r = new Registry([offline()], { "linux.vm": "missing" });
  assert.throws(
    () => r.select({ kind: "physical", os: "ios", capabilities: ["screen"] }),
    /UNSUPPORTED_TARGET/,
  );
  assert.throws(() => r.select(linux), /UNSUPPORTED_TARGET/);
});
test("model matching preserves legacy phone defaults and respects routes and capabilities", () => {
  const p = offline();
  const legacyIphone = p.targets.find((target) => target.os === "ios")!;
  const ipad: Target = { ...legacyIphone, model: "ipad" };
  const watch: Target = {
    ...legacyIphone,
    model: "watch",
    capabilities: ["screen", "tap"],
  };
  const android: Target = {
    os: "android",
    kind: "emulator",
    capabilities: ["screen"],
  };
  const tablet: Target = { ...android, model: "tablet" };
  const foldable: Target = { ...android, model: "foldable" };
  assert.throws(() => new Registry([p]).select(ipad), /UNSUPPORTED_TARGET/);
  p.targets.unshift(ipad, watch, tablet, foldable, android);
  const r = new Registry([p]);
  assert.equal(r.select(legacyIphone).target, legacyIphone);
  assert.equal(
    r.select({ ...legacyIphone, model: "iphone" }).target,
    legacyIphone,
  );
  assert.equal(r.select(android).target, android);
  assert.equal(r.select({ ...android, model: "phone" }).target, android);
  for (const target of [ipad, watch, tablet, foldable]) {
    assert.equal(r.select(target).target, target);
    const offers = r.plan(target);
    assert.equal(offers.filter((offer) => !offer.reason).length, 1);
    assert(offers.some((offer) => offer.reason === "wrong model"));
    assert(offers.some((offer) => offer.reason === "wrong OS or kind"));
  }
  const missing = { ...watch, capabilities: legacyIphone.capabilities };
  assert.equal(
    r.plan(missing).find((offer) => offer.target === watch)?.reason,
    "missing capability",
  );
  assert.throws(() => r.select(missing), /UNSUPPORTED_TARGET/);
  const other = offline("other");
  const routed = new Registry([p, other], { "ios.simulator": other.id });
  assert.equal(
    routed.plan(ipad).find((offer) => offer.target === ipad)?.reason,
    "disabled by route",
  );
  assert.throws(() => routed.select(ipad), /UNSUPPORTED_TARGET/);
});
test("a build failure preserves the source and retry never replays a completed build", async (t) => {
  const p = offline();
  const act = p.act;
  let builds = 0;
  p.act = async (id, a) => {
    if (a.type === "build-ios" && ++builds === 1) throw Error("lost");
    return act(id, a);
  };
  const { ops, db } = setup(t, p);
  let task = "";
  const save = db.save.bind(db);
  db.save = (v, f) => {
    task = v.id;
    save(v, f);
  };
  await assert.rejects(scenario(ops, owner, "Rio", false), /PROVIDER_FAILED/);
  assert.equal(db.get(owner, task).revision, 1);
  const args = { task, ifRevision: 1, key: randomUUID(), minutes: 1 };
  const result = await ops.call(owner, "task_resume", args);
  assert.deepEqual(await ops.call(owner, "task_resume", args), result);
  const legacy = {
    task,
    key: args.key,
    minutes: 1,
    ifRevision: 1,
    operation: "task_resume",
  };
  assert.equal(
    db.get(owner, task).leases.at(-1)?.fingerprint,
    digest(JSON.stringify(legacy)),
  );
  assert.equal(builds, 2);
});

test("studio rejects substitutions and resumes from private durable sources", async (t) => {
  const { ops, restart } = setup(t);
  const { task, lease } = await begin(ops);
  const act = (action: object) =>
    ops.call(owner, "device_act", { task, lease, action });
  const edit = () => act({ type: "studio", word: "Marea" });
  const checkpoint = (include = ["Seed.swift", "Offset.swift"]) =>
    ops.call(owner, "task_checkpoint", {
      task,
      lease,
      next: "build-ios",
      ifRevision: 0,
      include,
    });
  await assert.rejects(
    act({ type: "studio", word: '"; exit(1)' }),
    /INVALID_INPUT/,
  );
  await edit();
  for (const bad of [
    ["Offset.swift"],
    ["Seed.swift", "Seed.swift"],
    ["main.swift", "Seed.swift"],
  ])
    await assert.rejects(checkpoint(bad), /INVALID_RECIPE/);
  for (const path of ["Seed.swift", "Offset.swift"]) {
    await act({
      type: "write",
      path,
      text: 'let initialWord = "Marea"\nprint(42)\n',
    });
    await assert.rejects(checkpoint(), /INVALID_SOURCE/);
    await edit();
  }
  await checkpoint();
  const args = { task, revision: 1, name: "Seed.swift" };
  await assert.rejects(ops.call("bob", "artifact_read", args), /NOT_FOUND/);
  await ops.call(owner, "device_release", { task, lease });
  const fresh = restart();
  const artifact = await fresh.call(owner, "artifact_read", args);
  assert("base64" in artifact && artifact.base64);
  assert.equal(
    Buffer.from(artifact.base64, "base64").toString(),
    'let initialWord = "Marea"\n',
  );
  for (const n of [1, 2]) {
    const res = await fresh.call(owner, "task_resume", {
      task,
      ifRevision: n,
      key: "r" + n,
      minutes: 2,
      destination: n === 2 ? { os: "ios", kind: "simulator" } : undefined,
    });
    assert("lease" in res);
    await fresh.call(owner, "device_release", { task, lease: res.lease });
  }
  const result = await fresh.call(owner, "task_status", { task });
  assert("observed" in result && result.observed === "Marea");
  assert(result.leases.every((l) => l.state === "released"));
});

test("a limited studio preview never bypasses consent or release, even if interrupted", async (t) => {
  const { handoff } = await import("../src/handoff.js");
  const { ops } = setup(t, offline("limrun"));
  const call = (name: import("../src/schema.js").Command, args: object) =>
    ops.call(owner, name, args);
  const run = (allow: boolean) =>
    handoff(call, "Print", "preview", allow, "studio", async (ms) => {
      assert(ms > 0 && ms <= 120_000);
      throw Error("interrupt");
    });
  await assert.rejects(run(false), /allow-charges/);
  await assert.rejects(run(true), /interrupt/);
  const receipt = await run(true);
  assert.equal(receipt.observed, "Print");
  assert(
    Array.isArray(receipt.leases) &&
      receipt.leases.length === 3 &&
      receipt.leases.every((l) => l.state === "released"),
  );
});

test("a button named after the seed cannot attest to the poster", async (t) => {
  const { handoff } = await import("../src/handoff.js");
  const provider = offline();
  const act = provider.act;
  let inspections = 0;
  provider.act = async (id, action) => {
    if (action.type === "inspect" && ++inspections === 1)
      return { text: "Gallery\nSave\nExport" };
    return act(id, action);
  };
  const { ops } = setup(t, provider);
  await handoff(
    (name, body) => ops.call(owner, name, body),
    "Save",
    "control",
    false,
    "studio",
  );
  assert.equal(inspections, 2);
});

test("only the current verified Offset lease can read the export", async (t) => {
  const { handoff } = await import("../src/handoff.js");
  const p = offline("limrun");
  p.targets.find((t) => t.os === "ios")!.capabilities.push("files");
  const act = p.act;
  p.act = async (id, a) =>
    a.type === "poster-png" ? { data: Buffer.from("test") } : act(id, a);
  const { ops, db } = setup(t, p);
  const read = (subject: string, task: string, lease: string) =>
    ops.call(subject, "device_act", {
      task,
      lease,
      action: { type: "poster-png" },
    });
  let task = "",
    lease = "";
  await handoff(
    (name, body) => ops.call(owner, name, body),
    "Faro",
    "print",
    true,
    "studio",
    async () => {
      const saved = db.find(owner, "print")!;
      task = saved.id;
      lease = saved.leases.at(-1)!.id;
      await assert.rejects(read("bob", task, lease), /NOT_FOUND/);
      const res = await read(owner, task, lease);
      assert(
        "base64" in res &&
          res.base64 === Buffer.from("test").toString("base64"),
      );
    },
  );
  await assert.rejects(read(owner, task, lease), /LEASE_NOT_READY/);
  const other = await ops.call(owner, "device_acquire", {
    os: "ios",
    kind: "simulator",
    capabilities: ["screen"],
    task,
    minutes: 1,
    key: "other",
  });
  assert("lease" in other);
  await assert.rejects(read(owner, task, other.lease), /NO_STUDIO/);
  await ops.call(owner, "device_release", { task, lease: other.lease });
});
