import { Operations } from "../src/operations.js";
import { Store } from "../src/store.js";
import { http } from "../src/http.js";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
  mkdtemp,
  rm,
  readFile,
  readdir,
  truncate,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { installedLimrun, limrun } from "../src/limrun.js";
import type { Runner } from "../src/limrun/cli.js";
import { Registry, type Target } from "../src/provider.js";

const key = "allocation-key";
const secret = "synthetic-key";
const appId = "dev.agentdevices.Marker";
const archive = Buffer.from([80, 75, 3, 4, 8, 0]);
const jpeg = Buffer.from([255, 216, 255, 217]);
const response = (value: unknown, code = 0) => ({
  code,
  stdout: JSON.stringify(value),
});
const flag = (args: string[], name: string) => args[args.indexOf(name) + 1];

function stub(handler?: Runner) {
  const calls: string[][] = [];
  const homes = new Set<string>();
  let state = "";
  let platform = "";
  let label = "";
  let requested: string | undefined;
  const resource = () => ({
    metadata: {
      id: platform + "_one",
      labels: { agentdevices: label, agentdevicesmodel: requested },
    },
    status: { state, token: secret },
    consoleUrl: "private",
  });
  const run: Runner = async (args, options) => {
    calls.push(args);
    const { cwd, env } = options;
    homes.add(env.HOME!);
    assert.deepEqual(Object.keys(env).sort(), [
      "HOME",
      "LIM_API_KEY",
      "PATH",
      "TMPDIR",
    ]);
    assert.equal(env.LIM_API_KEY, secret);
    assert.equal(env.TMPDIR, env.HOME);
    assert.equal(cwd, join(env.HOME!, "work"));
    assert.notEqual(env.HOME, process.env.HOME);
    assert(!args.join(" ").includes(secret));
    for (const f of ["--json", "--no-create", "--no-daemon"])
      assert(args.includes(f));
    if (handler) return handler(args, options);
    switch (args[1]) {
      case "list":
        assert(args.includes("--all"));
        return response(
          state &&
            args[0] === platform &&
            flag(args, "--label-selector") === "agentdevices=" + label
            ? [resource()]
            : [],
        );
      case "create":
        platform = args[0];
        requested = args.includes("--model")
          ? flag(args, "--model")
          : undefined;
        label = flag(args, "--label").split("=")[1];
        state = "ready";
        return response(resource());
      case "delete":
        return response({ ok: true, id: args.at(-1) });
      default:
        throw new Error("Unexpected action");
    }
  };
  const provider = limrun(secret, run);
  function book(kind = "simulator", minutes = 5) {
    return provider.acquire({
      target: provider.targets.find((t) => t.kind === kind)!,
      key,
      minutes,
    });
  }
  return {
    provider,
    run,
    book,
    calls,
    homes,
    status: (value: string) => {
      state = value;
    },
  };
}

test("an allocation key gets one bounded booking, including concurrent callers and recovery", async () => {
  const s = stub();
  const [a, b] = await Promise.all([s.book(), s.book()]);
  assert.equal(a, b);
  assert.match(a, /^ios:ios_one:[a-f0-9]{32}$/);
  assert(!a.includes(secret));
  assert.deepEqual(
    s.calls.map((c) => c[1]),
    ["list", "create", "record"],
  );
  const args = s.calls[1];
  assert(args.includes("--reuse-if-exists") && args.includes("--no-open"));
  assert(!args.join(" ").includes(key));
  assert.equal(flag(args, "--hard-timeout"), "5m");
  assert.equal(flag(args, "--model"), "iphone");
  await assert.rejects(s.book("emulator"), /conflict/);
  await assert.rejects(s.book("simulator", 6), /conflict/);
  const fresh = limrun(secret, s.run);
  assert.equal(await fresh.reconcile!(key), a);
  assert.equal(
    await fresh.acquire({
      target: fresh.targets.find((t) => t.os === "ios")!,
      key,
      minutes: 5,
    }),
    a,
  );
  assert.equal(s.calls.filter((c) => c[1] === "create").length, 1);
  for (const home of s.homes) assert(!existsSync(home));
});

test("a lost allocation reply is recovered by label without another create", async () => {
  const s = stub();
  const p = limrun(secret, async (args, opts) => {
    const out = await s.run(args, opts);
    if (args[1] === "create") throw new Error(secret);
    return out;
  });
  const id = await p.acquire({
    target: p.targets.find((t) => t.os === "android")!,
    key,
    minutes: 4,
  });
  assert.match(id, /^android:android_one:/);
  assert.deepEqual(
    s.calls.map((a) => a[1]),
    ["list", "create", "list"],
  );
  assert(s.calls[1].includes("--no-connect"));
});

