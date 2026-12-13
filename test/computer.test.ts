import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  linkSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { studio } from "../src/studio.js";
import { computer } from "../src/computer.js";

const key = "0ec556cd-9b5a-444f-9ce9-00000000000a";
const context = key.replaceAll("-", "");
const machine = { id: "m1", context, live_view_url: "private-url" };
const started = { ...machine, existing: false, resumed: false };
const empty = { machines: [] };
const listed = { machines: [machine] };
const secret = "synthetic-key";
const api = "https://computer.mcpbox.dev/api/v1/machines";

function setup(t: TestContext, ...responses: unknown[]) {
  const calls: {
    url: string;
    init: RequestInit;
    body: Record<string, string>;
  }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init, body: JSON.parse(String(init.body ?? "{}")) });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next instanceof Response ? next : Response.json(next);
  });
  const p = computer(secret);
  const acquire = () => p.acquire({ target: p.targets[0]!, minutes: 5, key });
  return { calls, p, acquire };
}

test("starts a fresh standard Linux VM and keeps billing and viewer links private", async (t) => {
  const { p, calls, acquire } = setup(t, empty, started);
  assert.equal(p.id, "agent-computer");
  assert.equal(await acquire(), "m1");
  assert.deepEqual(
    calls.map((c) => [c.init.method, c.url]),
    [
      ["GET", api],
      ["POST", api + "/start"],
    ],
  );
  const start = calls[1]!;
  assert.deepEqual(start.body, { context, size: "standard" });
  const headers = new Headers(start.init.headers);
  assert.equal(headers.get("Authorization"), "Bearer " + secret);
  assert.equal(headers.get("Idempotency-Key"), key);
  assert.equal(start.init.redirect, "error");
  assert.ok(start.init.signal);
});

test("rejects pre-existing, raced and resumed machines even during recovery", async (t) => {
  for (const replies of [
    [listed],
    [empty, { ...started, existing: true }],
    [empty, { ...started, resumed: true }],
  ]) {
    const { calls, acquire, p } = setup(t, ...replies);
    await assert.rejects(acquire);
    await assert.rejects(p.reconcile(key));
    assert.equal(calls.length, replies.length);
    t.mock.restoreAll();
  }
});

test("lost start response reconciles by full UUID without a second booking", async (t) => {
  const { calls, acquire, p } = setup(
    t,
    empty,
    new Error(secret),
    empty,
    {
      machines: [{ id: "other", context: context.slice(0, -1) + "b" }, machine],
    },
    { machines: [machine, machine] },
  );
  await assert.rejects(acquire, /Agent Computer request failed$/);
  await assert.rejects(acquire, /Reconcile/);
  assert.equal(await p.reconcile(key), undefined);
  assert.equal(await p.reconcile(key), machine.id);
  await assert.rejects(p.reconcile(key), /Ambiguous/);
  assert.equal(calls.filter((c) => c.init.method === "POST").length, 1);
});

test("unconfirmed start, HTTP errors and command timeouts fail closed", async (t) => {
  const { acquire, p } = setup(
    t,
    empty,
    { ...started, context: "other" },
    Response.json({ error: secret }, { status: 403 }),
    { timed_out: true, stdout: secret, exit_code: 124, stderr: "" },
  );
  await assert.rejects(acquire, /Unconfirmed/);
  const run = () => p.act("m1", { type: "exec", cmd: "false" });
  await assert.rejects(run, /Agent Computer request failed$/);
  await assert.rejects(run, /timed out/);
});

test("destroy requires verified absence, even after lost responses", async (t) => {
  const gone = { id: "m1", status: "destroyed" };
  const { p, calls } = setup(
    t,
    gone,
    listed,
    gone,
    {},
    new Error(secret),
    empty,
  );
  assert.equal(await p.release("m1"), false);
  assert.equal(await p.release("m1"), false);
  assert.equal(await p.release("m1"), true);
  assert.equal(calls[0]!.url, api + "/m1/destroy");
  assert.deepEqual(calls[0]!.body, { confirm: true });
  assert.equal(calls[1]!.url, api);
});

