import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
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
import { instabox } from "../src/instabox.js";
import {
  BookingConflict,
  Fault,
  NotCreated,
  type Action,
} from "../src/provider.js";

const secret = "ibk_synthetic-key";
const key = "0ec556cd-9b5a-444f-9ce9-00000000000a";
const hex = key.replaceAll("-", "");
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);

type Exec = {
  argv: string[];
  stdin?: string;
  cwd?: string;
  timeoutSeconds: number;
  noHistory?: boolean;
};
type Machine = {
  id: string;
  template: { id: string };
  metadata: Record<string, string>;
  runtime: { ready: boolean };
};
type Call = {
  method: string;
  path: string;
  url: URL;
  headers: Headers;
  body: any;
  init: RequestInit;
};

const fail = (status: number, code = "x") =>
  Response.json({ error: { code, message: secret } }, { status });

// A small stateful InstaBox. `hook` can answer any request first.
function fake(t: TestContext) {
  const state = {
    calls: [] as Call[],
    machines: new Map<string, Machine>(),
    replies: new Map<string, unknown>(),
    files: new Map<string, Buffer>(),
    execs: [] as Exec[],
    operation: "succeeded",
    exec: (_: Exec): Partial<Record<string, unknown>> | undefined => undefined,
    hook: (_: Call): Response | Error | undefined => undefined,
  };
  const make = (body: any) => {
    const id = "m_" + "a".repeat(25) + "234567"[state.machines.size];
    state.machines.set(id, {
      id,
      template: { id: body.templateId },
      metadata: body.metadata,
      runtime: { ready: true },
    });
    return id;
  };
  const answer = (call: Call): Response => {
    const { method, path, url, body } = call;
    const [, , resource, id, sub] = path.split("/");
    if (path === "/v1/machines" && method === "GET") {
      const [k, v] = url.searchParams.get("metadata")!.split(":");
      const machines = [...state.machines.values()].filter(
        (m) => m.metadata[k!] === v,
      );
      return Response.json({ machines, nextCursor: null });
    }
    if (path === "/v1/machines") {
      const idem = call.headers.get("Idempotency-Key")!;
      if (!state.replies.has(idem))
        state.replies.set(idem, { id: "op_1", machineId: make(body) });
      return Response.json(state.replies.get(idem), { status: 202 });
    }
    if (resource === "operations")
      return Response.json({ id, state: state.operation });
    const found = state.machines.get(id!);
    if (sub === "usage")
      return Response.json({ vcpuSeconds: 3600, memGiBSeconds: 7200 });
    if (!found) return fail(404, "not_found");
    if (method === "DELETE") {
      state.machines.delete(id!);
      return Response.json({ id: "op_2" }, { status: 202 });
    }
    if (!sub) return Response.json(found);
    if (sub === "desktop") return Response.json({ running: true });
    if (sub === "files" && method === "PUT") {
      const data = Buffer.from(call.init.body as Buffer);
      state.files.set(url.searchParams.get("path")!, data);
      return Response.json({ size: data.length });
    }
    if (sub === "files") return new Response(new Uint8Array(png));
    state.execs.push(body);
    const script = body.argv.join(" ");
    return Response.json({
      stdout: script.includes("abilist")
        ? "x86_64,arm64-v8a\n"
        : script.includes("monkey")
          ? "Events injected: 1\n"
          : script.includes("sha256sum")
            ? "a".repeat(64) + "  file\n"
            : "",
      stderr: "",
      exitCode: 0,
      timedOut: false,
      truncated: false,
      ...state.exec(body),
    });
  };
  t.mock.method(globalThis, "fetch", async (href: string, init: any) => {
    const url = new URL(href);
    const call: Call = {
      method: init.method,
      path: url.pathname,
      url,
      headers: new Headers(init.headers),
      body: typeof init.body === "string" ? JSON.parse(init.body) : init.body,
      init,
    };
    state.calls.push(call);
    const forced = state.hook(call);
    if (forced instanceof Error) throw forced;
    return forced ?? answer(call);
  });
  const p = instabox(secret, { pollMs: 1 });
  const [linux, android] = p.targets;
  const acquire = (target = linux!, minutes = 5, k = key) =>
    p.acquire({ target, key: k, minutes });
  const posts = () =>
    state.calls.filter((c) => c.method === "POST" && c.path === "/v1/machines");
  return { state, make, p, linux: linux!, android: android!, acquire, posts };
}