test("a timeout with no status stays unknown and cannot replay a create", async () => {
  const s = stub(async (args) =>
    args[1] === "create" ? { code: 1, stdout: secret } : response([]),
  );
  await assert.rejects(s.book(), /unconfirmed/);
  await assert.rejects(s.book(), /unconfirmed/);
  assert.equal(s.calls.filter((a) => a[1] === "create").length, 1);
  for (const home of s.homes) assert(!existsSync(home));
});

test("release requires terminal or absent status, including after restart", async () => {
  const s = stub();
  const lease = await s.book();
  const fresh = limrun(secret, s.run);
  for (const state of ["ready", "terminating", "terminated", ""]) {
    s.status(state);
    assert.equal(await fresh.release(lease), state === "terminated" || !state);
    assert.deepEqual(
      s.calls.slice(-2).map((a) => a[1]),
      ["delete", "list"],
    );
    assert.equal(s.calls.at(-2)!.at(-1), "ios_one");
  }
  for (const bad of [null, {}, [{ metadata: { id: "other" } }]]) {
    const broken = limrun(secret, async (args) =>
      args[1] === "list"
        ? response(bad)
        : response({ ok: true, id: "ios_one" }),
    );
    assert.equal(await broken.release(lease), false);
  }
});

test("Xcode stages only main.swift and pulls a standalone arm64 simulator zip", async () => {
  const lease = await stub().book("sandbox");
  const source = Buffer.from("import UIKit\nprint(42)");
  let dir = "";
  const s = stub(async (args, { cwd }) => {
    assert.equal(flag(args, "--id"), "xcode_one");
    if (args[1] === "sync") {
      [dir] = await readdir(cwd);
      assert.deepEqual(await readdir(cwd), [dir]);
      assert.deepEqual(await readdir(join(cwd, dir)), ["main.swift"]);
      assert.deepEqual(await readFile(join(cwd, dir, "main.swift")), source);
      assert(args.includes("--no-install"));
    } else if (args[1] === "run") {
      assert(args.includes("--no-sync"));
      const cmd = args.at(-1)!;
      for (const part of [
        "swiftc",
        "<key>UIDeviceFamily</key><array><integer>1</integer><integer>2</integer></array>",
        "iphonesimulator",
        "arm64-apple-ios16.0-simulator",
        appId,
        "Marker.app/Marker",
        "--keepParent Marker.app Marker.zip",
      ])
        assert(cmd.includes(part));
      assert(!cmd.includes(source.toString()));
      return response({ exitCode: 0, stdout: "", stderr: "" });
    } else {
      assert.equal(args.at(-2), dir + "/Marker.zip");
      await writeFile(args.at(-1)!, archive);
    }
    return response({});
  });
  assert.deepEqual(await s.provider.act(lease, { type: "build-ios", source }), {
    data: archive,
  });
  assert.deepEqual(
    s.calls.map((a) => a[1]),
    ["sync", "run", "pull-file"],
  );
  for (const home of s.homes) assert(!existsSync(home));
});

test("iOS install, launch, accessibility inspection and screen use the leased simulator", async () => {
  const lease = await stub().book();
  const s = stub(async (args) => {
    assert.equal(flag(args, "--id"), "ios_one");
    switch (args[1]) {
      case "install":
        assert.deepEqual(await readFile(args.at(-3)!), archive);
        assert.equal(flag(args, "--asset-ttl"), "10m");
        return response({ bundleId: appId });
      case "launch-app":
        assert.deepEqual(args.slice(-2), [appId, "--detach"]);
        return response({ ok: true });
      case "element-tree":
        assert(args.includes("--visible-only"));
        return response([
          {
            AXLabel: "Window",
            AXValue: "decoy",
            children: [{ AXLabel: "Actual UI", AXUniqueId: "decoy" }],
          },
        ]);
      case "screenshot":
        await writeFile(args.at(-1)!, jpeg);
        return response({});
      default:
        throw new Error();
    }
  });
  await s.provider.act(lease, { type: "install", appId, bundle: archive });
  assert.deepEqual(await s.provider.act(lease, { type: "inspect" }), {
    text: "Window\nActual UI",
  });
  assert.deepEqual(await s.provider.act(lease, { type: "screen" }), {
    data: jpeg,
  });
  assert.deepEqual(
    s.calls.map((a) => a[1]),
    ["install", "launch-app", "element-tree", "screenshot"],
  );
  for (const home of s.homes) assert(!existsSync(home));
});

