import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Duplex, PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { catalogs } from "../src/catalog.js";
import {
  linuxBrowser,
  sessionDockerArgs,
  type LinuxOptions,
} from "../src/linux-browser.js";
import { Operations } from "../src/operations.js";
import { NotCreated, Registry, type Provider } from "../src/provider.js";
import type { ToWorker } from "../src/qa/session-protocol.js";
import { record, records } from "../src/qa/watch.js";
import { people, saveReplay } from "../src/replays.js";
import { Store } from "../src/store.js";

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const mp4 = Buffer.concat([
  Buffer.from("\0\0\0\x18ftypmp42"),
  Buffer.alloc(64),
]);
const target = {
  os: "linux" as const,
  kind: "container" as const,
  capabilities: [],
};

// A worker that follows the protocol, with switches for the ways it can fail.
function fake(
  behaviour: {
    silent?: boolean;
    deaf?: boolean;
    reply?: (m: ToWorker & { type: "command" }) => object | undefined;
  } = {},
) {
  const workers: {
    received: ToWorker[];
    say: (value: unknown) => void;
    finish: () => void;
    crash: () => void;
    closed: boolean;
  }[] = [];
  const connect = () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const stream = Duplex.from({ readable: output, writable: input });
    const worker = {
      received: [] as ToWorker[],
      say: (value: unknown) => void output.write(record(value)),
      finish() {
        worker.say({ type: "video", data: mp4.toString("base64") });
        worker.say({ type: "done", mime: "video/mp4" });
        output.end();
      },
      crash: () => void output.end(),
      closed: false,
    };
    workers.push(worker);
    stream.once("close", () => (worker.closed = true));
    void (async () => {
      for await (const item of records(input, 1 << 20)) {
        const message = item as ToWorker;
        worker.received.push(message);
        if (behaviour.silent) continue;
        if (message.type === "start") {
          worker.say({ type: "ready", width: 390, height: 664 });
          worker.say({ type: "frame", jpeg: jpeg.toString("base64") });
        } else if (message.type === "command") {
          const reply = behaviour.reply?.(message) ?? {};
          worker.say({ type: "ack", id: message.id, ...reply });
        } else if (message.type === "stop" && !behaviour.deaf) worker.finish();
      }
    })().catch(() => {});
    return stream;
  };
  return { connect, workers };
}

const acquire = (p: Provider, key: string, minutes = 5) =>
  p.acquire({ target, key, minutes });

test("starts, acts, releases once and replays once", async () => {
  const worker = fake({
    reply: (m) => (m.action.type === "elements" ? { text: "[]" } : {}),
  });
  const p = linuxBrowser({ connect: worker.connect });
  assert.deepEqual(
    p.targets.map((t) => t.browser),
    ["chromium", "firefox", "webkit", "pixel", "iphone", "compact"],
  );
  assert(p.targets.every((t) => t.capabilities.includes("inspect")));
  assert.equal(p.free, true);
  let dispatched = 0;
  const id = await p.acquire({
    target: { ...target, browser: "iphone" },
    key: "a",
    minutes: 5,
    dispatch: () => dispatched++,
  });
  assert.equal(dispatched, 1);
  assert.deepEqual(worker.workers[0].received[0], {
    type: "start",
    browser: "iphone",
    open: { app: "huerta" },
    deadlineMs: 330_000,
  });
  assert.deepEqual((await p.act(id, { type: "screen" })).data, jpeg);
  assert.equal((await p.act(id, { type: "elements" })).text, "[]");
  await p.act(id, { type: "tap", x: 389, y: 663 });
  await p.act(id, { type: "open-url", url: "https://example.com" });
  await assert.rejects(
    p.act(id, { type: "tap", x: 390, y: 1 }),
    /INVALID_COORDINATE/,
  );
  await assert.rejects(
    p.act(id, { type: "exec", cmd: "id" }),
    /UNSUPPORTED_ACTION/,
  );
  assert.equal(await p.reconcile("a"), id);
  assert.equal(await p.replay(id), undefined);
  const [one, two] = await Promise.all([p.release(id), p.release(id)]);
  assert(one && two);
  assert.equal(await p.release(id), true);
  const stops = worker.workers[0].received.filter((m) => m.type === "stop");
  assert.equal(stops.length, 1);
  assert.deepEqual(await p.replay(id), { data: mp4, mime: "video/mp4" });
  assert.equal(await p.replay(id), undefined);
  await assert.rejects(p.act(id, { type: "screen" }), /PROVIDER_FAILED/);
});

