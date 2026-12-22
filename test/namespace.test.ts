import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
import { namespace, wrap } from "../src/namespace.js";
import {
  Fault,
  KeyRejected,
  NotCreated,
  needs,
  type Action,
  type Target,
} from "../src/provider.js";
import {
  connectError,
  FakeAccount,
  FakeBox,
  gatewayError,
  KEY,
  open,
  RealBox,
  STATE,
  wrapped,
} from "./namespace-fake.js";

const target: Target = { os: "macos", kind: "vm", capabilities: ["exec"] };
const allocation = "4d2f6f0a-6b0c-4c8e-9c53-0f3f2f5d9a11";
const digest = createHash("sha256").update(allocation).digest("hex");
const label = digest.slice(0, 32);
const fast = { pollMs: 2, pollMaxMs: 5, releaseMs: 200, commandMs: 400 };

function setup(t: TestContext, timing = {}) {
  const account = new FakeAccount();
  const provider = namespace(KEY, "tag-1", open(account), {
    ...fast,
    ...timing,
  });
  t.after(() => provider.close());
  return { account, provider };
}
async function book(
  p: ReturnType<typeof namespace>,
  minutes = 5,
  key = allocation,
) {
  let dispatched = 0;
  const handle = await p.acquire({
    target,
    key,
    minutes,
    dispatch: () => void dispatched++,
  });
  return { handle, dispatched };
}
const leaks = (e: unknown) =>
  [
    String((e as Error).message),
    String((e as Error).stack),
    JSON.stringify(e, Object.getOwnPropertyNames(e as object)),
    String((e as { cause?: unknown }).cause),
  ].some((text) => text.includes(KEY) || text.includes("nsc_fake"));
const code = (c: string) => (e: unknown) =>
  e instanceof Fault && e.message === c && !leaks(e);

test("provider shape and handle parsing", async (t) => {
  const { account, provider } = setup(t);
  assert.equal(provider.id, "namespace");
  assert.equal(provider.personal, true);
  assert.equal(provider.accountTag, "tag-1");
  assert.deepEqual(provider.targets, [
    {
      os: "macos",
      kind: "vm",
      capabilities: ["exec", "files", "screen", "tap", "input", "record"],
    },
  ]);
  const { handle } = await book(provider);
  assert.equal(handle, `mac:box1:${label}`);
  for (const bad of [
    "",
    "box1",
    `mac:box1:${label.toUpperCase()}`,
    `mac:box1:${label}:x`,
    `mac:../x:${label}`,
    `mac:box1:${label.slice(1)}`,
    `mac::${label}`,
    `mac:box 1:${label}`,
    `x mac:box1:${label}`,
  ]) {
    await assert.rejects(provider.release(bad), code("INVALID_HANDLE"));
    await assert.rejects(
      provider.act(bad, { type: "exec", cmd: "true" }),
      code("INVALID_HANDLE"),
    );
  }
  assert.equal(account.getCalls, 0);
});

test("acquire dispatches first, labels by allocation, and arms the Mac", async (t) => {
  const { account, provider } = setup(t);
  const order: string[] = [];
  const create = account.create.bind(account);
  account.create = async (input) => {
    order.push("create");
    return create(input);
  };
  const { handle } = await (async () => {
    const handle = await provider.acquire({
      target,
      key: allocation,
      minutes: 5,
      dispatch: () => void order.push("dispatch"),
    });
    return { handle };
  })();
  assert.deepEqual(order, ["dispatch", "create"]);
  assert.deepEqual(account.creates, [
    { name: "shiply-" + digest.slice(0, 12), label },
  ]);
  const box = account.only;
  assert(box.dirs.has("/Users/runner/.shiply") || box.runs.length > 0);
  assert.deepEqual(box.runs[0], ["/bin/mkdir", "-p", "/Users/runner/shiply"]);
  // Power off one minute after the booking ends, counted from the create call.
  assert(box.armed! >= 5 * 60 + 55 && box.armed! <= 5 * 60 + 60);
  assert(handle.startsWith("mac:box1:"));
});

test("acquire refuses what it cannot serve before touching Namespace", async (t) => {
  const { account, provider } = setup(t);
  const base = { key: allocation, dispatch: () => undefined };
  for (const minutes of [0, 121, 1.5, NaN])
    await assert.rejects(provider.acquire({ ...base, target, minutes }));
  await assert.rejects(
    provider.acquire({ key: allocation, target, minutes: 5 }),
    code("DISPATCH_REQUIRED"),
  );
  await assert.rejects(
    provider.acquire({
      ...base,
      minutes: 5,
      target: { os: "linux", kind: "vm", capabilities: ["exec"] },
    }),
    code("UNSUPPORTED_TARGET"),
  );
  await assert.rejects(
    provider.acquire({
      ...base,
      minutes: 5,
      target: { os: "macos", kind: "vm", capabilities: ["inspect"] },
    }),
    code("UNSUPPORTED_TARGET"),
  );
  assert.equal(account.creates.length, 0);
});