test("Android supports shell results, files, UI labels, tapping and APK launch", async () => {
  const lease = await stub().book("emulator");
  const data = Buffer.from([0, 255, 136]);
  const s = stub(async (args) => {
    assert.equal(flag(args, "--id"), "android_one");
    if (args[1] === "adb-shell") {
      assert.deepEqual(args.slice(-4), ["--", "sh", "-c", "exit 9"]);
      return response({ exitCode: 9, stdout: "", stderr: "failed" }, 9);
    }
    if (args[1] === "element-tree")
      return response({
        xml: "hidden",
        nodes: [{ contentDesc: "Search" }, { text: "Text" }],
      });
    if (args[1] === "tap") assert.deepEqual(args.slice(-2), ["1", "2"]);
    if (args[1] === "push-file") {
      assert.equal(args.at(-1), "/data/local/tmp/a.txt");
      assert.deepEqual(await readFile(args.at(-2)!), data);
    }
    if (args[1] === "pull-file") await writeFile(args.at(-1)!, data);
    if (args[1] === "install") assert(args.at(-3)!.endsWith(".apk"));
    return response({ ok: true });
  });
  const act = s.provider.act.bind(s.provider, lease);
  assert.deepEqual(await act({ type: "exec", cmd: "exit 9" }), {
    exitCode: 9,
    text: "failed",
  });
  assert.deepEqual(await act({ type: "inspect" }), { text: "Search\nText" });
  await act({ type: "tap", x: 1, y: 2 });
  await act({ type: "write", path: "a.txt", data });
  assert.deepEqual(await act({ type: "read", path: "a.txt" }), { data });
  await act({ type: "install", bundle: archive, appId: "dev.example.app" });
  assert.equal(s.calls.at(-1)![1], "launch-app");
});

test("macOS VM uses its own commands and rejects sandbox and mobile-only actions", async () => {
  const lease = await stub().book("vm");
  const s = stub(async (args) => {
    assert.equal(args[0], "macos");
    assert.equal(flag(args, "--id"), "macos_one");
    if (args[1] === "run")
      return response({
        exitCode: 0,
        stdout: secret + " https" + "://private.invalid/path",
        stderr: "",
      });
    if (args[1] === "launch-app") assert(!args.includes("--detach"));
    return response({ bundleId: appId });
  });
  assert.deepEqual(
    await s.provider.act(lease, { type: "exec", cmd: "echo hi" }),
    { exitCode: 0, text: "[redacted] [redacted]" },
  );
  await s.provider.act(lease, { type: "install", bundle: archive, appId });
  await assert.rejects(s.provider.act(lease, { type: "inspect" }));
  await assert.rejects(
    s.provider.act(lease, { type: "build-ios", source: archive }),
  );
  assert.deepEqual(
    s.calls.map((a) => a[1]),
    ["run", "install", "launch-app"],
  );
});

test("malformed targets and unsafe paths fail before dispatch, CLI errors stay private", async () => {
  const s = stub(async () => {
    throw new Error(secret);
  });
  const lease = await stub().book();
  await assert.rejects(s.book("vm", 0));
  await assert.rejects(
    s.provider.acquire({
      target: { os: "ios", kind: "physical", capabilities: [] },
      minutes: 5,
      key,
    }),
  );
  await assert.rejects(s.provider.act(lease, { type: "read", path: "../a" }));
  await assert.rejects(s.provider.act(lease, { type: "tap", x: -1, y: 0 }));
  await assert.rejects(s.provider.act("ios:--help", { type: "screen" }));
  await assert.rejects(s.provider.act(lease, { type: "exec", cmd: "ls" }));
  assert.equal(s.calls.length, 0);
  await assert.rejects(
    s.provider.act(lease, { type: "install", appId, bundle: archive }),
    { message: "Limrun ios install failed" },
  );
  assert.equal(s.calls.length, 1);
  for (const home of s.homes) assert(!existsSync(home));
});

test("a failed compile never pulls an old archive, and a wrong bundle never launches", async () => {
  const builder = await stub().book("sandbox");
  const phone = await stub().book();
  const s = stub(async (args) => {
    if (args[1] === "run")
      return response({ stdout: "", stderr: secret, exitCode: 1 }, 1);
    if (args[1] === "install") return response({ bundleId: "dev.other.app" });
    return response({});
  });
  await assert.rejects(
    s.provider.act(builder, {
      type: "build-ios",
      source: Buffer.from("invalid"),
    }),
    { message: "Limrun Xcode command failed" },
  );
  await assert.rejects(
    s.provider.act(phone, { type: "install", appId, bundle: archive }),
    /mismatch/,
  );
  assert.deepEqual(
    s.calls.map((a) => a[1]),
    ["sync", "run", "install"],
  );
  for (const home of s.homes) assert(!existsSync(home));
});

test("a creating or ambiguous booking is never replaced", async () => {
  const s = stub();
  const lease = await s.book();
  s.status("creating");
  const fresh = limrun(secret, s.run);
  const request = {
    target: fresh.targets.find((t) => t.os === "ios")!,
    key,
    minutes: 5,
  };
  await assert.rejects(fresh.acquire(request), /unconfirmed/);
  assert.equal(await fresh.reconcile!(key), lease);
  const ambiguous = limrun(secret, async (args, opts) => {
    const out = await s.run(args, opts);
    const items = JSON.parse(out.stdout);
    return response([...items, ...items]);
  });
  await assert.rejects(ambiguous.reconcile!(key), /Ambiguous/);
  assert.equal(s.calls.filter((c) => c[1] === "create").length, 1);
});

