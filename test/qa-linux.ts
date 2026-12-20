import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { catalogs } from "../src/catalog.js";
import { serverConfig } from "../src/config.js";
import { http } from "../src/http.js";
import { Operations } from "../src/operations.js";
import { offline } from "../src/offline.js";
import { Store as DeviceStore } from "../src/store.js";
import { Store } from "../src/qa/store.js";
import { browsers } from "../src/qa/humboldt.js";
import { coordinate, changedFiles, userFolder } from "../src/qa/linux-first.js";
import { defaultParts, Engine } from "../src/qa/engine.js";
import { linuxReport, request, retryTargets } from "../src/qa/linux-report.js";
import { compareRuns } from "../src/qa/report.js";
import { simulate } from "../src/qa/simulated.js";
import { fakeDriver } from "./qa-fake-driver.js";
import { playable } from "../src/qa/video.js";
import { bookIphone } from "../src/qa/devices.js";

process.umask(0o077);
process.env.DEVICES_ZERO_COST = "1";
const { user, compare } = request.parse({
  user: process.env.QA_USER ?? "demo",
  compare: process.env.QA_RUN,
});
process.env.QA_STEP_PAUSE_MS ??= "950";
const runId =
  compare ??
  (await linuxReport(".devices/linux", { user }, changedFiles)).run.id;
const store = new Store(userFolder(".devices/linux", user));
const run = await store.run(runId);
const folder = store.runFolder(runId);
console.log("Evidence", join(folder, "index.html"));
const root = mkdtempSync(".devices/verify-");
const linux = async () => run;
const opts = { user: "a", dailyCents: 40 };
const ios = ["ios/Home.swift"];
const android = ["android/Home.kt"];

for (const [i, target] of browsers.entries())
  test(`0${i + 1} Linux ${target}`, async () => {
    assert.equal(run.status, "finished");
    const cell = run.cells.find((c) => c.target === target)!;
    assert.equal(cell.verdict, "passed", cell.reason);
    assert.equal(cell.attempts.length, 1);
    assert.equal(
      cell.environment?.kind,
      i < 3 ? "browser" : "browser-emulation",
    );
    assert.match(cell.environment!.os, /^linux /);
    assert.equal(
      cell.environment!.engine.split(" ")[0],
      ["chromium", "firefox", "webkit", "chromium", "webkit", "chromium"][i],
    );
    assert.equal(
      cell.environment!.viewport.width,
      [1280, 1280, 1280, 393, 390, 320][i],
    );
    const a = cell.attempts[0];
    assert.equal(a.checks.length, 11);
    assert(a.checks.every((c) => c.status === "matched"));
    assert.deepEqual(
      a.checks
        .filter((c) => ["inicio", "agenda", "saldo"].includes(c.id))
        .map((c) => c.actual),
      ["9", "7", "9"],
    );
    assert.equal(a.steps.length, 8);
    for (const s of a.steps)
      assert.equal(
        readFileSync(join(folder, s.screenshot!)).toString("hex", 0, 8),
        "89504e470d0a1a0a",
      );
    assert(
      cell.evidenceComplete &&
        a.video &&
        (await playable(join(folder, a.video))),
    );
    assert.equal(statSync(folder).mode & 0o077, 0);
    assert(readFileSync(join(folder, "index.html"), "utf8").includes(a.video));
  });