test("limits and refusals mean nothing was created", async (t) => {
  for (const [from, expect] of [
    [connectError(8), "NAMESPACE_LIMIT_REACHED"],
    [connectError(16), "NAMESPACE_KEY_REJECTED"],
    [connectError(7), "NAMESPACE_KEY_TOO_LIMITED"],
    [connectError(3), "NAMESPACE_REFUSED"],
    [connectError(9), "NAMESPACE_REFUSED"],
    [wrapped(connectError(8)), "NAMESPACE_LIMIT_REACHED"],
  ] as const) {
    const { account, provider } = setup(t);
    account.createError = () => from;
    await assert.rejects(book(provider), (e) => {
      assert(e instanceof NotCreated, "NotCreated for " + expect);
      return code(expect)(e);
    });
  }
});

test("an uncertain create is not NotCreated, and reconciles by label", async (t) => {
  for (const from of [
    connectError(4),
    connectError(14),
    new Error("timed out " + KEY),
    connectError(5),
  ]) {
    const { account, provider } = setup(t);
    account.createError = () => from;
    account.createCommits = true;
    await assert.rejects(book(provider), (e) => {
      assert(!(e instanceof NotCreated));
      return code("NAMESPACE_UNAVAILABLE")(e);
    });
    // The Mac exists, so the caller can find it again.
    assert.equal(await provider.reconcile!(allocation), `mac:box1:${label}`);
    assert.equal(await provider.owns(allocation), true);
    assert.equal(await provider.owns("another allocation"), false);
  }
  const { provider } = setup(t);
  assert.equal(await provider.reconcile!(allocation), undefined);
});

test("reconcile refuses ambiguity and other people's Macs", async (t) => {
  const { account, provider } = setup(t);
  account.make = (id, l) => new FakeBox(id, l, () => undefined);
  await account.create({ name: "a", label });
  await account.create({ name: "b", label });
  await assert.rejects(
    provider.reconcile!(allocation),
    code("AMBIGUOUS_ALLOCATION"),
  );
});

test("a failed arming deletes the Mac and throws", async (t) => {
  const { account, provider } = setup(t);
  account.make = (id, l) => {
    const box = new FakeBox(id, l, (b) => account.boxes.delete(b.id));
    box.armCode = 1;
    return box;
  };
  await assert.rejects(book(provider), code("MAC_NOT_ARMED"));
  assert.equal(account.boxes.size, 0);
});

test("a failed arming whose cleanup also fails keeps the deletion timer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { account, provider } = setup(t);
  const box = new FakeBox("box1", label, () => undefined);
  box.armCode = 1;
  box.removeError = () => connectError(14);
  account.make = () => box;
  await assert.rejects(book(provider, 2), code("MAC_NOT_ARMED"));
  box.removeError = undefined;
  t.mock.timers.tick(2 * 60_000);
  await new Promise((done) => setImmediate(done));
  assert.equal(box.removed, 1);
});

test("a Mac that never answers is deleted and reported", async (t) => {
  const { account, provider } = setup(t, { bootMs: 60 });
  account.make = (id, l) => {
    const box = new FakeBox(id, l, (b) => account.boxes.delete(b.id));
    box.launchFail = () => connectError(14);
    return box;
  };
  await assert.rejects(book(provider), code("MAC_NOT_READY"));
  assert.equal(account.boxes.size, 0);
});

test("a Mac that is slow to boot is waited for", async (t) => {
  const { account, provider } = setup(t, { bootMs: 5000 });
  account.make = (id, l) => {
    const box = new FakeBox(id, l, () => undefined);
    box.launchFail = (n) => (n <= 8 ? connectError(14) : undefined);
    return box;
  };
  await book(provider);
  assert(account.only.armed);
});

test("exec returns output and exit code, and the command is one argv element", async (t) => {
  const { account, provider } = setup(t);
  const { handle } = await book(provider);
  const cmd = `echo "it's $(rm -rf /)" \`id\` '; touch /x'`;
  account.only.execute = () => ({ code: 3, out: "so", err: "se" });
  const result = await provider.act(handle, { type: "exec", cmd });
  assert.deepEqual(result, { text: "sose", exitCode: 3 });
  const launch = account.only.launched.find((a) => a.at(-1) === cmd)!;
  // The launcher script is a constant and never contains caller text.
  assert(account.only.launched.every((a) => !a[2].includes("rm -rf")));
  assert.equal(launch.at(-1), cmd);
  assert.deepEqual(launch.slice(0, 4), ["/bin/sh", "-c", launch[2], "sh"]);
  assert.deepEqual(launch.slice(5, 9), [
    "/bin/zsh",
    "-lc",
    'cd "$HOME/shiply" && eval "$1"',
    "zsh",
  ]);
  const everything = account.only.launched.flat();
  assert.equal(everything.filter((a) => a.includes("rm -rf")).length, 1);
});