test("Offset stages only the fixed pair and compiles an @main SwiftUI app", async () => {
  const lease = await stub().book("sandbox");
  const source = Buffer.from("app"),
    seed = Buffer.from("seed");
  const s = stub(async (args, { cwd }) => {
    if (args[1] === "sync") {
      const [dir] = await readdir(cwd);
      assert.deepEqual((await readdir(join(cwd, dir))).sort(), [
        "Offset.swift",
        "Seed.swift",
      ]);
      assert.deepEqual(await readFile(join(cwd, dir, "Seed.swift")), seed);
      assert.deepEqual(await readFile(join(cwd, dir, "Offset.swift")), source);
    } else if (args[1] === "run") {
      const cmd = args.at(-1)!;
      assert.match(
        cmd,
        /-parse-as-library Offset.swift Seed.swift -o Offset.app\/Offset/,
      );
      assert.match(cmd, /dev\.agentdevices\.Offset/);
      assert(!cmd.includes("Marker"));
      return response({ exitCode: 0, stdout: "", stderr: "" });
    } else {
      assert(args.at(-2)!.endsWith("/Offset.zip"));
      await writeFile(args.at(-1)!, archive);
    }
    return response({});
  });
  assert.deepEqual(
    await s.provider.act(lease, { type: "build-ios", source, seed }),
    { data: archive },
  );
});

test("Offset reads only the 1600 by 2000 app export", async () => {
  const lease = await stub().book();
  const bytes = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  bytes.writeUInt32BE(1600, 16);
  bytes.writeUInt32BE(2000, 20);
  const s = stub(async (args, { cwd }) => {
    assert.equal(args[1], "pull-file");
    assert.deepEqual(args.slice(-6), [
      "Documents/Offset.png",
      join(cwd, "download"),
      "--bundle-id",
      "dev.agentdevices.Offset",
      "--container-type",
      "data",
    ]);
    await writeFile(join(cwd, "download"), bytes);
    return response({});
  });
  const read = () => s.provider.act(lease, { type: "poster-png" });
  assert.deepEqual((await read()).data, bytes);
  bytes.writeUInt32BE(1, 16);
  await assert.rejects(read(), /Invalid Offset/);
});

test("a phone/tablet-only CLI cannot offer or dispatch a foldable", async () => {
  const calls: string[][] = [];
  const p = await installedLimrun(secret, async (args, { env }) => {
    calls.push(args);
    assert.equal(env.LIM_API_KEY, undefined);
    if (args[1] !== "create") return { code: 1, stdout: "" };
    return {
      code: 0,
      stdout:
        args[0] === "ios"
          ? "[--model iphone|ipad|wa\n   tch]"
          : "[--model phone|tablet]",
    };
  });
  assert.deepEqual(p.targets.map((t) => t.model).filter(Boolean), [
    "iphone",
    "ipad",
    "watch",
    "phone",
    "tablet",
  ]);
  await assert.rejects(
    p.acquire({
      target: {
        os: "android",
        kind: "emulator",
        model: "foldable",
        capabilities: [],
      },
      key,
      minutes: 1,
    }),
    /Unsupported/,
  );
  assert.deepEqual(calls.map((args) => args.join(" ")).sort(), [
    "android create --help",
    "android record --help",
    "android type --help",
    "ios create --help",
  ]);
});

function androidInfo(
  width: number,
  height: number,
  density: number,
  states: string[],
) {
  return {
    exitCode: 0,
    stdout: [
      "Physical size: " + width + "x" + height,
      "Physical density: " + density,
      "Supported states: [",
      ...states.map(
        (name, i) =>
          "  DeviceState{identifier=" +
          i +
          ", name='" +
          name +
          "', app_accessible=true},",
      ),
      "]",
    ].join("\n"),
  };
}

const tablet = androidInfo(1920, 1200, 240, ["DEFAULT"]);
const foldable = androidInfo(1248, 1296, 252, [
  "CLOSED",
  "HALF_OPENED",
  "OPENED",
]);
const phone = androidInfo(1080, 2400, 420, ["DEFAULT"]);