const handle = async (f: ReturnType<typeof fake>, os: "linux" | "android") => {
  const h = await f.acquire(os === "linux" ? f.linux : f.android);
  f.state.execs.length = 0;
  f.state.calls.length = 0;
  return h;
};
const scripts = (f: ReturnType<typeof fake>) =>
  f.state.execs.map((e) => e.argv.join(" "));

test("creates one Linux VM with safe defaults and dispatches just before", async (t) => {
  const f = fake(t);
  let before: string[] = [];
  const h = await f.p.acquire({
    target: f.linux,
    key,
    minutes: 5,
    dispatch: () => (before = f.state.calls.map((c) => c.method)),
  });
  assert.match(h, /^linux:m_[a-z2-7]{26}$/);
  assert.deepEqual(before, ["GET"]);
  const [post] = f.posts();
  assert.deepEqual(post!.body, {
    name: "shiply-" + hex,
    templateId: "agent-browser",
    metadata: { "shiply-allocation": hex, "shiply-os": "linux" },
    failFast: true,
    vault: false,
    secrets: [],
    envSecrets: [],
    deleteAfterSeconds: 600,
  });
  assert.equal(post!.headers.get("Idempotency-Key"), key);
  assert.equal(post!.headers.get("X-API-Key"), secret);
  assert.equal(post!.init.redirect, "error");
  assert.ok(post!.init.signal);
  assert.equal(
    f.state.calls[0]!.url.searchParams.get("metadata"),
    "shiply-allocation:" + hex,
  );
  await assert.rejects(f.acquire(), /Reconcile/);
  assert.equal(f.p.accountTag?.length, 64);
  assert.equal(f.p.selfDeletes, true);
  assert.throws(() => instabox(" "));
});

test("refuses bad requests before any call", async (t) => {
  const f = fake(t);
  for (const minutes of [0, 16, 1.5])
    await assert.rejects(f.acquire(f.linux, minutes));
  await assert.rejects(f.acquire(f.linux, 5, "nope"));
  await assert.rejects(
    f.acquire({ ...f.linux, capabilities: ["exec", "record"] }),
  );
  await assert.rejects(f.acquire({ ...f.android, model: "tablet" }));
  assert.equal(f.state.calls.length, 0);
});

test("every definite refusal is NotCreated with a stable code", async (t) => {
  for (const [status, code, expected] of [
    [400, "bad_request", "INSTABOX_REFUSED"],
    [401, "invalid_key", "INSTABOX_KEY_REJECTED"],
    [402, "spend_limit_reached", "INSTABOX_BILLING"],
    [403, "template_not_allowed", "INSTABOX_NOT_ALLOWED"],
    [404, "not_found", "INSTABOX_REFUSED"],
    [429, "quota_exceeded", "INSTABOX_LIMIT_REACHED"],
    [503, "no_capacity", "INSTABOX_NO_CAPACITY"],
  ] as const) {
    const f = fake(t);
    f.state.hook = (c) =>
      c.method === "POST" ? fail(status, code) : undefined;
    await assert.rejects(f.acquire(), (e: Error) => {
      assert.ok(e instanceof NotCreated);
      assert.equal(e.message, expected);
      return true;
    });
    assert.equal(f.posts().length, 1);
    t.mock.restoreAll();
  }
});

test("a lost reply is replayed with the same key and makes one machine", async (t) => {
  const f = fake(t);
  let lost = false;
  f.state.hook = (c) => {
    if (c.method !== "POST" || c.path !== "/v1/machines" || lost) return;
    lost = true;
    // The server made the machine, then the reply vanished.
    f.state.replies.set(key, { id: "op_1", machineId: f.make(c.body) });
    return new Error(secret);
  };
  await f.acquire();
  const [first, second] = f.posts();
  assert.equal(f.posts().length, 2);
  assert.equal(first!.init.body, second!.init.body);
  assert.equal(second!.headers.get("Idempotency-Key"), key);
  assert.equal(f.state.machines.size, 1);
});