test("lost replies never run a command twice", async (t) => {
  const { account, provider } = setup(t);
  const { handle } = await book(provider);
  const box = account.only;
  let calls = 0;
  box.execute = () => ({ code: 0, out: `run ${++calls}` });
  // Every launch performs the command, then the reply is lost, then it is retried.
  const seen = new Set<string>();
  box.launchLose = (n) => {
    return (
      n > box.launched.length - 1 && seen.size < 100 && !!seen.add(String(n))
    );
  };
  const result = await provider.act(handle, { type: "exec", cmd: "ping" });
  assert.equal(result.text, "run 1");
  assert.equal(calls, 1);
});

test("a failed launch retries only when the command did not start", async (t) => {
  const { account, provider } = setup(t);
  const { handle } = await book(provider);
  const box = account.only;
  let calls = 0;
  box.execute = () => ({ code: 0, out: `run ${++calls}` });
  const before = box.launched.length;
  box.launchFail = (n) => (n - before <= 2 ? connectError(14) : undefined);
  const result = await provider.act(handle, { type: "exec", cmd: "x" });
  assert.equal(result.text, "run 1");
  assert.equal(calls, 1);
  // Gives up after six attempts.
  box.launchFail = () => connectError(14);
  await assert.rejects(
    provider.act(handle, { type: "exec", cmd: "x" }),
    code("NAMESPACE_UNAVAILABLE"),
  );
  assert.equal(box.launched.length - before, 3 + 1 + 6);
});

test("a cancelled key stops retrying at once", async (t) => {
  const { account, provider } = setup(t);
  const { handle } = await book(provider);
  const box = account.only;
  const before = box.launched.length;
  box.launchFail = () => connectError(16);
  await assert.rejects(
    provider.act(handle, { type: "exec", cmd: "x" }),
    (e) => e instanceof KeyRejected && code("NAMESPACE_KEY_REJECTED")(e),
  );
  assert.equal(box.launched.length - before, 1);
  box.launchFail = () => gatewayError(403);
  await assert.rejects(
    provider.act(handle, { type: "exec", cmd: "x" }),
    code("NAMESPACE_KEY_TOO_LIMITED"),
  );
  assert.equal(box.launched.length - before, 2);
});

test("a command past its time is killed and reported", async (t) => {
  const { account, provider } = setup(t, { commandMs: 40 });
  const { handle } = await book(provider);
  const box = account.only;
  box.program = (argv) => (argv[0] === "/bin/zsh" ? "hang" : undefined);
  await assert.rejects(
    provider.act(handle, { type: "exec", cmd: "sleep 999" }),
    code("COMMAND_TIMEOUT"),
  );
  assert.equal(box.kills.length, 1);
  assert.match(box.kills[0], /^\/Users\/runner\/\.shiply\/[0-9a-f-]{36}$/);
});

test("transient read errors while polling are tolerated, a cancelled key is not", async (t) => {
  const { account, provider } = setup(t);
  const { handle } = await book(provider);
  const box = account.only;
  let fails = 3;
  box.readFail = (path) =>
    path.endsWith("/code") && fails-- > 0
      ? new Error("Premature close")
      : undefined;
  assert.equal(
    (await provider.act(handle, { type: "exec", cmd: "x" })).text,
    "ok\n",
  );
  box.readFail = (path) =>
    path.endsWith("/code") ? connectError(16) : undefined;
  await assert.rejects(
    provider.act(handle, { type: "exec", cmd: "x" }),
    (e) => e instanceof KeyRejected,
  );
  box.readFail = (path) =>
    path.endsWith("/code") ? new Error(KEY) : undefined;
  await assert.rejects(
    provider.act(handle, { type: "exec", cmd: "x" }),
    code("NAMESPACE_UNAVAILABLE"),
  );
  // Only the command we lost sight of is stopped.
  assert.equal(box.kills.length, 1);
});

test("big output is cut to its tail with a note", async (t) => {
  const { account, provider } = setup(t);
  const { handle } = await book(provider);
  account.only.execute = () => ({
    code: 0,
    out: "A".repeat(300 * 1024) + "TAIL",
    err: "E",
  });
  const { text } = await provider.act(handle, { type: "exec", cmd: "x" });
  assert(text!.length < 257 * 1024 + 100);
  assert(text!.includes("TAIL") && text!.endsWith("[output cut]"));
});