for (const [model, hardware] of [
  ["ipad", { model: "iPad Pro 11-inch (M4)" }],
  ["watch", { model: "Apple Watch Series 11 (46mm)" }],
  ["tablet", tablet],
  ["foldable", foldable],
] as const)
  test(
    model + " verifies the ready guest and survives a lost reply and restart",
    async () => {
      const s = stub();
      const run: Runner = async (args, opts) => {
        if (["info", "adb-shell", "screenshot", "tap"].includes(args[1])) {
          assert.equal(flag(args, "--id"), args[0] + "_one");
          assert(args.includes("--no-create"));
          if (args[1] === "screenshot") await writeFile(args.at(-1)!, jpeg);
          return response(hardware);
        }
        const result = await s.run(args, opts);
        if (args[1] === "create") throw Error("lost");
        return result;
      };
      const p = limrun(secret, run);
      const target = p.targets.find((t) => t.model === model)!;
      const request = { target, key, minutes: 1 };
      const [id, duplicate] = await Promise.all([
        p.acquire(request),
        p.acquire(request),
      ]);
      assert.equal(id, duplicate);
      const creates = s.calls.filter((a) => a[1] === "create");
      assert.equal(creates.length, 1);
      assert.equal(flag(creates[0], "--model"), model);
      assert.equal(
        creates[0].includes("--no-connect"),
        target.os === "android",
      );
      const other = p.targets.find(
        (t) => t.os === target.os && t.model !== model,
      )!;
      await assert.rejects(
        p.acquire({ ...request, target: other }),
        /conflict/,
      );
      const fresh = limrun(secret, run);
      assert.equal(await fresh.reconcile!(key), id);
      await assert.rejects(
        fresh.acquire({ ...request, target: other }),
        /unconfirmed/,
      );
      assert.deepEqual(await fresh.act(id, { type: "screen" }), { data: jpeg });
      await fresh.act(id, { type: "tap", x: 10, y: 20 });
      if (model === "watch") {
        assert.deepEqual(target.capabilities, ["screen", "tap"]);
        await assert.rejects(fresh.act(id, { type: "inspect" }), /Unsupported/);
        await assert.rejects(
          fresh.act(id, { type: "install", bundle: archive, appId }),
          /Unsupported/,
        );
      }
      s.status("terminated");
      assert.equal(await fresh.release(id), true);
    },
  );

test("wrong or unconfirmed models never yield a usable booking and remain releasable", async () => {
  for (const [model, hardware] of [
    ["ipad", { model: "iPhone 16 Pro" }],
    ["watch", {}],
    ["tablet", phone],
    ["tablet", foldable],
    ["foldable", tablet],
    ["foldable", { ...foldable, truncated: true }],
  ] as const) {
    const s = stub();
    const p = limrun(secret, async (args, opts) =>
      ["info", "adb-shell"].includes(args[1])
        ? response(hardware)
        : s.run(args, opts),
    );
    const target = p.targets.find((t) => t.model === model)!;
    await assert.rejects(
      p.acquire({ target, key, minutes: 1 }),
      /model unconfirmed/,
    );
    const cleanup = await p.reconcile!(key);
    assert(cleanup);
    s.status("terminated");
    assert(await p.release(cleanup));
    assert.equal(s.calls.filter((a) => a[1] === "create").length, 1);
  }
});

test("iPhone automation passes exact arguments and returns validated data", async () => {
  const lease = await stub().book();
  const mp4 = Buffer.concat([
    Buffer.from([0, 0, 0, 24]),
    Buffer.from("ftypisom"),
  ]);
  let video = mp4;
  const tree = [{ type: "Link", AXLabel: "https://example.com/a" }];
  const s = stub(async (args) => {
    if (args[1] === "element-tree") return response(tree);
    if (args[1] === "info")
      return response({ model: "iPhone", screenWidth: 400, screenHeight: 800 });
    if (args[1] === "record" && args.includes("stop"))
      await writeFile(flag(args, "--output"), video);
    return response({ ok: true });
  });
  const { act } = s.provider;
  const last = () => s.calls.at(-1)!;
  const parse = (r: { data?: Buffer }) => JSON.parse(r.data!.toString());
  // A page can show addresses. They must survive for the checks.
  assert.deepEqual(parse(await act(lease, { type: "elements" })), tree);
  assert.equal(parse(await act(lease, { type: "info" })).screenWidth, 400);
  await act(lease, { type: "type", text: "--enter" });
  assert.deepEqual(last().slice(-3), ["--require-focus", "--", "--enter"]);
  await act(lease, { type: "press-key", key: "a", modifier: "command" });
  assert.deepEqual(last().slice(-3), ["a", "--modifier", "command"]);
  await act(lease, { type: "open-url", url: "https://example.com/" });
  assert.deepEqual(last().slice(-1), ["https://example.com/"]);
  await act(lease, {
    type: "scroll",
    direction: "down",
    amount: 300,
    x: 1,
    y: 2,
  });
  assert.equal(flag(last(), "--coordinate"), "1,2");
  await act(lease, { type: "record", state: "start" });
  assert.deepEqual(await act(lease, { type: "record", state: "stop" }), {
    data: mp4,
  });
  video = Buffer.from("not a video");
  await assert.rejects(act(lease, { type: "record", state: "stop" }));
});