test("doubt is never NotCreated", async (t) => {
  for (const replies of [
    [new Error(secret), fail(401, "invalid_key")],
    [fail(409, "operation_conflict"), fail(429, "rate_limited")],
    [fail(503, "host_unavailable"), fail(500, "internal")],
    [new Response("<html>", { status: 403 }), new Response("no")],
  ]) {
    const f = fake(t);
    f.state.hook = (c) => (c.method === "POST" ? replies.shift() : undefined);
    await assert.rejects(f.acquire(), (e: Error) => {
      assert.ok(!(e instanceof Fault));
      assert.ok(!e.message.includes(secret));
      return true;
    });
    assert.equal(f.posts().length, 2);
    t.mock.restoreAll();
  }
});

test("a failed operation or a wrong machine is a plain error", async (t) => {
  const failed = fake(t);
  failed.state.operation = "failed";
  await assert.rejects(
    failed.acquire(),
    (e: Error) => !(e instanceof Fault) && /create failed/.test(e.message),
  );
  t.mock.restoreAll();
  const wrong = fake(t);
  wrong.state.hook = (c) => {
    const m = wrong.state.machines.get(c.path.split("/")[3]!);
    if (c.method === "GET" && m) m.template.id = "universal";
    return undefined;
  };
  await assert.rejects(wrong.acquire(), /Unconfirmed/);
});

test("a create that ended with no machine is NotCreated", async (t) => {
  const f = fake(t);
  f.state.hook = (c) => {
    if (!c.path.startsWith("/v1/operations/")) return;
    f.state.machines.clear();
    return Response.json({
      id: "op_1",
      state: "failed",
      error: { code: "no_capacity", message: secret },
    });
  };
  await assert.rejects(
    f.acquire(),
    (e: Error) =>
      e instanceof NotCreated && e.message === "INSTABOX_NO_CAPACITY",
  );
  t.mock.restoreAll();
  const none = fake(t);
  none.state.hook = (c) =>
    c.method === "POST" ? fail(503, "template_unavailable") : undefined;
  await assert.rejects(none.acquire(), NotCreated);
  assert.equal(none.posts().length, 1);
});

test("an existing labelled machine is a conflict that reconcile refuses", async (t) => {
  const f = fake(t);
  f.make({
    templateId: "agent-browser",
    metadata: { "shiply-allocation": hex },
  });
  await assert.rejects(f.acquire(), BookingConflict);
  assert.equal(f.posts().length, 0);
  await assert.rejects(f.p.reconcile(key), /conflict/);
});

test("reconcile finds by label across pages and never creates", async (t) => {
  const f = fake(t);
  assert.equal(await f.p.reconcile(key), undefined);
  const body = {
    templateId: "android",
    metadata: { "shiply-allocation": hex, "shiply-os": "android" },
  };
  const id = f.make(body);
  const other = f.make({ templateId: "x", metadata: {} });
  f.state.hook = (c) =>
    c.url.searchParams.has("cursor")
      ? undefined
      : Response.json({
          machines: [f.state.machines.get(other)],
          nextCursor: "2",
        });
  assert.equal(await f.p.reconcile(key), "android:" + id);
  f.state.hook = () => undefined;
  f.make(body);
  await assert.rejects(f.p.reconcile(key), /Ambiguous/);
  assert.equal(f.posts().length, 0);
});

test("Android waits for boot and requires x86_64", async (t) => {
  const f = fake(t);
  let polls = 0;
  f.state.exec = (e) =>
    e.argv.join(" ").includes("boot_completed") && ++polls < 3
      ? { exitCode: 1 }
      : undefined;
  assert.match(await f.acquire(f.android), /^android:m_/);
  assert.equal(polls, 3);
  assert.ok(scripts(f).some((s) => s.includes("adb get-state")));
  assert.ok(f.state.execs.every((e) => e.noHistory === true));
  t.mock.restoreAll();
  const arm = fake(t);
  arm.state.exec = (e) =>
    e.argv.join(" ").includes("abilist")
      ? { stdout: "arm64-v8a\n" }
      : undefined;
  await assert.rejects(arm.acquire(arm.android), /not x86_64/);
});