test("files: simple names, uploads, downloads and limits", async (t) => {
  const { account, provider } = setup(t);
  const { handle } = await book(provider);
  const box = account.only;
  await provider.act(handle, {
    type: "write",
    path: "a.txt",
    data: Buffer.from("hi"),
  });
  assert.equal(box.files.get("/Users/runner/shiply/a.txt")!.toString(), "hi");
  assert.equal(
    (
      await provider.act(handle, { type: "read", path: "a.txt" })
    ).data!.toString(),
    "hi",
  );
  for (const path of ["../a", "a/b", "", "-x", "a\0b", ".hidden"])
    await assert.rejects(
      provider.act(handle, { type: "write", path, data: Buffer.from("x") }),
      code("INVALID_PATH"),
    );
  await assert.rejects(
    provider.act(handle, { type: "read", path: "missing.txt" }),
    code("FILE_NOT_FOUND"),
  );
  // Relative to the work folder, or absolute.
  await provider.act(handle, {
    type: "upload",
    path: "sub/b.bin",
    data: Buffer.from("one"),
  });
  assert.equal(
    box.files.get("/Users/runner/shiply/sub/b.bin")!.toString(),
    "one",
  );
  await provider.act(handle, {
    type: "upload",
    path: "/Users/runner/Documents/c.txt",
    data: Buffer.from("two"),
  });
  assert(box.files.has("/Users/runner/Documents/c.txt"));
  await assert.rejects(
    provider.act(handle, {
      type: "upload",
      path: "a\0",
      data: Buffer.from("x"),
    }),
    code("INVALID_PATH"),
  );
  await assert.rejects(
    provider.act(handle, { type: "download", path: "x\0" }),
    code("INVALID_PATH"),
  );
  await assert.rejects(
    provider.act(handle, { type: "upload", path: "", data: Buffer.from("x") }),
    code("INVALID_PATH"),
  );
  // Append goes through a temp file and one argv element for each path.
  const weird = `/Users/runner/it's "q" $(x) \`y\`.txt`;
  await provider.act(handle, {
    type: "upload",
    path: weird,
    data: Buffer.from("A"),
  });
  await provider.act(handle, {
    type: "upload",
    path: weird,
    data: Buffer.from("B"),
    append: true,
  });
  assert.equal(box.files.get(weird)!.toString(), "AB");
  assert(box.runs.some((r) => r.at(-1) === weird));
  const down = await provider.act(handle, { type: "download", path: weird });
  assert.equal(down.data!.toString(), "AB");
  await assert.rejects(
    provider.act(handle, { type: "download", path: "nope" }),
    code("FILE_NOT_FOUND"),
  );
  box.files.set("/Users/runner/shiply/big", Buffer.from("x"));
  box.sizes["/Users/runner/shiply/big"] = 32 * 1024 * 1024 + 1;
  await assert.rejects(
    provider.act(handle, { type: "download", path: "big" }),
    code("FILE_TOO_LARGE"),
  );
  assert.equal(
    needs({ type: "upload", path: "a", data: Buffer.alloc(0) }),
    "files",
  );
  assert.equal(needs({ type: "download", path: "a" }), "files");
});

test("screen needs a real PNG", async (t) => {
  const { account, provider } = setup(t);
  const { handle } = await book(provider);
  const shot = await provider.act(handle, { type: "screen" });
  assert.equal(shot.data!.subarray(1, 4).toString(), "PNG");
  // No screenshot file is left behind.
  assert(![...account.only.files.keys()].some((f) => f.endsWith(".png")));
  account.only.png = Buffer.from("<html>not an image</html>");
  await assert.rejects(
    provider.act(handle, { type: "screen" }),
    code("ACTION_FAILED"),
  );
});

test("input runs inside the Mac, with key codes and flags set explicitly", async (t) => {
  const { account, provider } = setup(t);
  const { handle } = await book(provider);
  const box = account.only;
  const act = (a: Action) => provider.act(handle, a);
  await act({ type: "tap", x: 10, y: 20 });
  assert.deepEqual(box.osa.at(-1)!.slice(0, 4), [
    "/usr/bin/osascript",
    "-l",
    "JavaScript",
    "-e",
  ]);
  assert.deepEqual(box.osa.at(-1)!.slice(-3), ["--", "10", "20"]);
  await act({ type: "type", text: "-e rm\n$(x) 'q'" });
  assert.equal(box.osa.at(-1)!.at(-1), "-e rm\n$(x) 'q'");
  assert.equal(box.osa.at(-1)!.at(-2), "--");
  await act({ type: "press-key", key: "q", modifier: "command" });
  assert.deepEqual(box.osa.at(-1)!.slice(-3), ["--", "12", "1048576"]);
  await act({ type: "press-key", key: "Return" });
  assert.deepEqual(box.osa.at(-1)!.slice(-2), ["36", "0"]);
  await act({ type: "press-key", key: "a", modifier: "shift" });
  assert.deepEqual(box.osa.at(-1)!.slice(-2), ["0", "131072"]);
  await act({ type: "press-key", key: "f12" });
  assert.equal(box.osa.at(-1)!.at(-2), "111");
  await assert.rejects(
    act({ type: "press-key", key: "F13" }),
    code("UNSUPPORTED_KEY"),
  );
  await assert.rejects(
    act({ type: "press-key", key: "ctrl" }),
    code("UNSUPPORTED_KEY"),
  );
  await act({
    type: "drag",
    x: 1,
    y: 2,
    endX: 30,
    endY: 40,
    duration: 300,
  });
  assert.deepEqual(box.osa.at(-1)!.slice(-6), [
    "--",
    "1",
    "2",
    "30",
    "40",
    "300",
  ]);
  await act({ type: "scroll", direction: "down", amount: 300, x: 5, y: 6 });
  assert.deepEqual(box.osa.at(-1)!.slice(-5), ["--", "5", "6", "0", "-300"]);
  await act({ type: "scroll", direction: "left", amount: 20, x: 5, y: 6 });
  assert.deepEqual(box.osa.at(-1)!.slice(-2), ["20", "0"]);
  await assert.rejects(
    act({ type: "tap", x: NaN, y: 1 }),
    code("INVALID_ACTION"),
  );
  // The script itself is constant, so nothing typed can change it.
  const scripts = new Set(
    box.osa.filter((a) => a.includes("-e")).map((a) => a[4]),
  );
  assert(![...scripts].some((s) => s.includes("$(x)")));
  box.exitOf.osascript = 1;
  await assert.rejects(act({ type: "tap", x: 1, y: 1 }), code("ACTION_FAILED"));
});