test("Mac and Android viewer input stays pinned to its existing Limrun instance", async () => {
  for (const kind of ["vm", "emulator"]) {
    const lease = await stub().book(kind);
    const s = stub(async (args) => {
      assert.equal(
        flag(args, "--id"),
        kind === "vm" ? "macos_one" : "android_one",
      );
      if (kind === "emulator" && args[1] === "type")
        return response({
          ok: true,
          instanceId: "android_one",
          textLength: 6,
          target: { selector: { focused: true } },
        });
      return response({ exitCode: 0 });
    });
    const installed = await installedLimrun(secret, androidRunner(s.run));
    const act = installed.act.bind(installed, lease);
    await act({ type: "drag", x: 1, y: 2, endX: 3, endY: 4, duration: 150 });
    await act({ type: "type", text: "--help" });
    await act({ type: "press-key", key: "enter" });
    await act({ type: "scroll", x: 1, y: 2, amount: 150, direction: "down" });
    assert.deepEqual(
      s.calls.map((a) => a[1]),
      [kind === "vm" ? "drag" : "adb-shell", "type", "press-key", "scroll"],
    );
    assert.deepEqual(s.calls[1].slice(-2), ["--", "--help"]);
    assert.deepEqual(
      s.calls[0].slice(-6),
      kind === "vm"
        ? ["--from", "1,2", "--to", "3,4", "--duration", "150"]
        : ["swipe", "1", "2", "3", "4", "150"],
    );
  }
});

// Excerpts from the pinned lim 0.78.1 help. Each action is probed separately.
const common = "--id=<value> --json --quiet --[no-]create --[no-]daemon";
const typeHelp = "$ lim android type TEXT --[no-]focused " + common;
const recordHelp =
  "$ lim android record ACTION [RECORDINGID] (start|stop) --output=<value> " +
  common;
function androidRunner(
  run: Runner,
  type = typeHelp,
  record = recordHelp,
): Runner {
  return async (args, options) => {
    if (args[2] !== "--help") return run(args, options);
    assert.equal(options.env.LIM_API_KEY, undefined);
    if (args[1] === "create")
      return {
        code: 0,
        stdout: args[0] === "android" ? "[--model phone|tablet|foldable]" : "",
      };
    return { code: 0, stdout: args[1] === "type" ? type : record };
  };
}

test("Android plans and restored leases require the specific installed command", async () => {
  const s = stub();
  const lease = await stub().book("emulator");
  for (const [type, record, caps] of [
    [typeHelp, recordHelp, ["input", "record"]],
    [typeHelp, recordHelp.replace("[RECORDINGID]", ""), ["input"]],
    [typeHelp, recordHelp.replace("--output", ""), ["input"]],
    [typeHelp.replace("--[no-]focused", ""), recordHelp, ["record"]],
    ["", "", []],
  ] as const) {
    const provider = await installedLimrun(
      secret,
      androidRunner(s.run, type, record),
    );
    const registry = new Registry([provider]);
    for (const model of ["phone", "tablet", "foldable"] as const) {
      for (const capability of ["input", "record"] as const) {
        const requested: Target = {
          os: "android",
          kind: "emulator",
          model,
          capabilities: [capability],
        };
        if (caps.some((c) => c === capability)) {
          assert.equal(registry.select(requested).provider, "limrun");
        } else {
          assert.throws(() => registry.select(requested), /UNSUPPORTED_TARGET/);
          await assert.rejects(
            provider.acquire({ target: requested, key, minutes: 1 }),
            /Unsupported/,
          );
          await assert.rejects(
            provider.act(
              lease,
              capability === "input"
                ? { type: "type", text: "test" }
                : { type: "record", state: "start" },
            ),
            /Unsupported/,
          );
        }
      }
    }
    if (!caps.some((c) => c === "input"))
      await assert.rejects(
        provider.act(lease, { type: "press-key", key: "a" }),
        /Unsupported/,
      );
  }
  assert.equal(s.calls.length, 0);
});

test("Android types literal text only into focus, and rejects failures without leaking diagnostics", async () => {
  const lease = await stub().book("emulator");
  const text = "--id=other %s $(date) 'hola' 測試 🌲";
  const ack = {
    ok: true,
    instanceId: "android_one",
    textLength: text.length,
    target: { selector: { focused: true } },
  };
  let result = response(ack);
  const s = stub(async () => result);
  const p = await installedLimrun(secret, androidRunner(s.run));
  const type = () => p.act(lease, { type: "type", text });
  assert.deepEqual(await type(), {});
  assert.deepEqual(s.calls[0].slice(-5), [
    "--id",
    "android_one",
    "--focused",
    "--",
    text,
  ]);
  for (result of [
    response({ ...ack, ok: false }),
    response({ ...ack, instanceId: "other" }),
    response({ ...ack, textLength: 1 }),
    response({ ...ack, target: { selector: { focused: false } } }),
    response({ error: secret + text }, 1),
  ]) {
    await assert.rejects(
      type(),
      /^(Error: )?(Unconfirmed Android input|Limrun android type failed)$/,
    );
  }
  await assert.rejects(p.act(lease, { type: "type", text: "a\0b" }));
  assert.equal(s.calls.length, 6);
  for (const home of s.homes) assert(!existsSync(home));
});

