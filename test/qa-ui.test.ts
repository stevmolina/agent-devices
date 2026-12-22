import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Engine, defaultParts } from "../src/qa/engine.js";
import { Store } from "../src/qa/store.js";
import { parseUiArgs, runUiQa } from "../src/qa/ui.js";
import { fakeDriver, type Hooks } from "./qa-fake-driver.js";

const broken = "a".repeat(40);
const fixed = "b".repeat(40);
const server = `
const total = Number(process.env.UNIT) , state = { pid: process.pid };
require("node:http").createServer((q, r) => {
  const n = new URL(q.url, "http://x").searchParams.get("quantity");
  if (n) { state.quantity = Number(n); state.total = n * total; }
  r.end(JSON.stringify(state));
}).listen(Number(process.env.PORT), "127.0.0.1");`;
const parent = `
require("node:child_process").spawn(process.execPath, ["-e", process.env.SERVER], { stdio: "inherit" });
setInterval(() => {}, 1000);`;
async function freePort() {
  const probe = createServer().listen(0, "127.0.0.1");
  await new Promise((d) => probe.once("listening", d));
  const { port } = probe.address() as { port: number };
  await new Promise((d) => probe.close(d));
  return port;
}
const app = (port: number, revision = broken, unit = 1200) => ({
  id: "shop",
  name: "Shop",
  revision,
  launch: {
    web: {
      reset: [{ argv: [process.execPath, "-e", "console.log('reset')"] }],
      start: {
        argv: [process.execPath, "-e", parent],
        env: { SERVER: server, PORT: String(port), UNIT: String(unit) },
      },
      url: `http://127.0.0.1:${port}/`,
    },
  },
});
const on = (v: string) => ({ by: "testId", value: v });
const cart = () => ({
  id: "cart",
  appId: "shop",
  title: "Cart total",
  goal: "Two units cost 2500",
  data: { quantity: 2, total: 2500 },
  steps: [
    { id: "add", title: "Add two" },
    { id: "review", title: "Review" },
  ],
  checks: [
    {
      id: "quantity",
      title: "Units",
      afterStep: "add",
      expected: "${data.quantity}",
    },
    {
      id: "total",
      title: "Total",
      afterStep: "add",
      expected: "${data.total}",
    },
  ],
  recipes: {
    web: {
      steps: {
        add: [{ type: "fill", on: on("quantity"), text: "${data.quantity}" }],
        review: [{ type: "tap", on: on("review") }],
      },
      checks: {
        quantity: { type: "text", on: on("quantity") },
        total: { type: "text", on: on("total") },
      },
    },
  },
});

