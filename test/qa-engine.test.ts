import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Attempt, Cell, Run } from "../src/qa/contract.js";
import { Engine, defaultParts } from "../src/qa/engine.js";
import { identify } from "../src/qa/process.js";
import { Store } from "../src/qa/store.js";
import { fakeDriver, type Hooks } from "./qa-fake-driver.js";

const broken = "a".repeat(40);
const fixed = "b".repeat(40);

// The server runs in a grandchild, like a package manager running a dev server.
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
  await new Promise((done) => probe.once("listening", done));
  const { port } = probe.address() as { port: number };
  await new Promise((done) => probe.close(done));
  return port;
}
const app = (port: number, revision = broken, unit = 1200) => ({
  id: "shop",
  name: "Shop",
  revision,
  launch: {
    web: {
      reset: [{ argv: [process.execPath, "-e", "console.log('reset ran')"] }],
      start: {
        argv: [process.execPath, "-e", parent],
        env: { SERVER: server, PORT: String(port), UNIT: String(unit) },
      },
      url: `http://127.0.0.1:${port}/`,
    },
  },
});
const on = (value: string) => ({ by: "testId", value });
const cart = (id = "cart", tap?: string) => ({
  id,
  appId: "shop",
  title: "Cart total",
  goal: "Two units cost 2500 cents",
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
        review: [{ type: "tap", on: on(tap ?? "review") }],
      },
      checks: {
        quantity: { type: "text", on: on("quantity") },
        total: { type: "text", on: on("total") },
      },
    },
  },
});

