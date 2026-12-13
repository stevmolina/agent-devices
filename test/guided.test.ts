import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { guided, guidedSchema } from "../src/guided.js";
import { offline } from "../src/offline.js";
import { Operations } from "../src/operations.js";
import { Fault, Registry } from "../src/provider.js";
import { Store } from "../src/store.js";

const write = { type: "write", path: "note.txt", text: "Azul" };
const read = { type: "read", path: write.path };
const checkpoint = { type: "checkpoint", include: [write.path] };
const files = guidedSchema.parse({
  key: "notes",
  goal: "Save note",
  os: "linux",
  kind: "vm",
  steps: [write, read, checkpoint],
});
const screen = guidedSchema.parse({
  key: "view",
  goal: "Check screen",
  os: "ios",
  kind: "simulator",
  model: "iphone",
  steps: [{ type: "screen" }],
});
type Call = Parameters<typeof guided>[0];

function fixture(t: TestContext, id = "fixture") {
  const dir = mkdtempSync(join(tmpdir(), "guided-"));
  const provider = offline(id);
  const registry = new Registry([provider]);
  let db = new Store(dir);
  let ops = new Operations(db, () => registry);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const calls: string[] = [];
  const call: Call = (name, body) => {
    calls.push(name);
    return ops.call("A", name, body);
  };
  return {
    provider,
    calls,
    call,
    get ops() {
      return ops;
    },
    restart() {
      db.close();
      db = new Store(dir);
      ops = new Operations(db, () => registry);
    },
  };
}

test("only bounded, typed steps and files from this run pass validation", () => {
  for (const steps of [
    [],
    Array(9).fill(write),
    [read],
    [checkpoint],
    [write, checkpoint, read],
    [{ ...write, path: "../note.txt" }],
    [{ ...write, text: "x".repeat(8193) }],
    [{ type: "tap", x: -1, y: 1 }],
    [{ type: "exec", cmd: "anything" }],
    [{ type: "screen", cmd: "anything" }],
    [{ type: "inbox_read" }],
  ])
    assert.equal(guidedSchema.safeParse({ ...files, steps }).success, false);
  for (const extra of [
    { minutes: 0 },
    { minutes: 16 },
    { model: "watch" },
    { allowCharges: "true" },
    { capabilities: ["exec"] },
    { lease: "existing" },
  ])
    assert.equal(guidedSchema.safeParse({ ...files, ...extra }).success, false);
});

test("one device, one checkpoint, private artifacts and a verified release", async (t) => {
  const f = fixture(t);
  const result = await guided(async (name, body) => {
    if (name === "device_plan" || name === "device_acquire")
      assert.deepEqual(Reflect.get(body, "capabilities"), ["files"]);
    if (name === "task_create" || name === "device_acquire")
      assert.equal(Reflect.get(body, "key"), files.key);
    if (name === "device_acquire") {
      assert.equal(Reflect.get(body, "expectedProvider"), "fixture");
      assert.equal(Reflect.get(body, "minutes"), 5);
    }
    return f.call(name, body);
  }, files);
  assert.deepEqual(f.calls, [
    "device_plan",
    "task_create",
    "task_status",
    "device_acquire",
    "device_act",
    "device_act",
    "task_checkpoint",
    "device_release",
  ]);
  assert.equal(result.state, "completed");
  assert("release" in result);
  assert.equal(result.release.state, "released");
  assert.equal(result.release.lease, result.lease);
  assert.deepEqual(
    result.results.map((s) => s.type),
    ["write", "read", "checkpoint"],
  );
  const base64 = Buffer.from(write.text).toString("base64");
  assert.equal(result.results[1].base64, base64);
  assert.equal(result.results[2].revision, 1);
  const args = { task: result.task, revision: 1, name: write.path };
  const artifact = await f.ops.call("A", "artifact_read", args);
  assert("base64" in artifact && artifact.base64 === base64);
  await assert.rejects(f.ops.call("B", "artifact_read", args), /NOT_FOUND/);
  f.restart();
  const retry = await guided(f.call, files);
  assert.deepEqual(retry, {
    task: result.task,
    state: "not_replayed",
    results: [],
  });
  assert.equal(f.calls.filter((n) => n === "device_acquire").length, 1);
  await assert.rejects(
    guided(f.call, { ...files, goal: "different" }),
    /KEY_CONFLICT/,
  );
});

test("plan rejects unsupported targets and requires explicit consent for every non-fixture ID", async (t) => {
  const f = fixture(t, "paid-stub");
  await assert.rejects(
    guided(f.call, { ...screen, model: "ipad" }),
    /UNSUPPORTED_TARGET/,
  );
  await assert.rejects(guided(f.call, screen), /CHARGES_NOT_ALLOWED/);
  assert.deepEqual(f.calls, ["device_plan", "device_plan"]);
  const result = await guided(f.call, { ...screen, allowCharges: true });
  assert.equal(result.state, "completed");
  assert.equal(
    result.results[0].base64,
    Buffer.from("simulated frame: undefined").toString("base64"),
  );
});

test("an apparent free offer cannot silently switch to a different provider", async (t) => {
  const f = fixture(t, "paid-stub");
  await assert.rejects(
    guided(
      (name, body) =>
        name === "device_plan"
          ? Promise.resolve({ offers: [{ reason: null, provider: "fixture" }] })
          : f.call(name, body),
      screen,
    ),
    /ROUTE_CHANGED/,
  );
  assert.deepEqual(f.calls, ["task_create", "task_status", "device_acquire"]);
});