test("Android installs, launches and opens links, and waits for the package", async () => {
  const lease = await stub().book("emulator");
  const appId = "run.example.app";
  const url = "https://example.com/app.apk";
  const ack = { ok: true, instanceId: "android_one" };
  let checks = 0;
  let sent = response(ack);
  const s = stub(async (args) => {
    assert.equal(flag(args, "--id"), "android_one");
    if (args[1] !== "adb-shell") return sent;
    assert.deepEqual(args.slice(-4), ["--", "sh", "-c", "pm path " + appId]);
    const ready = ++checks > 1;
    return response({
      stdout: ready ? "package:/data/app/base.apk\n" : "",
      stderr: "",
      exitCode: ready ? 0 : 1,
    });
  });
  const p = await installedLimrun(secret, androidRunner(s.run));
  await p.act(lease, { type: "install-url", url, appId });
  assert.equal(checks, 2);
  assert.deepEqual(s.calls[0].slice(-2), ["android_one", url]);
  assert.equal(s.calls[0][1], "install");
  await p.act(lease, { type: "launch", appId });
  assert.equal(s.calls.at(-1)![1], "launch-app");
  assert.deepEqual(s.calls.at(-1)!.slice(-4), [
    appId,
    "--detach",
    "--mode",
    "RelaunchIfRunning",
  ]);
  await p.act(lease, { type: "open-url", url });
  assert.equal(s.calls.at(-1)![1], "open-url");
  assert.deepEqual(s.calls.at(-1)!.slice(-2), ["android_one", url]);
  sent = response({ ...ack, instanceId: "other" });
  await assert.rejects(p.act(lease, { type: "install-url", url, appId }));
  assert.equal(checks, 2);
});

test("Android stops only its own recording after restart and returns bounded MP4 bytes", async () => {
  const lease = await stub().book("emulator");
  const recordingId = "agentdevices-" + lease.split(":")[2];
  const ack = { ok: true, instanceId: "android_one" };
  const mp4 = await readFile("docs/proof/limrun-models.mp4");
  let video = mp4;
  let oversized = false;
  let override = {};
  const s = stub(async (args, { cwd }) => {
    assert.equal(flag(args, "--id"), "android_one");
    assert.equal(args[1], "record");
    if (args.includes("start")) {
      assert.deepEqual(args.slice(-3), ["android_one", "start", recordingId]);
      return response({
        ...ack,
        recording: true,
        persist: false,
        recordingId,
        ...override,
      });
    }
    const localPath = join(cwd, "download");
    assert.deepEqual(args.slice(-5), [
      "android_one",
      "stop",
      recordingId,
      "--output",
      localPath,
    ]);
    await writeFile(localPath, video);
    if (oversized) await truncate(localPath, 64 * 1024 * 1024 + 1);
    return response({
      ...ack,
      recording: false,
      uploaded: false,
      localPath,
      ...override,
    });
  });
  const provider = () => installedLimrun(secret, androidRunner(s.run));
  const record = async (state: "start" | "stop") =>
    (await provider()).act(lease, { type: "record", state });
  assert.deepEqual(await record("start"), {});
  assert.deepEqual((await record("stop")).data, mp4);
  override = { recordingId: "other" };
  await assert.rejects(record("start"), /Unconfirmed/);
  override = { localPath: "/other" };
  await assert.rejects(record("stop"), /Unconfirmed/);
  override = {};
  video = Buffer.from("no video");
  await assert.rejects(record("stop"), /Invalid Limrun recording/);
  oversized = true;
  await assert.rejects(record("stop"), /recording too large/);
  for (const home of s.homes) assert(!existsSync(home));
});