test("launch tries the bundle id, then the app name", async (t) => {
  const { account, provider } = setup(t);
  const { handle } = await book(provider);
  const box = account.only;
  await provider.act(handle, { type: "launch", appId: "com.apple.TextEdit" });
  assert.deepEqual(box.opens, [["/usr/bin/open", "-b", "com.apple.TextEdit"]]);
  box.exitOf["-b"] = 1;
  await provider.act(handle, { type: "launch", appId: "TextEdit" });
  assert.deepEqual(box.opens.at(-1), ["/usr/bin/open", "-a", "TextEdit"]);
  box.exitOf["-a"] = 1;
  await assert.rejects(
    provider.act(handle, { type: "launch", appId: "Nope" }),
    code("ACTION_FAILED"),
  );
  await assert.rejects(
    provider.act(handle, { type: "launch", appId: "-a /etc" }),
    code("INVALID_APP"),
  );
  await provider.act(handle, {
    type: "open-url",
    url: "https://example.com/?a=$(x)",
  });
  assert.equal(box.opens.at(-1)![1], "https://example.com/?a=$(x)");
  await assert.rejects(
    provider.act(handle, { type: "open-url", url: "-a Calculator" }),
    code("INVALID_URL"),
  );
});

test("recording starts, stops and returns the mp4", async (t) => {
  const { account, provider } = setup(t);
  const { handle } = await book(provider);
  const box = account.only;
  await assert.rejects(
    provider.act(handle, { type: "record", state: "stop" }),
    code("NO_RECORDING"),
  );
  const real = setTimeout;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const started = provider.act(handle, { type: "record", state: "start" });
  for (let i = 0; i < 40; i++) {
    await new Promise((done) => setImmediate(done));
    t.mock.timers.tick(2000);
  }
  await started;
  void real;
  t.mock.timers.reset();
  assert(box.runs.some((r) => r.includes("-v")));
  const stopped = await provider.act(handle, { type: "record", state: "stop" });
  assert.equal(stopped.data!.subarray(4, 8).toString(), "ftyp");
  await assert.rejects(
    provider.act(handle, { type: "record", state: "stop" }),
    code("NO_RECORDING"),
  );
});

test("unsupported actions are refused", async (t) => {
  const { provider } = setup(t);
  const { handle } = await book(provider);
  for (const a of [
    { type: "inspect" },
    { type: "elements" },
    { type: "poster-png" },
  ] as Action[])
    await assert.rejects(provider.act(handle, a), code("UNSUPPORTED_ACTION"));
});

test("act refuses another label, a deleted Mac and a released one", async (t) => {
  const { account, provider } = setup(t);
  const { handle } = await book(provider);
  const other = `mac:box1:${"a".repeat(32)}`;
  await assert.rejects(
    namespace(KEY, "t", open(account), fast).act(other, {
      type: "exec",
      cmd: "x",
    }),
    code("MAC_MISMATCH"),
  );
  await assert.rejects(
    provider.act(`mac:ghost:${label}`, { type: "exec", cmd: "x" }),
    code("MAC_GONE"),
  );
  assert.equal(await provider.release(handle), true);
  await assert.rejects(
    provider.act(handle, { type: "exec", cmd: "x" }),
    code("MAC_GONE"),
  );
});