async function setup(t: TestContext, hooks: Hooks = {}, unit = 1200) {
  const dir = mkdtempSync(join(tmpdir(), "qa-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const port = await freePort();
  const store = new Store(dir);
  const stop = new AbortController();
  let work: Promise<void> = Promise.resolve();
  const engine: Engine = new Engine(
    store,
    { ...defaultParts, driver: async () => fakeDriver(hooks) },
    (_, runId) => {
      work = engine.execute(runId, stop.signal);
      return process.pid;
    },
  );
  await engine.call("qa_app_add", app(port, broken, unit));
  await engine.call("qa_case_save", cart());
  const begin = async (input: object = {}) => {
    const { runId } = (await engine.call("qa_run", {
      appId: "shop",
      revision: broken,
      caseIds: ["cart"],
      targets: ["web-chromium"],
      ...input,
    })) as { runId: string };
    return runId;
  };
  const finish = async (runId: string) => {
    await work;
    return store.run(runId);
  };
  const down = () => assert.rejects(fetch(`http://127.0.0.1:${port}/`));
  return { dir, port, store, stop, engine, begin, finish, down };
}
const verdicts = (cell: Cell) => cell.attempts.map((a: Attempt) => a.verdict);

test("passes with typed values, evidence and no server left", async (t) => {
  const texts: string[] = [];
  const x = await setup(t, { act: (v) => void texts.push(v) }, 1250);
  const run = await x.finish(await x.begin());
  const [cell] = run.cells;
  assert.equal(run.status, "finished");
  assert.equal(cell.verdict, "passed", cell.reason);
  assert.deepEqual(texts, ["2"]);
  assert.equal(cell.attempts.length, 1);
  assert.equal(cell.evidenceComplete, true);
  assert.equal(cell.environment?.engine, "fake 1");
  const [attempt] = cell.attempts;
  assert.equal(attempt.checks[1].expected, 2500);
  assert.equal(attempt.reason, undefined);
  for (const path of [attempt.video, ...attempt.steps.map((s) => s.screenshot)])
    assert.ok(existsSync(join(x.store.runFolder(run.id), path!)));
  const log = join(x.store.runFolder(run.id), "cart/web-chromium/1/server.log");
  assert.match(readFileSync(log, "utf8"), /reset ran/);
  assert.equal(statSync(x.store.runFolder(run.id)).mode & 0o777, 0o700);
  writeFileSync(join(x.store.runFolder(run.id), attempt.video!), "partial");
  assert.equal((await x.store.run(run.id)).cells[0].evidenceComplete, false);
  rmSync(join(x.store.runFolder(run.id), attempt.video!));
  const reloaded = (await x.store.run(run.id)).cells[0];
  assert.equal(reloaded.evidenceComplete, false);
  assert.equal(reloaded.attempts[0].video, undefined);
  await x.down();
});

test("different mismatches do not establish reproduction", async (t) => {
  let actual = 2400;
  const x = await setup(t, { observe: (v) => (v === 2400 ? actual++ : v) });
  const [cell] = (await x.finish(await x.begin())).cells;
  assert.equal(cell.reproduction, "unconfirmed");
});
test("three failed attempts are reproducible", async (t) => {
  const x = await setup(t);
  const [cell] = (await x.finish(await x.begin())).cells;
  assert.equal(cell.verdict, "failed");
  assert.deepEqual(verdicts(cell), ["failed", "failed", "failed"]);
  assert.equal(cell.reproduction, "reproducible");
  const { status, actual } = cell.attempts[0].checks[1];
  assert.deepEqual([status, actual], ["mismatched", 2400]);
});

test("a pass after a failure is intermittent and keeps the verdict", async (t) => {
  let opened = 0;
  const x = await setup(t, {
    opened: () => opened++,
    observe: (v) => (v === 2400 && opened === 2 ? 2500 : v),
  });
  const [cell] = (await x.finish(await x.begin())).cells;
  assert.deepEqual(verdicts(cell), ["failed", "passed", "failed"]);
  assert.equal(cell.verdict, "failed");
  assert.equal(cell.reproduction, "intermittent");
});

test("a blocked repeat is unconfirmed", async (t) => {
  let opened = 0;
  const x = await setup(t, {
    opened: () => {
      if (++opened === 2) throw new Error("No browser");
    },
  });
  const [cell] = (await x.finish(await x.begin())).cells;
  assert.deepEqual(verdicts(cell), ["failed", "blocked"]);
  assert.equal(cell.reproduction, "unconfirmed");
  assert.equal(cell.evidenceComplete, false);
  assert.deepEqual(
    cell.attempts[1].checks.map((c) => c.status),
    ["not-run", "not-run"],
  );
  assert.ok(cell.environment);
  await x.down();
});

test("a blocked case and a skipped platform do not stop the others", async (t) => {
  const x = await setup(t, {}, 1250);
  await x.engine.call("qa_case_save", cart("stuck", "missing"));
  const run = await x.finish(
    await x.begin({
      caseIds: ["stuck", "cart"],
      targets: ["web-chromium", "android-emulator"],
    }),
  );
  assert.deepEqual(
    run.cells.map((c) => c.verdict),
    ["blocked", "skipped", "passed", "skipped"],
  );
  const [stuck, skipped] = run.cells;
  assert.match(stuck.reason!, /Paso review: No element missing/);
  assert.equal(stuck.attempts.length, 1);
  assert.equal(stuck.attempts[0].steps[1].status, "blocked");
  assert.match(skipped.reason!, /no tiene pasos para android/);
});

test("a mismatch seen before a blocked action is still a failure", async (t) => {
  const x = await setup(t);
  await x.engine.call("qa_case_save", cart("cart", "missing"));
  const [cell] = (await x.finish(await x.begin())).cells;
  assert.equal(cell.verdict, "failed");
  assert.match(cell.reason!, /esperaba 2500, apareció 2400.*No element/);
});

test("setup problems are blocked", async (t) => {
  const x = await setup(t, {}, 1250);
  const other = createServer().listen(x.port, "127.0.0.1");
  t.after(() => other.close());
  // An old server that drops connections still counts as in use.
  other.on("connection", (s) => s.on("error", () => {}).destroy());
  let [cell] = (await x.finish(await x.begin())).cells;
  assert.equal(cell.verdict, "blocked");
  assert.match(cell.reason!, /ya está en uso/);

  for (const [change, reason] of [
    [
      { reset: [{ argv: ["false"] }] },
      /Restaurar los datos con false: falló con 1/,
    ],
    [{ start: { argv: ["/nope"] } }, /ENOENT/],
    [{ start: { argv: ["false"] } }, /se cerró antes/],
    [{ start: { argv: ["sleep", "60"], timeoutMs: 300 } }, /tardó más de 0.3/],
  ] as const) {
    const base = app(await freePort());
    Object.assign(base.launch.web, { reset: [] }, change);
    await x.engine.call("qa_app_add", base);
    [cell] = (await x.finish(await x.begin())).cells;
    assert.equal(cell.verdict, "blocked");
    assert.match(cell.reason!, reason);
  }
});

test("missing video leaves the evidence incomplete", async (t) => {
  const x = await setup(t, { video: false }, 1250);
  const [cell] = (await x.finish(await x.begin())).cells;
  assert.equal(cell.verdict, "passed");
  assert.equal(cell.attempts[0].video, undefined);
  assert.equal(cell.evidenceComplete, false);
});

test("repeats the frozen cases on another revision", async (t) => {
  const x = await setup(t);
  const before = await x.finish(await x.begin());
  await x.engine.call("qa_app_add", app(x.port, fixed, 1250));
  await x.engine.call("qa_case_save", {
    ...cart(),
    data: { quantity: 9, total: 1 },
  });
  const repeat = (extra: object) =>
    x.engine.call("qa_run", { repeatOf: before.id, revision: fixed, ...extra });
  await assert.rejects(repeat({ caseIds: ["other"] }), /Not in the original/);
  await assert.rejects(repeat({ targets: ["web-webkit"] }), /Not in the orig/);
  await assert.rejects(repeat({ revision: "c".repeat(40) }), /not registered/);
  const { runId } = (await repeat({})) as { runId: string };
  const after = await x.finish(runId);
  assert.equal(after.repeatOf, before.id);
  assert.deepEqual(after.cases, before.cases);
  assert.equal(after.app.revision, fixed);
  assert.equal(after.cells[0].verdict, "passed");
  assert.equal((await x.store.run(before.id)).cells[0].verdict, "failed");
});

test("cancelling closes the session, stops the server and interrupts", async (t) => {
  let closed = 0;
  const x = await setup(t, {
    act: () => {
      x.stop.abort();
      return new Promise(() => {});
    },
    closed: () => closed++,
  });
  const id = await x.begin({ targets: ["web-chromium", "web-firefox"] });
  const run = await x.finish(id);
  assert.equal(run.status, "interrupted");
  assert.deepEqual(
    run.cells.map((c) => [c.status, c.verdict]),
    [
      ["finished", "blocked"],
      ["queued", undefined],
    ],
  );
  assert.equal(closed, 1);
  await x.down();
});

test("progress is readable during a run", async (t) => {
  let seen: Run | undefined;
  const x = await setup(t, {
    act: async () => {
      seen = await x.store.run(id);
    },
  });
  let id = "";
  const start = x.begin();
  // The run id exists as soon as qa_run returns, before the server is up.
  id = await start;
  await x.finish(id);
  assert.equal(seen?.status, "running");
  assert.equal(seen?.cells[0].status, "running");
  assert.equal(seen?.cells[0].verdict === "passed", false);
});

test("rejects unsafe ids and unknown placeholders", async (t) => {
  const x = await setup(t);
  assert.throws(() => x.store.runFolder("../x"));
  await assert.rejects(x.engine.call("qa_report", { runId: "../x" }));
  await assert.rejects(x.store.run("nope"), /Unknown run/);
  const bad = cart();
  bad.recipes.web.steps.add[0].text = "${data.nope}";
  await assert.rejects(x.engine.call("qa_case_save", bad), /\$\{data.nope\}/);
  const proto = cart();
  proto.checks[0].expected = "${data.constructor}";
  await assert.rejects(x.engine.call("qa_case_save", proto), /constructor/);
});

const root = fileURLToPath(new URL("..", import.meta.url));
const environment = (dir: string) => ({
  ...(process.env as Record<string, string>),
  QA_DATA: dir,
  QA_DRIVERS: join(root, "test/qa-fake-driver.ts"),
});
async function until<T>(read: () => Promise<T | undefined | false>) {
  for (const end = Date.now() + 20_000; Date.now() < end; await sleep(50)) {
    const value = await read();
    if (value) return value;
  }
  throw new Error("Timed out");
}
function cli(dir: string, ...args: string[]) {
  return new Promise<{ code: number | null; out: string; err: string }>(
    (done) => {
      const child = spawn(
        process.execPath,
        ["--import", "tsx", "src/qa/cli.ts", ...args],
        { cwd: root, env: environment(dir) },
      );
      let [out, err] = ["", ""];
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      child.on("close", (code) => done({ code, out, err }));
    },
  );
}

test("runs end to end over MCP and outlives the server", async (t) => {
  const x = await setup(t);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", "src/qa/mcp.ts"],
    cwd: root,
    env: environment(x.dir),
  });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  t.after(() => client.close());
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ["qa_app_add", "qa_case_save", "qa_run", "qa_report", "qa_compare"],
  );
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, JSON.stringify(result.content));
    return result.structuredContent as Record<string, string>;
  };
  await call("qa_app_add", app(x.port, fixed, 1250));
  await call("qa_case_save", cart());
  const { runId, status } = await call("qa_run", {
    appId: "shop",
    revision: fixed,
    caseIds: ["cart"],
    targets: ["web-chromium"],
  });
  assert.equal(status, "running");
  const bad = await client.callTool({
    name: "qa_run",
    arguments: { appId: "shop" },
  });
  assert.equal(bad.isError, true);
  await client.close();
  const run = await until(async () => {
    const run = await x.store.run(runId);
    return run.status !== "running" && run;
  });
  assert.equal(run.status, "finished");
  assert.equal(run.cells[0].verdict, "passed", run.cells[0].reason);
  await x.down();
});