test("two sessions saturate it", async () => {
  const p = linuxBrowser({ connect: fake().connect });
  assert.equal(p.availability(target), "available");
  const a = await acquire(p, "a");
  await acquire(p, "b");
  assert.equal(p.availability(target), "saturated");
  assert.equal(p.availability(target, "a"), "available");
  await assert.rejects(acquire(p, "c"), NotCreated);
  await p.release(a);
  assert.equal(p.availability(target), "available");
});

test("a missing or failing socket makes it unavailable", async () => {
  assert.equal(
    linuxBrowser({
      connect: fake().connect,
      probe: () => false,
    }).availability(target),
    "unavailable",
  );
  // A full or broken socket accepts and closes before the first frame.
  const closed: LinuxOptions["connect"] = () => {
    const output = new PassThrough();
    output.end();
    return Duplex.from({ readable: output, writable: new PassThrough() });
  };
  const p = linuxBrowser({ connect: closed });
  await assert.rejects(acquire(p, "a"), NotCreated);
  assert.equal(p.availability(target), "unavailable");
  const silent = fake({ silent: true });
  const slow = linuxBrowser({ connect: silent.connect, startMs: 50 });
  await assert.rejects(acquire(slow, "a"), NotCreated);
  await sleep(20);
  assert(silent.workers[0].closed);
});

test("a crash, a lie and a lost socket end the session", async () => {
  const worker = fake();
  const p = linuxBrowser({ connect: worker.connect });
  const a = await acquire(p, "a");
  const b = await acquire(p, "b");
  worker.workers[0].crash();
  worker.workers[1].say({ type: "frame", jpeg: "not a jpeg" });
  await sleep(20);
  assert.equal(p.availability(target), "available");
  for (const id of [a, b]) {
    await assert.rejects(p.act(id, { type: "screen" }), /PROVIDER_FAILED/);
    assert.equal(await p.release(id), true);
    assert.equal(await p.replay(id), undefined);
  }
  // After a coordinator restart nothing is known, and release says gone.
  const restarted = linuxBrowser({ connect: fake().connect });
  const found = await restarted.reconcile("a");
  assert.equal(found, "gone:a");
  assert.equal(await restarted.release(found), true);
  assert.equal(await restarted.release(a), true);
});

test("the worker's deadline keeps the video for the release", async () => {
  const worker = fake();
  const p = linuxBrowser({ connect: worker.connect });
  const id = await acquire(p, "a", 60);
  const start = worker.workers[0].received[0];
  assert(start.type === "start");
  assert.equal(start.deadlineMs, 15 * 60_000 + 30_000);
  worker.workers[0].finish();
  await sleep(20);
  assert.equal(await p.release(id), true);
  assert((await p.replay(id))?.data.equals(mp4));
});

test("release closes the pipe of a worker that does not stop", async () => {
  const worker = fake({ deaf: true });
  const p = linuxBrowser({ connect: worker.connect, stopMs: 50 });
  const id = await acquire(p, "a");
  assert.equal(await p.release(id), true);
  await sleep(20);
  assert(worker.workers[0].closed);
});

function service(t: TestContext, provider: Provider) {
  const dir = mkdtempSync(join(tmpdir(), "linux-"));
  const store = new Store(dir);
  const { registry } = catalogs([provider], {});
  const ops = new Operations(store, () => registry);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { ops, store };
}
async function book(ops: Operations, owner: string) {
  const created = await ops.call(owner, "task_create", {
    goal: "Look at a page",
    key: "task",
  });
  assert("task" in created);
  const receipt = await ops.call(owner, "device_acquire", {
    task: created.task,
    key: "book",
    minutes: 5,
    os: "linux",
    kind: "container",
    capabilities: ["screen"],
    open: { url: "https://example.com/" },
  });
  assert("lease" in receipt);
  return { task: created.task, lease: receipt.lease };
}

test("a release saves the video once", async (t) => {
  const worker = fake();
  const p = linuxBrowser({ connect: worker.connect });
  p.permit("me");
  const { ops, store } = service(t, p);
  const saved: string[] = [];
  ops.onReplay = (task, lease, video) => {
    saved.push(task.owner + " " + lease.id + " " + video.mime);
    return "clip";
  };
  const { task, lease } = await book(ops, "me");
  const start = worker.workers[0].received[0];
  assert(start.type === "start");
  assert.deepEqual(start.open, { url: "https://example.com/" });
  await ops.call("me", "device_release", { task, lease });
  await ops.call("me", "device_release", { task, lease });
  assert.deepEqual(saved, ["me " + lease + " video/mp4"]);
  const done = store.get("me", task).leases[0];
  assert.equal(done.state, "released");
  assert.equal(done.replay, "ready");
});