async function setup(t: TestContext, hooks: Hooks = {}, unit = 1200) {
  const dir = mkdtempSync(join(tmpdir(), "qa-ui-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const port = await freePort();
  const store = new Store(dir);
  const stop = new AbortController();
  let work: Promise<void> = Promise.resolve();
  const engine = new Engine(
    store,
    { ...defaultParts, driver: async () => fakeDriver(hooks) },
    (_, runId) => {
      work = engine.execute(runId, stop.signal);
      return process.pid;
    },
  );
  await engine.call("qa_app_add", app(port, broken, unit));
  await engine.call("qa_case_save", cart());
  const ui = (extra: object = {}) =>
    runUiQa({
      appId: "shop",
      revision: broken,
      caseIds: ["cart"],
      engine,
      store,
      pollMs: 20,
      timeoutMs: 20_000,
      ...extra,
    });
  return { dir, port, store, engine, ui, done: () => work };
}

test("defaults to Chromium + Pixel, passes, exports board/videos, exit 0", async (t) => {
  const x = await setup(t, {}, 1250);
  const r = await x.ui();
  assert.equal(r.exitCode, 0, r.text);
  assert.equal(r.counts.passed, 2);
  assert.match(r.text, /First mismatch: none/);
  assert.ok(existsSync(join(r.boardFolder, "results.json")));
  assert.equal(r.videosExported, 2);
  const run = await x.store.run(r.runId);
  assert.deepEqual(run.targets, ["web-chromium", "web-pixel"]);
});

test("failure gives exit 1 and concise first mismatch with evidence", async (t) => {
  const x = await setup(t, {}, 1200);
  const r = await x.ui();
  assert.equal(r.exitCode, 1, r.text);
  assert.ok(r.firstMismatch);
  assert.equal(r.firstMismatch.checkId, "total");
  assert.match(r.firstMismatch.text, /expected 2500, got 2400/);
  assert.match(r.firstMismatch.text, /web-chromium/);
  assert.ok(r.firstMismatch.video && existsSync(r.firstMismatch.video));
  assert.ok(existsSync(join(r.boardFolder, "results.json")));
});

test("blocked gives exit 2", async (t) => {
  const x = await setup(t, { video: false }, 1250);
  // missing video -> incompleteEvidence -> exit 2 even though checks pass
  const r = await x.ui();
  assert.equal(r.exitCode, 2, r.text);
  assert.equal(r.counts.incompleteEvidence, 2);
});

test("repeat after fix compares with existing engine and exits 0 when fixed", async (t) => {
  const x = await setup(t, {}, 1200);
  const before = await x.ui();
  assert.equal(before.exitCode, 1);
  await x.engine.call("qa_app_add", app(x.port, fixed, 1250));
  const after = await runUiQa({
    repeatOf: before.runId,
    revision: fixed,
    engine: x.engine,
    store: x.store,
    pollMs: 20,
    timeoutMs: 20_000,
  });
  assert.equal(
    after.exitCode,
    0,
    after.text + (after.comparison?.summary ?? ""),
  );
  assert.ok(after.comparison);
  assert.ok(after.comparison.cells.every((c) => c.outcome === "fixed"));
  assert.ok(existsSync(join(after.boardFolder, "results.json")));
});

test("a repeat keeps custom browser profiles", async (t) => {
  const x = await setup(t, {}, 1250);
  const before = await x.ui({ targets: ["web-firefox"] });
  await x.engine.call("qa_app_add", app(x.port, fixed, 1250));
  const after = await runUiQa({
    engine: x.engine,
    repeatOf: before.runId,
    revision: fixed,
  });
  assert.equal(after.exitCode, 0, after.text);
  assert.deepEqual((await x.store.run(after.runId)).targets, ["web-firefox"]);
});

test("a skipped case cannot pass the PR check", async (t) => {
  const x = await setup(t);
  const c = cart();
  await x.engine.call("qa_case_save", {
    ...c,
    recipes: { android: c.recipes.web },
  });
  const result = await x.ui();
  assert.equal(result.counts.skipped, 2);
  assert.equal(result.exitCode, 2);
});

test("rejects cloud target and bad input", async (t) => {
  const x = await setup(t);
  await assert.rejects(
    runUiQa({
      appId: "shop",
      revision: broken,
      caseIds: ["cart"],
      targets: ["ios-simulator"] as never,
      engine: x.engine,
      store: x.store,
    }),
    /Only browser profiles/,
  );
  await assert.rejects(
    runUiQa({ engine: x.engine, store: x.store }),
    /needs --app/,
  );
  assert.deepEqual(
    parseUiArgs(["--app", "shop", "--revision", broken, "--case", "cart"])
      .targets,
    undefined,
  );
  assert.throws(() => parseUiArgs(["--nope"]), /Unknown ui option/);
});

test("bounded wait times out with exit 2", async (t) => {
  const x = await setup(t, {
    act: () => new Promise((d) => setTimeout(d, 1500)),
  });
  // In-process test worker shares pid, so do not signal it.
  x.engine.cancel = async () => ({ runId: "", cancelling: false });
  const r = await runUiQa({
    appId: "shop",
    revision: broken,
    caseIds: ["cart"],
    targets: ["web-chromium"],
    engine: x.engine,
    store: x.store,
    pollMs: 20,
    timeoutMs: 300,
  });
  assert.equal(r.exitCode, 2, r.text);
  assert.equal(r.timedOut, true);
  await x.done();
});