test("exec preserves nonzero exit and uses the same home directory as file actions", async (t) => {
  const { p, calls } = setup(t, {
    stdout: "one\n",
    stderr: "two" + secret,
    exit_code: 3,
    timed_out: false,
  });
  assert.deepEqual(await p.act("m1", { type: "exec", cmd: "run" }), {
    text: "one\ntwo[redacted]",
    exitCode: 3,
  });
  assert.equal(calls[0]!.url, api + "/m1/bash");
  assert.deepEqual(calls[0]!.body, {
    cmd: "run",
    cwd: "/home/user",
    timeout_s: 120,
  });
});

test("unsafe names, unsupported actions and oversized writes never reach fetch", async (t) => {
  const { p, calls } = setup(t);
  for (const path of [
    "",
    ".",
    "..",
    ".profile",
    "a/b",
    "../main.swift",
    "/tmp/a",
    "x\\y",
    "a\n",
    "a;id",
    "x'y",
  ]) {
    await assert.rejects(p.act("m1", { type: "read", path }));
    await assert.rejects(
      p.act("m1", { type: "write", path, data: Buffer.alloc(0) }),
    );
  }
  await assert.rejects(
    p.act("m1", {
      type: "write",
      path: "main.swift",
      data: Buffer.alloc(81921),
    }),
  );
  await assert.rejects(p.act("m1", { type: "tap", x: 0, y: 0 }));
  assert.equal(await p.release("../other"), false);
  assert.equal(calls.length, 0);
});

test("file commands round-trip bytes, truncate safely and reject symlinks and hard links", async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "computer-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, init: RequestInit) => {
      const { cmd, cwd } = JSON.parse(String(init.body));
      assert.equal(cwd, "/home/user");
      const result = spawnSync(
        "/bin/bash",
        ["-c", cmd.replace('"/home/user"', JSON.stringify(dir))],
        {
          cwd: dir,
          encoding: "utf8",
          timeout: 5000,
        },
      );
      return Response.json({
        stdout: result.stdout,
        stderr: result.stderr,
        exit_code: result.status,
        timed_out: false,
      });
    },
  );
  const p = computer(secret);
  const write = (path: string, data: Buffer) =>
    p.act("m1", { type: "write", path, data });
  const read = (path: string) => p.act("m1", { type: "read", path });
  for (const data of [
    Buffer.from("print('hello')\n"),
    Buffer.from([0, 255, 1]),
    Buffer.alloc(0),
  ]) {
    await write("main.swift", data);
    assert.deepEqual((await read("main.swift")).data, data);
  }
  for (const [path, data] of studio("Marea")) {
    await write(path, data);
    assert.deepEqual((await read(path)).data, data);
  }
  const original = join(dir, "original");
  writeFileSync(original, "unchanged");
  symlinkSync(original, join(dir, "soft"));
  writeFileSync(join(dir, "second"), "other");
  linkSync(join(dir, "second"), join(dir, "hard"));
  symlinkSync("missing", join(dir, "dangling"));
  for (const name of ["soft", "hard", "dangling"]) {
    await assert.rejects(read(name));
    await assert.rejects(write(name, Buffer.from("changed")));
  }
  assert.equal(readFileSync(original, "utf8"), "unchanged");
  assert.equal(readFileSync(join(dir, "second"), "utf8"), "other");
});

test("Linux screen is separate from input and requires an actual PNG", async (t) => {
  const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const { p, calls } = setup(
    t,
    new Response(png, { headers: { "content-type": "image/png" } }),
    new Response("not an image"),
  );
  assert.deepEqual(
    (await p.act("m1", { type: "screen" })).data,
    Buffer.from(png),
  );
  assert.equal(calls[0].url, api + "/m1/screenshot");
  await assert.rejects(p.act("m1", { type: "screen" }));
});