test("release is proved by not_found and nothing else", async (t) => {
  const { account, provider } = setup(t);
  const { handle } = await book(provider);
  // Gone only after two more lookups.
  account.removeLag = 2;
  assert.equal(await provider.release(handle), true);
  assert.equal(account.boxes.size, 0);

  // Still there for the whole wait: not released.
  const second = setup(t);
  const h2 = (await book(second.provider)).handle;
  second.account.removeLag = Infinity;
  assert.equal(await second.provider.release(h2), false);
  assert.equal(second.account.boxes.size, 1);

  // Delete failed with a lost reply but the Mac is gone: released.
  const third = setup(t);
  const h3 = (await book(third.provider)).handle;
  const box = third.account.only;
  box.removeError = () => {
    third.account.boxes.delete(box.id);
    return new Error("Premature close " + KEY);
  };
  assert.equal(await third.provider.release(h3), true);

  // Lookup errors other than not_found prove nothing.
  const fourth = setup(t);
  const h4 = (await book(fourth.provider)).handle;
  fourth.account.removeLag = 0;
  const get = fourth.account.get.bind(fourth.account);
  let seen = 0;
  fourth.account.get = async (id) => {
    if (seen++ > 0) throw connectError(14);
    return get(id);
  };
  assert.equal(await fourth.provider.release(h4), false);

  // A Mac that was never there is already released.
  const empty = setup(t);
  assert.equal(await empty.provider.release(`mac:ghost:${label}`), true);

  // Never deletes a Mac whose label is not this booking's.
  const fifth = setup(t);
  const h5 = (await book(fifth.provider)).handle;
  await assert.rejects(
    fifth.provider.release(h5.replace(label, "b".repeat(32))),
    code("MAC_MISMATCH"),
  );
  assert.equal(fifth.account.boxes.size, 1);
});

test("a cancelled key during release propagates", async (t) => {
  const { account, provider } = setup(t);
  const { handle } = await book(provider);
  account.getError = () => connectError(16);
  await assert.rejects(
    provider.release(handle),
    (e) => e instanceof KeyRejected,
  );
  account.getError = undefined;
  account.only.removeError = () => connectError(16);
  await assert.rejects(
    provider.release(handle),
    (e) => e instanceof KeyRejected && !leaks(e),
  );
});

test("timers delete the Mac at the end, and are cleared on release", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { account, provider } = setup(t);
  const a = await book(provider, 3);
  const box = account.only;
  // The timer counts from the create call on the real clock, so leave slack.
  t.mock.timers.tick(3 * 60_000 - 2000);
  await new Promise((done) => setImmediate(done));
  assert.equal(box.removed, 0);
  t.mock.timers.tick(2000);
  await new Promise((done) => setImmediate(done));
  assert.equal(box.removed, 1);
  assert.equal(account.boxes.size, 1);
  await assert.rejects(
    provider.act(a.handle, { type: "exec", cmd: "x" }),
    code("MAC_GONE"),
  );

  // A released booking leaves no timer behind to fire later.
  const second = setup(t);
  const b = await book(second.provider, 2, "other allocation");
  const gets = second.account.getCalls;
  assert.equal(await second.provider.release(b.handle), true);
  const afterRelease = second.account.getCalls;
  assert(afterRelease > gets);
  t.mock.timers.tick(5 * 60_000);
  await new Promise((done) => setImmediate(done));
  assert.equal(second.account.getCalls, afterRelease);
});

test("closing the provider silences its timers", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const account = new FakeAccount();
  const provider = namespace(KEY, "t", open(account), fast);
  await book(provider, 1);
  const box = account.only;
  provider.close();
  assert.equal(account.closed, 1);
  t.mock.timers.tick(5 * 60_000);
  await new Promise((done) => setImmediate(done));
  assert.equal(box.removed, 0);
});

test("a released booking stops a command that is still polling", async (t) => {
  const { account, provider } = setup(t, { commandMs: 5000 });
  const { handle } = await book(provider);
  account.only.program = (argv) =>
    argv[0] === "/bin/zsh" ? "hang" : undefined;
  const pending = provider.act(handle, { type: "exec", cmd: "sleep 99" });
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(await provider.release(handle), true);
  await assert.rejects(pending, code("MAC_GONE"));
});

test("errors never carry key text, however they arrive", async (t) => {
  const causes = [
    connectError(16),
    connectError(7),
    connectError(8),
    connectError(5),
    connectError(14),
    gatewayError(403),
    gatewayError(401),
    gatewayError(500),
    wrapped(connectError(16)),
    wrapped(wrapped(gatewayError(403))),
    new Error(KEY),
    Object.assign(new Error(KEY), { cause: new Error(KEY) }),
    new TypeError(KEY),
  ];
  const ops: [
    string,
    (a: FakeAccount, p: ReturnType<typeof namespace>) => Promise<unknown>,
  ][] = [
    ["create", (a, p) => ((a.createError = () => cause), book(p))],
    ["find", (a, p) => ((a.findError = () => cause), p.reconcile!(allocation))],
    ["owns", (a, p) => ((a.findError = () => cause), p.owns(allocation))],
    ["check", (a, p) => ((a.findError = () => cause), p.check())],
    ["check-get", (a, p) => ((a.getError = () => cause), p.check())],
    [
      "release-get",
      (a, p) => ((a.getError = () => cause), p.release(`mac:box1:${label}`)),
    ],
    [
      "act-get",
      (a, p) => (
        (a.getError = () => cause),
        p.act(`mac:box1:${label}`, { type: "exec", cmd: "x" })
      ),
    ],
  ];
  let cause: unknown;
  for (cause of causes)
    for (const [name, run] of ops) {
      const { account, provider } = setup(t);
      await assert.rejects(run(account, provider), (e) => {
        assert(e instanceof Fault, name + " is a Fault");
        assert(!leaks(e), name + " leaks");
        assert.equal((e as { cause?: unknown }).cause, undefined);
        assert.match(e.message, /^[A-Z_]+$/);
        return true;
      });
    }
});