test("07 web changes stay on Linux, CLI rejects commands", async () => {
  assert(Array.isArray(changedFiles()));
  assert(
    !request.safeParse({ user: "a", start: { argv: ["untrusted"] } }).success,
  );
  assert.equal(
    (await coordinate(root, opts, ["src/web.ts", "style.css"], linux)).status,
    "linux-only",
  );
});
test("08 Android alone", async () => {
  const plan = await coordinate(root, opts, android, linux);
  assert.deepEqual(
    plan.jobs.map((j) => j.os),
    ["android"],
  );
  assert.equal(plan.cents, 4);
});
test("09 iOS build ready skips Mac", async () => {
  const plan = await coordinate(
    root,
    { ...opts, iosBuildReady: true },
    ios,
    linux,
  );
  assert.deepEqual(
    plan.jobs.map((j) => j.os),
    ["ios"],
  );
});
test("10 shared native needs one build and two mobile targets", async () => {
  const plan = await coordinate(
    root,
    opts,
    ["shared/native/Card.ts", "app.native.tsx"],
    linux,
  );
  assert.deepEqual(
    plan.jobs.map((j) => j.os),
    ["macos", "ios", "android"],
  );
  assert.equal(plan.minutes, 6);
  assert(plan.jobs.every((j) => j.why && j.explanation));
  assert("sessions" in plan);
  assert(plan.sessions?.every((s) => s.active === 0));
});
test("11 missing recording halts escalation", async () => {
  const copy = structuredClone(run);
  copy.cells[0].evidenceComplete = false;
  const decision = await coordinate(root, opts, ios, async () => copy);
  assert.equal(decision.status, "stopped");
  assert.deepEqual(decision.jobs, []);
});
test("12 NoMac simulated session, capacity and duration", async () => {
  const sim = simulate("nomac");
  const input = { target: sim.provider.targets[1], key: "mac", minutes: 1 };
  await assert.rejects(
    sim.provider.acquire({ ...input, minutes: 6 }),
    /DURATION_LIMIT/,
  );
  const remote = await sim.provider.acquire(input);
  await assert.rejects(
    sim.provider.acquire({ ...input, key: "other" }),
    /CAPACITY/,
  );
  await sim.provider.act(remote, {
    type: "build-ios",
    source: Buffer.alloc(0),
  });
  assert(await sim.provider.release(remote));
  assert(await sim.provider.release(remote));
  assert.deepEqual(sim.events, [
    "acquire:macos",
    "simulate:build-ios",
    "release:end",
  ]);
});
test("13 Run Cloud simulated Android releases before reporting", async () => {
  const plan = await coordinate(
    root,
    { ...opts, rates: { runCloud: 1.5 } },
    android,
    linux,
  );
  assert.equal(plan.cents, 3);
  assert("sessions" in plan);
  assert.deepEqual(
    plan.sessions?.find((s) => s.provider === "runCloud")?.events,
    ["acquire:android", "simulate:inspect", "release:end"],
  );
});
test("14 cheaper simulated iOS route wins with no real provider", async () => {
  const plan = await coordinate(
    root,
    { ...opts, iosBuildReady: true, rates: { nomac: 4, runCloud: 1 } },
    ios,
    linux,
  );
  assert.equal(plan.jobs[0].provider, "runCloud");
  assert("native" in plan);
  assert.equal(plan.cents, 2);
  assert.equal(plan.native, "pending");
});
test("15 driver error closes session and stops escalation", async (t) => {
  let closed = 0;
  const server = createServer((_, res) => res.end("{}")).listen(0, "127.0.0.1");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  const fake = new Store(join(root, "missing"));
  const engine = new Engine(
    fake,
    {
      ...defaultParts,
      driver: async () => fakeDriver({ closed: () => closed++, video: false }),
    },
    () => process.pid,
  );
  const appId = "fixture",
    revision = "a".repeat(40);
  await engine.call("qa_app_add", {
    id: appId,
    revision,
    name: appId,
    launch: { web: { url: "http://127.0.0.1:" + addr.port } },
  });
  const on = { by: "testId", value: "missing" };
  await engine.call("qa_case_save", {
    id: "missing",
    appId,
    title: "Missing",
    goal: "Fail safely",
    steps: [{ id: "tap", title: "Tap" }],
    checks: [{ id: "done", title: "Done", afterStep: "tap", expected: true }],
    recipes: {
      web: {
        steps: { tap: [{ type: "tap", on }] },
        checks: { done: { type: "visible", on } },
      },
    },
  });
  const { runId } = (await engine.call("qa_run", {
    appId,
    revision,
    caseIds: ["missing"],
    targets: ["web-chromium"],
  })) as { runId: string };
  const result = await coordinate(root, opts, ios, async () => {
    await engine.execute(runId, AbortSignal.timeout(10000));
    const broken = await fake.run(runId);
    assert.equal(broken.cells[0].verdict, "blocked");
    assert.match(broken.cells[0].reason!, /No element missing/);
    return broken;
  });
  assert.equal(closed, 1);
  assert.equal(result.status, "stopped");
});
test("16 compare and retry only failed targets", () => {
  const broken = structuredClone(run);
  broken.id = "earlier";
  const cell = broken.cells[2];
  cell.verdict = "failed";
  const a = cell.attempts[0];
  a.verdict = "failed";
  a.checks[0].actual = "0";
  a.checks[0].status = "mismatched";
  assert.deepEqual(retryTargets(broken), ["web-webkit"]);
  const repeat = {
    ...run,
    repeatOf: broken.id,
    targets: retryTargets(broken),
    cells: [run.cells[2]],
  };
  const comparison = compareRuns(broken, repeat);
  assert.equal(comparison.cells.length, 1);
  assert.equal(comparison.cells[0].checks[0].before, "0");
  assert.equal(comparison.cells[0].checks[0].after, "9");
  assert.deepEqual(retryTargets(run), []);
});
test("17 simulated action error frees slot immediately", async () => {
  const sim = simulate("runCloud");
  const input = { target: sim.provider.targets[0], key: "mobile", minutes: 1 };
  const id = await sim.provider.acquire(input);
  await assert.rejects(
    sim.provider.act(id, { type: "screen" }),
    /UNSUPPORTED_ACTION/,
  );
  assert.equal(sim.active(), 0);
  assert.equal(sim.events.at(-1), "release:error");
  assert(
    await sim.provider.release(
      await sim.provider.acquire({ ...input, key: "retry" }),
    ),
  );
});
test("18 zero cost blocks HTTP, retries and fallback before provider", async (t) => {
  const env = { DEVICES_ZERO_COST: "1", DEVICES_ALLOW_BOOKINGS: "1" };
  const cfg = serverConfig(env);
  assert.equal(cfg.allowBookings, false);
  assert.throws(() => serverConfig({ DEVICES_ZERO_COST: "invalid" }));
  let calls = 0;
  const providers = ["one", "two"].map((name) => ({
    ...offline(name),
    async acquire() {
      calls++;
      throw Error("unexpected reservation");
    },
  }));
  const { registry } = catalogs(providers, env);
  const db = new DeviceStore(join(root, "server"));
  const ops = new Operations(db, () => registry);
  const server = createServer().listen(0, "127.0.0.1");
  t.after(() => {
    server.closeAllConnections();
    server.close();
    db.close();
  });
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  const url = "http://127.0.0.1:" + addr.port;
  server.on(
    "request",
    http(ops, {
      resource: url + "/mcp",
      issuer: "https://test.invalid",
      verify: async () => "demo",
      allowBookings: cfg.allowBookings,
    }),
  );
  const post = async (name: string, body: object) =>
    (
      await fetch(url + "/api/v1/" + name, {
        method: "POST",
        headers: {
          authorization: "Bearer synthetic",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      })
    ).json();
  const { task } = await post("task_create", { goal: "fixture", key: "test" });
  assert(task);
  const target = providers[0].targets[0];
  for (const expectedProvider of ["one", "one", "two"]) {
    const body = {
      task,
      ...target,
      expectedProvider,
      key: "retry",
      minutes: 1,
    };
    assert.equal(
      (await post("device_acquire", body)).error,
      "BOOKINGS_DISABLED",
    );
    await assert.rejects(
      ops.call("demo", "device_acquire", body),
      /BOOKINGS_DISABLED/,
    );
    await assert.rejects(
      registry
        .get(expectedProvider)
        .acquire({ target, key: "retry", minutes: 1 }),
      /BOOKINGS_DISABLED/,
    );
  }
  assert.equal(
    (
      await post("task_resume", {
        task,
        key: "resume",
        minutes: 1,
        ifRevision: 1,
      })
    ).error,
    "BOOKINGS_DISABLED",
  );
  assert.equal(
    (
      await post("task_run", {
        goal: "fixture",
        key: "run",
        os: "ios",
        kind: "simulator",
        allowCharges: true,
        steps: [{ type: "inspect" }],
      })
    ).error,
    "BOOKINGS_DISABLED",
  );
  await assert.rejects(
    bookIphone(1, false, AbortSignal.timeout(1000)),
    /BOOKINGS_DISABLED/,
  );
  assert.equal(calls, 0);
  t.diagnostic(
    "Provider acquire calls = " +
      calls +
      " across two spies, direct and HTTP, including retry and fallback",
  );
  assert.equal(
    serverConfig({ DEVICES_ALLOW_BOOKINGS: "1" }).allowBookings,
    true,
  );
  const normal = catalogs([offline()], {}).registry.get("fixture");
  assert(
    await normal.release(
      await normal.acquire({ target, key: "ok", minutes: 1 }),
    ),
  );
});
test("19 atomic user budget denies whole plan, independent users", async () => {
  const limited = { user: "b", dailyCents: 4 };
  assert.equal((await coordinate(root, limited, ios, linux)).status, "blocked");
  assert.equal(
    (await coordinate(root, limited, android, linux)).status,
    "simulated",
  );
  assert.equal(
    (await coordinate(root, limited, android, linux)).status,
    "blocked",
  );
  assert.equal(
    (await coordinate(root, { ...limited, user: "c" }, android, linux)).status,
    "simulated",
  );
  await assert.rejects(
    new Store(userFolder(".devices/linux", "unrelated")).run(runId),
    /Unknown run/,
  );
});
test("20 idle session expires automatically", async () => {
  const sim = simulate("nomac", { idleMs: 15 });
  const remote = await sim.provider.acquire({
    target: sim.provider.targets[0],
    key: "idle",
    minutes: 1,
  });
  await sleep(45);
  assert.equal(sim.active(), 0);
  assert.equal(sim.events.at(-1), "release:idle");
  await assert.rejects(
    sim.provider.act(remote, { type: "inspect" }),
    /SESSION_CLOSED/,
  );
});