test("the guard unmounts the shared folder before the caller's text, in real bash", async (t) => {
  const f = fake(t);
  const h = await handle(f, "linux");
  const dir = mkdtempSync(join(tmpdir(), "instabox-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const stub = (name: string, body: string) => {
    writeFileSync(join(dir, name), "#!/bin/sh\n" + body);
    chmodSync(join(dir, name), 0o755);
  };
  const mounted = join(dir, "mounted");
  stub("mountpoint", `[ "$2" = /insta_volume ] && [ -f ${mounted} ]`);
  stub("sudo", 'shift; exec "$@"');
  const shell = (argv: string[]) =>
    spawnSync("bash", ["-c", ...argv.slice(2)], {
      env: { PATH: dir + ":/usr/bin:/bin" },
      encoding: "utf8",
    });
  const cmd = `echo "ran '$((1+1))'"; echo "\\""; exit 3`;
  await f.p.act(h, { type: "exec", cmd });
  const { argv } = f.state.execs[0]!;
  assert.deepEqual(argv.slice(0, 2), ["bash", "-lc"]);
  assert.equal(argv[4], cmd);
  assert.ok(!argv[2]!.includes("ran"));

  writeFileSync(mounted, "");
  stub("umount", `rm ${mounted}`);
  const ok = shell(argv);
  assert.equal(ok.stdout, "ran '2'\n\"\n", ok.stderr + ok.status);
  assert.equal(ok.status, 3);
  assert.ok(!existsSync(mounted));

  writeFileSync(mounted, "");
  stub("umount", "exit 1");
  const stuck = shell(argv);
  assert.equal(stuck.status, 97);
  assert.equal(stuck.stdout, "");
  f.state.exec = () => ({ exitCode: 97, stderr: stuck.stderr });
  await assert.rejects(
    f.p.act(h, { type: "exec", cmd }),
    /INSTABOX_SHARED_VOLUME/,
  );
});

test("exec reports timeouts and truncation and redacts the key", async (t) => {
  const f = fake(t);
  const h = await handle(f, "linux");
  f.state.exec = () => ({ stdout: secret, truncated: true, exitCode: 2 });
  assert.deepEqual(await f.p.act(h, { type: "exec", cmd: "env" }), {
    text: "[redacted]\n[output truncated]",
    exitCode: 2,
  });
  assert.equal(f.state.execs[0]!.timeoutSeconds, 180);
  f.state.exec = () => ({ timedOut: true, exitCode: 124 });
  await assert.rejects(
    f.p.act(h, { type: "exec", cmd: "sleep 999" }),
    /COMMAND_TIMEOUT/,
  );
  f.state.hook = () => fail(500);
  await assert.rejects(
    f.p.act(h, { type: "exec", cmd: "id" }),
    (e: Error) => e.message === "InstaBox request failed",
  );
  await assert.rejects(f.p.act(h + ":x", { type: "screen" }), /handle/);
  await assert.rejects(f.p.act("linux:m_../x", { type: "screen" }), /ID/);
});

test("Linux files refuse paths and links", async (t) => {
  const f = fake(t);
  const h = await handle(f, "linux");
  const data = Buffer.from("hello $(id)\n");
  for (const path of ["../x", "/etc/passwd", "a;b", "-rf", "a b", "$(id)"])
    await assert.rejects(f.p.act(h, { type: "write", path, data }), /filename/);
  await assert.rejects(
    f.p.act(h, { type: "write", path: "a", data: Buffer.alloc(80 * 1024 + 1) }),
  );
  assert.equal(f.state.execs.length, 0);

  const dir = realpathSync(mkdtempSync(join(tmpdir(), "instabox-")));
  t.after(() => rmSync(dir, { recursive: true }));
  f.state.exec = (e) => {
    const [bin, flags, c, script, ...args] = e.argv;
    assert.equal(e.cwd, "/data/home");
    const done = spawnSync(
      bin!,
      [flags!, c!, script!.replace("/data/home", dir), ...args],
      { cwd: dir, input: e.stdin ?? "", encoding: "utf8" },
    );
    return { stdout: done.stdout, exitCode: done.status };
  };
  await f.p.act(h, { type: "write", path: "a.txt", data });
  assert.deepEqual(readFileSync(join(dir, "a.txt")), data);
  assert.deepEqual(
    (await f.p.act(h, { type: "read", path: "a.txt" })).data,
    data,
  );
  symlinkSync(join(dir, "a.txt"), join(dir, "soft"));
  linkSync(join(dir, "a.txt"), join(dir, "hard"));
  for (const path of ["soft", "hard"]) {
    await assert.rejects(f.p.act(h, { type: "read", path }));
    await assert.rejects(
      f.p.act(h, { type: "write", path, data: Buffer.from("no") }),
    );
  }
  assert.deepEqual(readFileSync(join(dir, "a.txt")), data);
});

test("screenshots are downloaded, checked and always deleted", async (t) => {
  for (const os of ["linux", "android"] as const) {
    const f = fake(t);
    const h = await handle(f, os);
    assert.deepEqual((await f.p.act(h, { type: "screen" })).data, png);
    assert.match(scripts(f).at(-1)!, /^rm -rf -- \/tmp\/shiply-.*\.png$/);
    f.state.hook = (c) =>
      c.path.endsWith("/content") ? new Response("not a png") : undefined;
    await assert.rejects(f.p.act(h, { type: "screen" }), /NO_FRAME/);
    assert.match(scripts(f).at(-1)!, /^rm /);
    t.mock.restoreAll();
  }
});

test("only an x86_64 or pure APK reaches adb install", async (t) => {
  const f = fake(t);
  const h = await handle(f, "android");
  const dir = mkdtempSync(join(tmpdir(), "instabox-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const apk = (...names: string[]) => {
    const path = join(dir, "a.apk");
    spawnSync("python3", [
      "-I",
      "-c",
      "import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1],'w')\nfor n in sys.argv[2:]: z.writestr(n,'x')",
      path,
      ...names,
    ]);
    return readFileSync(path);
  };
  // Run the adapter's own python on the uploaded bytes.
  f.state.exec = (e) => {
    if (e.argv[0] !== "python3") return;
    const path = join(dir, "uploaded.apk");
    writeFileSync(path, f.state.files.get(e.argv[4]!)!);
    const done = spawnSync("python3", ["-I", "-c", e.argv[3]!, path], {
      encoding: "utf8",
    });
    return { stdout: done.stdout, exitCode: done.status };
  };
  const install = (bundle: Buffer) =>
    f.p.act(h, { type: "install", bundle, appId: "com.example.app" });
  await assert.rejects(
    install(apk("lib/arm64-v8a/a.so", "classes.dex")),
    /ANDROID_ABI_UNSUPPORTED/,
  );
  await assert.rejects(install(Buffer.from("junk")), /INVALID_APP_ARCHIVE/);
  assert.ok(!scripts(f).some((s) => s.startsWith("adb install")));
  assert.match(scripts(f).at(-1)!, /^rm /);
  for (const names of [
    ["classes.dex"],
    ["lib/x86_64/a.so", "lib/arm64-v8a/a.so"],
  ]) {
    f.state.execs.length = 0;
    await install(apk(...names));
    assert.deepEqual(
      f.state.execs.map((e) => e.argv[0] + " " + e.argv[1]),
      [
        "python3 -I",
        "adb install",
        "sha256sum " + f.state.execs[2]!.argv[1],
        "adb shell",
        "rm -rf",
        "adb shell",
      ],
    );
    assert.ok(scripts(f).at(-1)!.includes("monkey -p com.example.app"));
  }
  // The app is there, but it is an older copy: the file sent was another app.
  f.state.execs.length = 0;
  f.state.exec = (e) =>
    e.argv[0] === "python3"
      ? { stdout: "abis:\n" }
      : e.argv.join(" ").includes("pm path com.example.app")
        ? { stdout: "b".repeat(64) + "  /data/app/base.apk\n" }
        : undefined;
  await assert.rejects(install(apk("a")), /INSTALLED_APP_MISMATCH/);
  assert.ok(!scripts(f).some((s) => s.includes("monkey")));
});

test("install-url downloads over https only and deletes the file", async (t) => {
  const f = fake(t);
  const h = await handle(f, "android");
  const install = (url: string) =>
    f.p.act(h, { type: "install-url", url, appId: "com.example.app" });
  await assert.rejects(install("http://example.com/a.apk"), /INVALID_URL/);
  assert.equal(f.state.execs.length, 0);
  f.state.exec = (e) =>
    e.argv[0] === "stat"
      ? { stdout: "10\n" }
      : e.argv[0] === "python3"
        ? { stdout: "abis:armeabi-v7a\n" }
        : undefined;
  const url = "https://example.com/a.apk?x=$(id)";
  await assert.rejects(install(url), /ANDROID_ABI_UNSUPPORTED/);
  const { argv } = f.state.execs[0]!;
  assert.equal(argv[0], "curl");
  assert.equal(argv[argv.indexOf("--proto-redir") + 1], "=https");
  assert.equal(argv.at(-1), url);
  assert.match(scripts(f).at(-1)!, /^rm /);
});

test("Android input is quoted for the device shell", async (t) => {
  const f = fake(t);
  const h = await handle(f, "android");
  const act = (action: Action) => f.p.act(h, action);
  const sent = () => f.state.execs.at(-1)!.argv[2]!;
  const text = `it's 100%sure % "; reboot $(id) \`x\` %%s`;
  await act({ type: "type", text });
  // A real shell, plus input's own rule that %s means a space.
  const typed = spawnSync(
    "bash",
    ["-c", `input(){ printf '%s\\n' "$2"; }\n${sent()}`],
    { encoding: "utf8" },
  )
    .stdout.split("\n")
    .slice(0, -1)
    .map((part) => part.replaceAll("%s", " "))
    .join("");
  assert.equal(typed, text);
  for (const bad of ["é", "a\nb", ""])
    await assert.rejects(act({ type: "type", text: bad }), /UNSUPPORTED_TEXT/);
  await act({ type: "tap", x: 1, y: 2 });
  assert.equal(sent(), "input tap 1 2");
  await act({
    type: "drag",
    x: 1,
    y: 2,
    endX: 3,
    endY: 4,
    duration: 100,
  });
  assert.equal(sent(), "input swipe 1 2 3 4 100");
  await act({
    type: "scroll",
    direction: "down",
    amount: 500,
    x: 10,
    y: 300,
  });
  assert.equal(sent(), "input swipe 10 300 10 0 300");
  await act({ type: "press-key", key: "escape" });
  assert.equal(sent(), "input keyevent 4");
  await act({ type: "press-key", key: "a" });
  assert.equal(sent(), "input keyevent 29");
  for (const key of ["f1", "constructor"])
    await assert.rejects(act({ type: "press-key", key }), /UNSUPPORTED_ACTION/);
  await act({ type: "open-url", url: "https://a.test/?q='; reboot" });
  assert.ok(sent().includes(`-d 'https://a.test/?q='\\''; reboot'`));
  await assert.rejects(act({ type: "launch", appId: "a; reboot" }));
  await act({ type: "exec", cmd: "ls; id" });
  assert.deepEqual(f.state.execs.at(-1)!.argv, ["adb", "shell", "ls; id"]);
  await assert.rejects(act({ type: "elements" }), /UNSUPPORTED_ACTION/);
  await assert.rejects(
    act({ type: "record", state: "start" }),
    /UNSUPPORTED_ACTION/,
  );
});

test("Android inspect, info and files", async (t) => {
  const f = fake(t);
  const h = await handle(f, "android");
  f.state.exec = () => ({
    stdout: `<?xml version='1.0'?><hierarchy rotation="0"><node text="A &amp; B" content-desc=""><node text="" content-desc="&lt;go&gt;&#10;now" /></node><node text="last" /></hierarchy>`,
  });
  assert.equal(
    (await f.p.act(h, { type: "inspect" })).text,
    "A & B\n<go>\nnow\nlast",
  );
  f.state.exec = () => ({
    stdout: "Pixel\nPhysical size: 720x1280\nOverride size: 360x640\n",
  });
  assert.deepEqual(
    JSON.parse(String((await f.p.act(h, { type: "info" })).data)),
    { model: "Pixel", screenWidth: 360, screenHeight: 640 },
  );
  f.state.exec = () => undefined;
  f.state.execs.length = 0;
  await f.p.act(h, { type: "write", path: "a", data: Buffer.from("x") });
  await f.p.act(h, { type: "read", path: "a" });
  assert.match(scripts(f)[0]!, /^adb push \/tmp\/\S+ \/data\/local\/tmp\/a$/);
  assert.match(scripts(f)[2]!, /^adb pull \/data\/local\/tmp\/a \/tmp\//);
});

test("release is only true once the machine answers 404", async (t) => {
  const f = fake(t);
  const h = await handle(f, "linux");
  // Accepted, but the machine stays in "deleting".
  f.state.hook = (c) =>
    c.method === "DELETE" ? fail(409, "operation_conflict") : undefined;
  assert.equal(await f.p.release(h), false);
  const sent = f.state.calls.find((c) => c.method === "DELETE")!;
  assert.equal(sent.headers.get("X-Confirm-Delete"), h.split(":")[1]);
  assert.match(sent.headers.get("Idempotency-Key")!, /^[0-9a-f-]{36}$/);
  f.state.hook = () => new Error(secret);
  assert.equal(await f.p.release(h), false);
  // The reply is lost after the delete happened.
  f.state.hook = (c) => {
    if (c.method !== "DELETE") return;
    f.state.machines.clear();
    return new Error(secret);
  };
  assert.equal(await f.p.release(h), true);
  assert.equal(await f.p.release(h), true);
});

test("release never deletes a machine without Shiply's label", async (t) => {
  const f = fake(t);
  const id = f.make({ templateId: "agent-browser", metadata: {} });
  assert.equal(await f.p.release("linux:" + id), false);
  assert.ok(!f.state.calls.some((c) => c.method === "DELETE"));
});

test("actual cost rounds up, is zero on free and unknown on trouble", async (t) => {
  const f = fake(t);
  const h = "linux:m_" + "a".repeat(26);
  // 1 vCPU-hour and 2 GiB-hours: 0.85 cents.
  assert.equal(await f.p.actualCents!(h), 1);
  const booked = Date.UTC(2026, 10, 1);
  await f.p.actualCents!(h, booked);
  assert.equal(
    f.state.calls.at(-1)!.url.searchParams.get("from"),
    new Date(booked).toISOString(),
  );
  f.state.hook = () => Response.json({ vcpuSeconds: "1" });
  assert.equal(await f.p.actualCents!(h), undefined);
  f.state.hook = () => fail(500);
  assert.equal(await f.p.actualCents!(h), undefined);
  f.state.hook = (c) =>
    c.path === "/v1/templates"
      ? Response.json({ templates: [] })
      : Response.json({
          machines: 0,
          limits: { maxMachines: 1 },
          org: { tier: "free" },
        });
  await f.p.refresh!();
  assert.equal(await f.p.actualCents!(h), 0);
});

test("availability reflects the last cached free check", async (t) => {
  const template = (id: string, extra = {}) => ({
    id,
    arch: "x86_64",
    creatable: true,
    latest: true,
    ...extra,
  });
  const both = [template("agent-browser"), template("android")];
  const check = async (
    usage: unknown,
    templates: unknown[] = both,
  ): Promise<unknown[]> => {
    const f = fake(t);
    assert.equal(f.p.availability!(f.linux), undefined);
    f.state.hook = (c) =>
      usage instanceof Response || usage instanceof Error
        ? usage
        : Response.json(c.path === "/v1/usage" ? usage : { templates });
    await Promise.all([f.p.refresh!(), f.p.refresh!()]);
    await f.p.refresh!();
    assert.equal(f.state.calls.length, 2);
    t.mock.restoreAll();
    return [f.p.availability!(f.linux), f.p.availability!(f.android)];
  };
  const usage = (machines: number, limits: object) => ({ machines, limits });
  const all = (value: string) => [value, value];
  assert.deepEqual(await check(usage(0, { maxMachines: 1 })), all("available"));
  assert.deepEqual(await check(usage(1, { maxMachines: 1 })), all("saturated"));
  assert.deepEqual(
    await check(usage(9, { maxMachines: 0, unlimited: ["maxMachines"] })),
    all("available"),
  );
  assert.deepEqual(
    await check(usage(0, { maxMachines: 1 }), [
      template("agent-browser", { arch: "arm64" }),
      template("android", { latest: false }),
    ]),
    all("unavailable"),
  );
  assert.deepEqual(await check(fail(401)), all("unavailable"));
  assert.deepEqual(await check(fail(403)), all("unavailable"));
  assert.deepEqual(await check(fail(500)), all("unknown"));
  assert.deepEqual(await check(new Error(secret)), all("unknown"));
  assert.deepEqual(await check({ nonsense: true }), all("unknown"));
});