test("check passes for a working key and maps the failures", async (t) => {
  const { account, provider } = setup(t);
  await provider.check();
  account.findError = () => connectError(7);
  await assert.rejects(provider.check(), code("NAMESPACE_KEY_TOO_LIMITED"));
  account.findError = () => connectError(16);
  await assert.rejects(provider.check(), (e) => e instanceof KeyRejected);
  account.findError = undefined;
  account.get = async () => account.make("x", "y");
  await assert.rejects(provider.check(), code("NAMESPACE_UNAVAILABLE"));
});

// The same shell text, run by a real /bin/sh against a temporary home.
const real = process.platform === "darwin" && existsSync("/bin/zsh");
async function onDisk(t: TestContext, timing = {}) {
  const home = mkdtempSync(join(tmpdir(), "ns-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, "shiply"));
  const account = new FakeAccount();
  let box!: RealBox;
  account.make = (id, l) => (box = new RealBox(id, l, home));
  const provider = namespace(KEY, "t", open(account), {
    ...fast,
    commandMs: 10_000,
    ...timing,
  });
  t.after(() => provider.close());
  await account.create({ name: "n", label });
  const act = (action: Action) => provider.act(`mac:box1:${label}`, action);
  return { box, home, act };
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test(
  "real shell: a lost reply never runs the command twice",
  { skip: !real },
  async (t) => {
    const { box, act } = await onDisk(t);
    box.lose = (n) => n <= 2;
    const result = await act({
      type: "exec",
      cmd: 'echo run >> "$HOME/count"; echo done',
    });
    assert.deepEqual(result, { text: "done\n", exitCode: 0 });
    assert.equal(box.count("count"), 1);
  },
);

test(
  "real shell: the command text arrives untouched and exit codes are kept",
  { skip: !real },
  async (t) => {
    const { act } = await onDisk(t);
    const quoted = await act({
      type: "exec",
      cmd: `printf '%s|' 'a"b$c' "it's"; echo "$((1+2))"; exit 7`,
    });
    assert.deepEqual(quoted, { text: `a"b$c|it's|3\n`, exitCode: 7 });
  },
);

test(
  "real shell: big output is cut to its tail",
  { skip: !real },
  async (t) => {
    const { act } = await onDisk(t);
    const { text } = await act({
      type: "exec",
      cmd: "head -c 300000 /dev/zero | tr '\\0' A; echo TAIL; echo oops >&2",
    });
    assert(text!.length < 256 * 1024 + 40, String(text!.length));
    assert(text!.includes("ATAIL\noops\n"));
    assert(text!.endsWith("[output cut]"));
  },
);

test(
  "real shell: a timed-out command and its children are killed",
  { skip: !real },
  async (t) => {
    const { act, home } = await onDisk(t, { commandMs: 1500 });
    await assert.rejects(
      act({
        type: "exec",
        cmd: 'echo $$ > "$HOME/zpid"; sleep 31 & echo $! > "$HOME/cpid"; wait',
      }),
      code("COMMAND_TIMEOUT"),
    );
    const pids = ["zpid", "cpid"].map((f) =>
      Number(readFileSync(join(home, f), "utf8")),
    );
    for (let i = 0; i < 40 && pids.some(alive); i++)
      await new Promise((done) => setTimeout(done, 100));
    assert.deepEqual(pids.map(alive), [false, false]);
  },
);

test("real shell: upload, append and download", { skip: !real }, async (t) => {
  const { act, home } = await onDisk(t);
  const path = `/Users/runner/it's "q" $(x) \`y\`.txt`;
  await act({ type: "upload", path, data: Buffer.from("A") });
  await act({ type: "upload", path, data: Buffer.from("B"), append: true });
  await act({ type: "upload", path: "deep/er/c.txt", data: Buffer.from("C") });
  assert.equal(readFileSync(join(home, "shiply/deep/er/c.txt"), "utf8"), "C");
  assert.equal((await act({ type: "download", path })).data!.toString(), "AB");
  await assert.rejects(
    act({ type: "download", path: "/Users/runner/missing" }),
    code("FILE_NOT_FOUND"),
  );
});

test("the screenshot is shrunk to points, and input uses those points", async (t) => {
  const { account, provider } = setup(t);
  const { handle } = await book(provider);
  await provider.act(handle, { type: "screen" });
  const shot = account.only.runs.find((r) => r[2]?.includes("screencapture"))!;
  assert.match(shot[2], /sips -z \$s "\$1"/);
  assert.match(shot.at(-1)!, /ModeGetHeight\(m\)\+' '\+.*ModeGetWidth\(m\)/);
  await provider.act(handle, { type: "tap", x: 10, y: 20 });
  // No pixel ratio anywhere, so a 1x, 2x or 3x display all work.
  assert.match(account.only.osa.at(-1)![4], /CGPointMake\(x,y\)/);
  assert.doesNotMatch(account.only.osa.at(-1)![4], /PixelWidth/);
});

test("file contents get the command limit, and running out of it has its own code", async (t) => {
  const seen: unknown[] = [];
  const box = wrap({
    id: "b",
    info: {},
    fs: {
      read: async (_: string, o: { timeoutMs: number }) => (
        seen.push({ timeoutMs: Math.ceil(o.timeoutMs / 1000) * 1000 }),
        new Uint8Array()
      ),
      writeFile: async (_: string, __: Buffer, o: unknown) => void seen.push(o),
    },
  } as never);
  await box.read("/a", 10, 180_000);
  await box.write("/a", Buffer.alloc(0), 180_000);
  await box.read("/a", 10);
  assert.deepEqual(seen, [
    { timeoutMs: 180_000 },
    { timeoutMs: 180_000 },
    { timeoutMs: 30_000 },
  ]);

  const { account, provider } = setup(t);
  const { handle } = await book(provider);
  const mac = account.only;
  const limits: unknown[] = [];
  const read = mac.read.bind(mac);
  const slow = () => {
    const e = new Error("timed out " + KEY);
    e.name = "DevboxTimeoutError";
    return e;
  };
  mac.files.set("/Users/runner/shiply/f", Buffer.from("x"));
  mac.read = async (path: string, max: number, ms?: number) => {
    if (path === "/Users/runner/shiply/f") limits.push(ms);
    return read(path, max);
  };
  await provider.act(handle, { type: "download", path: "f" });
  assert.deepEqual(limits, [fast.commandMs]);
  mac.readFail = (path) =>
    path === "/Users/runner/shiply/f" ? slow() : undefined;
  await assert.rejects(
    provider.act(handle, { type: "download", path: "f" }),
    code("TRANSFER_TIMEOUT"),
  );
  let writes = 0;
  mac.write = async () => {
    writes++;
    throw slow();
  };
  await assert.rejects(
    provider.act(handle, { type: "upload", path: "g", data: Buffer.from("x") }),
    code("TRANSFER_TIMEOUT"),
  );
  // Trying again would only run past the limit again.
  assert.equal(writes, 1);
});

test("a bounded read asks for max + 1 bytes and no more", async () => {
  let size = 0;
  let asked = 0;
  let most = 0;
  let running = 0;
  const box = wrap({
    id: "b",
    info: {},
    fs: {
      // Honours offset and length like the SDK. Infinity is /dev/zero.
      read: async (_: string, o: { offset: number; length: number }) => {
        asked += o.length;
        most = Math.max(most, ++running);
        await new Promise((done) => setImmediate(done));
        running--;
        return new Uint8Array(
          Math.max(0, Math.min(o.length, size - o.offset)),
        ).fill(1);
      },
    },
  } as never);
  const MB = 1024 * 1024;
  for (const [file, max] of [
    [0, 100],
    [7, 100],
    [100, 100],
    [3 * MB, 32 * MB],
    [30 * MB + 5, 32 * MB],
  ]) {
    size = file;
    const data = await box.read("/f", max);
    assert.equal(data.length, file);
    assert(data.every((byte) => byte === 1));
  }
  assert(most > 1 && most <= 8, String(most));
  size = Infinity;
  asked = 0;
  assert.equal((await box.read("/f", 32 * MB)).length, 32 * MB + 1);
  assert.equal(asked, 32 * MB + 1);
});

test("endless files are refused, and endless output is cut", async (t) => {
  const { account, provider } = setup(t);
  const { handle } = await book(provider);
  const mac = account.only;
  const path = "/Users/runner/shiply/a.txt";
  mac.files.set(path, Buffer.from("x"));
  mac.endless.add(path);
  for (const type of ["read", "download"] as const)
    await assert.rejects(
      provider.act(handle, { type, path: "a.txt" }),
      code("FILE_TOO_LARGE"),
    );
  // A link or a pipe is not a file.
  mac.program = (argv) =>
    argv[0] === "/usr/bin/stat"
      ? { code: 0, out: "9 Symbolic Link\n" }
      : undefined;
  await assert.rejects(
    provider.act(handle, { type: "read", path: "a.txt" }),
    code("FILE_NOT_FOUND"),
  );
  // The command finished, so refilled output is cut, not an error.
  mac.program = (argv, box, dir) => {
    if (argv[0] === "/bin/zsh") box.endless.add(dir + "/out");
    return undefined;
  };
  const result = await provider.act(handle, { type: "exec", cmd: "yes" });
  assert.equal(result.exitCode, 0);
  assert(result.text!.endsWith("\n[output cut]"));
  assert(result.text!.length < 300 * 1024);
});