test("a failed save never blocks the release", async (t) => {
  const p = linuxBrowser({ connect: fake().connect });
  p.permit("me");
  const { ops, store } = service(t, p);
  let calls = 0;
  ops.onReplay = () => {
    calls++;
    throw Error("disk full");
  };
  const { task, lease } = await book(ops, "me");
  const receipt = await ops.call("me", "device_release", { task, lease });
  assert("state" in receipt);
  assert.equal(receipt.state, "released");
  await ops.sweep();
  assert.equal(calls, 1);
  assert.equal(store.get("me", task).leases[0].replay, "none");
});

test("nobody else can book it", async (t) => {
  const worker = fake();
  const p = linuxBrowser({ connect: worker.connect });
  p.permit("me");
  p.permit("gone");
  p.permit("gone", false);
  const { ops } = service(t, p);
  for (const owner of ["someone", "gone"])
    await assert.rejects(book(ops, owner), /PROVIDER_UNAVAILABLE/);
  assert.equal(worker.workers.length, 0);
  const { publicCatalog } = catalogs([p], {});
  assert.equal(publicCatalog.plan(target).length, 0);
});

test("lease videos make room for new ones, uploads stay", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE clips(scope TEXT,id TEXT,kind TEXT,created INTEGER,body BLOB,PRIMARY KEY(scope,id));CREATE TABLE replays(scope TEXT,id TEXT PRIMARY KEY,task TEXT,lease TEXT);CREATE TABLE states(scope TEXT PRIMARY KEY,rev INTEGER,body TEXT)",
  );
  const video = { data: mp4, mime: "video/mp4" as const };
  const limits = {
    video: 100,
    person: mp4.length * 3,
    total: mp4.length * 100,
  };
  const add = (id: string, scope: string) =>
    db
      .prepare("INSERT INTO clips VALUES(?,?,?,?,?)")
      .run(scope, id, "video/mp4", 0, mp4);
  add("upload", "me");
  add("theirs", "them");
  db.prepare("INSERT INTO replays VALUES('them','theirs','t','l')").run();
  const first = saveReplay(db, "me", "t", "1", video, limits)!;
  const second = saveReplay(db, "me", "t", "2", video, limits)!;
  const third = saveReplay(db, "me", "t", "3", video, limits)!;
  const ids = () =>
    db
      .prepare("SELECT id FROM clips ORDER BY rowid")
      .all()
      .map((r) => String(r.id));
  assert.deepEqual(ids(), ["upload", "theirs", second, third]);
  assert(!ids().includes(first));
  // Nothing is removed when removing could not make enough room.
  db.prepare("INSERT INTO states VALUES('me',1,?)").run(second + third);
  assert.equal(saveReplay(db, "me", "t", "4", video, limits), null);
  assert.equal(ids().length, 4);
  const webm = Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
    Buffer.alloc(20),
  ]);
  assert(saveReplay(db, "you", "t", "5", { data: webm, mime: "video/webm" }));
  assert.equal(
    saveReplay(db, "you", "t", "6", { data: webm, mime: "video/mp4" }),
    null,
  );
});

test("a subject maps back to the signed-in person", () => {
  const known = people(new DatabaseSync(":memory:"));
  assert.deepEqual(known.find("user"), { account: "user", org: "" });
  assert.equal(known.find("org-scope:abc:org_1"), undefined);
  known.remember("org-scope:abc:org_1", "user", "org_1");
  assert.deepEqual(known.find("org-scope:abc:org_1"), {
    account: "user",
    org: "org_1",
  });
});

test("the container command is fixed and closed", () => {
  const args = sessionDockerArgs("n");
  for (const flag of [
    "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--memory=1200m",
    "--cpus=1.5",
    "--pull=never",
    "--user=10001:10001",
  ])
    assert(args.includes(flag), flag);
  assert(
    !args.some((a) => /^(-v|--volume|--mount|-e|--env|--privileged)/.test(a)),
  );
  const unit = readFileSync("deploy/shiply-session@.service", "utf8");
  const exec = unit.match(/^ExecStart=\/usr\/bin\/docker (.*)$/m)![1];
  assert.deepEqual(exec.split(" "), ["run", ...args.slice(3)]);
  assert.match(
    readFileSync("deploy/shiply-session.socket", "utf8"),
    /MaxConnections=2/,
  );
});