test("failed checkpoint stops the run, preserves prior results and releases", async (t) => {
  const f = fixture(t);
  const input = guidedSchema.parse({
    ...files,
    steps: [{ ...write, text: "token = fake" }, checkpoint],
  });
  const result = await guided(f.call, input);
  assert("error" in result && result.error === "UNSAFE_FILE");
  assert.equal(result.state, "failed");
  assert.equal(result.results.length, 1);
  assert.equal(result.release.state, "released");
  assert.equal(f.calls.at(-1), "device_release");
  assert.equal((await guided(f.call, input)).state, "not_replayed");
});

test("a lost action reply is never retried and cleanup uncertainty wins over action failure", async (t) => {
  const f = fixture(t);
  f.provider.release = async () => false;
  const result = await guided(async (name, body) => {
    const response = await f.call(name, body);
    if (name === "device_act") throw Error("private provider detail");
    return response;
  }, files);
  assert.equal(result.state, "cleanup_pending");
  assert("stepError" in result && result.stepError === "OPERATION_FAILED");
  assert.equal(result.error, "CLEANUP_PENDING");
  assert.equal(result.release.state, "cleanup_pending");
  assert(!JSON.stringify(result).includes("private provider detail"));
  f.restart();
  assert.equal((await guided(f.call, files)).state, "not_replayed");
  assert.equal(f.calls.filter((n) => n === "device_act").length, 1);
});

test("only a matching released receipt can resolve a lost release reply", async (t) => {
  const f = fixture(t);
  const result = await guided(async (name, body) => {
    const response = await f.call(name, body);
    if (name === "device_release") throw Error("lost");
    return response;
  }, screen);
  assert.equal(result.state, "completed");
  assert.equal(f.calls.at(-1), "task_status");
  const wrong = await guided(async (name, body) => {
    const response = await f.call(name, body);
    return name === "device_release"
      ? { ...response, lease: "other" }
      : response;
  }, files);
  assert.equal(wrong.state, "cleanup_pending");
});

test("a retry never touches an unrelated active lease, even if it is the only lease", async (t) => {
  const f = fixture(t);
  const { task } = await f.call("task_create", {
    goal: files.goal,
    key: files.key,
  });
  const lease = await f.call("device_acquire", {
    task,
    key: "manual",
    os: "linux",
    kind: "vm",
    capabilities: ["files"],
    minutes: 1,
  });
  f.calls.length = 0;
  assert.deepEqual(await guided(f.call, files), {
    task,
    state: "not_replayed",
    results: [],
  });
  assert.deepEqual(f.calls, ["device_plan", "task_create", "task_status"]);
  assert.deepEqual((await f.call("task_status", { task })).leases, [lease]);
});

test("an in-flight retry cannot run or release the first caller's actions", async (t) => {
  const f = fixture(t);
  const result = await guided(async (name, body) => {
    if (name === "device_act")
      await assert.rejects(guided(f.call, screen), /BUSY/);
    return f.call(name, body);
  }, screen);
  assert.equal(result.state, "completed");
  for (const name of ["device_acquire", "device_act", "device_release"])
    assert.equal(f.calls.filter((n) => n === name).length, 1);
});

test("a delayed task_create response cannot replay after the winning call finishes", async (t) => {
  const f = fixture(t);
  const retry = await guided(async (name, body) => {
    const response = await f.call(name, body);
    if (name === "task_create")
      assert.equal((await guided(f.call, screen)).state, "completed");
    return response;
  }, screen);
  assert.equal(retry.state, "not_replayed");
  assert.equal(f.calls.filter((n) => n === "device_act").length, 1);
});

test("lost acquisition reply leaves the original booking for reconciliation, never a second purchase", async (t) => {
  const f = fixture(t);
  await assert.rejects(
    guided(async (name, body) => {
      const response = await f.call(name, body);
      if (name === "device_acquire") throw new Fault("LOST_REPLY");
      return response;
    }, files),
    /LOST_REPLY/,
  );
  f.restart();
  assert.equal((await guided(f.call, files)).state, "not_replayed");
  assert.equal(f.calls.filter((n) => n === "device_acquire").length, 1);
  assert(
    !f.calls.includes("device_act") && !f.calls.includes("device_release"),
  );
});

test("a rejected booking retries with the same task, key and pinned route", async (t) => {
  const f = fixture(t);
  const attempts: object[] = [];
  const call: Call = (name, body) => {
    if (name === "device_acquire") {
      attempts.push(body);
      if (attempts.length === 1) throw new Fault("BOOKINGS_DISABLED");
    }
    return f.call(name, body);
  };
  await assert.rejects(guided(call, screen), /BOOKINGS_DISABLED/);
  assert.equal((await guided(call, screen)).state, "completed");
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0], attempts[1]);
});

test("tap, inspect and screen run in order on a single matching model", async (t) => {
  const f = fixture(t);
  f.provider.targets.push({
    os: "android",
    kind: "emulator",
    model: "tablet",
    capabilities: ["tap", "inspect", "screen"],
  });
  const actions: string[] = [];
  f.provider.act = async (_, action) => {
    actions.push(action.type);
    if (action.type === "inspect") return { text: "Home" };
    if (action.type === "screen") return { data: Buffer.from("frame") };
    return {};
  };
  const result = await guided(
    f.call,
    guidedSchema.parse({
      ...screen,
      os: "android",
      kind: "emulator",
      model: "tablet",
      steps: [
        { type: "tap", x: 5, y: 10 },
        { type: "inspect" },
        { type: "screen" },
      ],
    }),
  );
  assert.equal(result.state, "completed");
  assert.deepEqual(actions, ["tap", "inspect", "screen"]);
  assert.equal(result.results[1].text, "Home");
  assert.equal(
    result.results[2].base64,
    Buffer.from("frame").toString("base64"),
  );
  assert.equal(result.release.state, "released");
});