test("a killed worker reads as interrupted and its server is stopped", async (t) => {
  const x = await setup(t);
  // The server never answers, so the run waits with it running.
  const slow = app(x.port, fixed);
  slow.launch.web.start.env.SERVER = "setInterval(() => {}, 1000)";
  await x.engine.call("qa_app_add", slow);
  const run = async (revision: string) => {
    const input = {
      appId: "shop",
      revision,
      caseIds: ["cart"],
      targets: ["web-chromium"],
    };
    const { code, out, err } = await cli(
      x.dir,
      "qa_run",
      JSON.stringify(input),
    );
    assert.equal(code, 0, err);
    return (JSON.parse(out) as { runId: string }).runId;
  };
  const first = await run(fixed);
  const waiting = await until(async () => {
    const active = await x.store.active();
    const log = join(
      x.store.runFolder(first),
      "cart/web-chromium/1/server.log",
    );
    return (
      active &&
      existsSync(log) &&
      readFileSync(log, "utf8").includes("reset ran") &&
      (await sleep(300), x.store.active())
    );
  });
  assert.equal((await x.store.run(first)).status, "running");
  process.kill((await x.store.owner(first))!.pid, "SIGKILL");
  const dead = await until(async () => {
    const run = await x.store.run(first);
    return run.status === "interrupted" && run;
  });
  assert.deepEqual(
    [dead.cells[0].status, dead.cells[0].verdict, dead.cells[0].reason],
    ["finished", "blocked", "La corrida se interrumpió"],
  );
  assert.ok(await identify(waiting.pid));

  const second = await run(broken);
  await until(async () => (await x.store.run(second)).status === "finished");
  assert.equal(await identify(waiting.pid), undefined);
  assert.equal((await x.store.run(second)).cells[0].verdict, "failed");

  // Cancelling from the CLI also stops the server.
  const third = await run(fixed);
  const active = await until(() => x.store.active());
  assert.equal((await cli(x.dir, "cancel", third)).code, 0);
  await until(async () => (await x.store.run(third)).status === "interrupted");
  assert.equal(await identify(active.pid), undefined);
});

test("unconfirmed release blocks a pass and stops retries after a mismatch", async (t) => {
  for (const price of [1250, 1200]) {
    const x = await setup(
      t,
      {
        closed() {
          throw new Error("release unconfirmed");
        },
      },
      price,
    );
    const [cell] = (await x.finish(await x.begin())).cells;
    assert.deepEqual(verdicts(cell), ["blocked"]);
    assert.match(cell.reason!, /release unconfirmed/);
  }
});