test("guided CLI and MCP replay focused typing and return the MP4 from the same lease", async (t) => {
  const video = await readFile("docs/proof/limrun-models.mp4");
  const driver = stub();
  let typed = 0,
    recording: string | undefined;
  const provider = await installedLimrun(
    secret,
    androidRunner(async (args, options) => {
      const ack = { ok: true, instanceId: "android_one" };
      if (args[1] === "type") {
        assert(recording);
        assert.deepEqual(args.slice(-3), ["--focused", "--", "Tide"]);
        typed++;
        return response({
          ...ack,
          textLength: 4,
          target: { selector: { focused: true } },
        });
      }
      if (args[1] === "record") {
        if (args.includes("start")) {
          recording = args.at(-1);
          return response({
            ...ack,
            recordingId: recording,
            recording: true,
            persist: false,
          });
        }
        assert.equal(args.at(-3), recording);
        recording = undefined;
        const localPath = flag(args, "--output");
        await writeFile(localPath, video);
        return response({
          ...ack,
          recording: false,
          uploaded: false,
          localPath,
        });
      }
      const result = await driver.run(args, options);
      if (args[1] === "delete") driver.status("");
      return result;
    }),
  );
  const dir = await mkdtemp(join(tmpdir(), "android-guided-"));
  const db = new Store(dir),
    server = createServer();
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const base = "http://127.0.0.1:" + addr.port;
  const registry = new Registry([provider]);
  server.on(
    "request",
    http(new Operations(db, () => registry), {
      resource: base + "/mcp",
      issuer: "https://test.invalid",
      verify: async () => "fixture",
    }),
  );
  const input = {
    goal: "Enter Tide",
    key: "clip",
    os: "android",
    kind: "emulator",
    allowCharges: true,
    minutes: 1,
    maxCents: 36,
    steps: [
      { type: "record", state: "start" },
      { type: "type", text: "Tide" },
      { type: "record", state: "stop" },
    ],
  };
  const cli = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "src/cli.ts", "task_run", JSON.stringify(input)],
    { env: { ...process.env, DEVICES_URL: base, DEVICES_TOKEN: "fixture" } },
  );
  const res = await fetch(base + "/mcp", {
    method: "POST",
    headers: {
      authorization: "Bearer fixture",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "tools/call",
      id: 1,
      params: { name: "task_run", arguments: { ...input, key: "replay" } },
    }),
  });
  const { result } = await res.json();
  assert(
    !result.isError,
    JSON.stringify(result.content?.[0]?.text).slice(0, 100),
  );
  for (const run of [JSON.parse(cli.stdout), result.structuredContent]) {
    assert.equal(run.state, "completed");
    assert.equal(run.release.state, "released");
    assert.deepEqual(Buffer.from(run.results[2].base64, "base64"), video);
  }
  assert.equal(typed, 2);
  assert.equal(db.active().length, 0);
  console.log(
    "Android CLI + MCP replay •",
    video.length,
    "MP4 bytes matched • 2 releases • no open leases",
  );
});

test("every phone session is filmed, and its replay is saved before the device is deleted", async (t) => {
  const video = await readFile("docs/proof/limrun-models.mp4");
  for (const os of ["ios", "android"] as const) {
    for (const lost of ["", "start", "stop"]) {
      const s = stub();
      let filming = false;
      const verbs: string[] = [];
      const run: Runner = async (args, options) => {
        if (args[1] === "record") {
          const state = args.includes("start") ? "start" : "stop";
          verbs.push(state);
          if (state === lost) return response({}, 1);
          const id = state === "start" ? args.at(-1)! : args.at(-3)!;
          assert.match(id, /^shiply-[a-f0-9]{32}$/);
          if (state === "start") filming = true;
          else {
            if (!filming) return response({}, 1);
            filming = false;
            await writeFile(flag(args, "--output"), video);
          }
          return response({ ok: true });
        }
        if (args[1] === "delete") {
          verbs.push("delete");
          s.status("terminated");
        }
        return s.run(args, options);
      };
      const provider = await installedLimrun(secret, androidRunner(run));
      const dir = await mkdtemp(join(tmpdir(), "filmed-"));
      const db = new Store(dir);
      t.after(async () => {
        db.close();
        await rm(dir, { recursive: true, force: true });
      });
      const ops = new Operations(db, () => new Registry([provider]));
      const call = (name: any, args: object) =>
        ops.call("alice", name, args) as Promise<any>;
      const { task } = await call("task_create", { goal: "Film it", key: "k" });
      const { lease } = await call("device_acquire", {
        task,
        key: "book",
        os,
        kind: os === "ios" ? "simulator" : "emulator",
        capabilities: ["screen"],
        minutes: 1,
      });
      assert.equal(db.get("alice", task).leases[0].replay, "recording");
      const released = await call("device_release", { task, lease });
      // Losing the video never keeps a paid device running.
      assert.equal(released.state, "released");
      assert.deepEqual(verbs, ["start", "stop", "delete"]);
      const l = db.get("alice", task).leases[0];
      assert.equal(l.replay, lost ? "none" : "ready");
      if (lost) continue;
      assert.deepEqual(
        db.replayBytes("alice", l.replayId!, 0, video.length),
        video,
      );
      assert.equal(db.replay("bob", l.replayId!), undefined);
      assert.throws(
        () => db.replayBytes("bob", l.replayId!, 0, 10),
        /NOT_FOUND/,
      );
    }
  }
});
