import { studioId } from "../studio.js";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { Platform } from "../limrun.js";
import type { Action, Result } from "../provider.js";
import { object, type Call } from "./cli.js";

// The server supplies a fixed set of sources. No Xcode project, signing identity or
// simulator is required in the build sandbox.
export function buildScript(dir: string, studio = false) {
  const app = studio ? "Offset" : "Marker";
  const sources = studio
    ? "-parse-as-library Offset.swift Seed.swift"
    : "main.swift";
  return `set -eu
cd ${dir}
mkdir ${app}.app
cat > ${app}.app/Info.plist <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>dev.agentdevices.${app}</string>
<key>CFBundleExecutable</key><string>${app}</string>
<key>CFBundleName</key><string>${app}</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundleSupportedPlatforms</key><array><string>iPhoneSimulator</string></array>
<key>MinimumOSVersion</key><string>16.0</string>
<key>UIDeviceFamily</key><array><integer>1</integer><integer>2</integer></array>
<key>UIApplicationSceneManifest</key><dict><key>UIApplicationSupportsMultipleScenes</key><false/><key>UISceneConfigurations</key><dict/></dict>
<key>UILaunchScreen</key><dict/>
</dict></plist>
PLIST
xcrun --sdk iphonesimulator swiftc -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" -target arm64-apple-ios16.0-simulator ${sources} -o ${app}.app/${app}
codesign --force --sign - ${app}.app
ditto -c -k --norsrc --keepParent ${app}.app ${app}.zip`;
}

async function execute(platform: Platform, call: Call, cmd: string) {
  const result = object(
    await (platform === "android"
      ? call("adb-shell", "--", "sh", "-c", cmd)
      : call("run", ...(platform === "xcode" ? ["--no-sync"] : []), "--", cmd)),
  );
  const { stdout, stderr, exitCode } = result;
  if (
    typeof stdout !== "string" ||
    typeof stderr !== "string" ||
    typeof exitCode !== "number" ||
    !Number.isInteger(exitCode) ||
    result.timedOut ||
    result.incomplete ||
    result.truncated
  )
    throw new Error("Incomplete Limrun execution");
  return { text: stdout + stderr, exitCode };
}

async function xcode(call: Call, cmd: string) {
  if ((await execute("xcode", call, cmd)).exitCode !== 0)
    throw new Error("Limrun Xcode command failed");
}

function labels(platform: Platform, tree: unknown) {
  const out: string[] = [];
  const roots = platform === "ios" ? tree : object(tree).nodes;
  if (!Array.isArray(roots)) throw new Error("Invalid Limrun element tree");
  const pending: unknown[] = [...roots].reverse();
  while (pending.length) {
    const node = object(pending.pop());
    const values =
      platform === "ios" ? [node.AXLabel] : [node.contentDesc, node.text];
    for (const value of values) {
      if (typeof value === "string" && value.trim()) out.push(value);
    }
    if (Array.isArray(node.children))
      pending.push(...[...node.children].reverse());
  }
  return out.join("\n");
}

function filename(platform: Platform, name: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(name))
    throw new Error("Expected a simple filename");
  return platform === "android" ? `/data/local/tmp/${name}` : name;
}

const maxVideo = 64 * 1024 * 1024;

async function recording(file: string) {
  if ((await stat(file)).size > maxVideo)
    throw new Error("Limrun recording too large");
  const data = await readFile(file);
  if (data.subarray(4, 8).toString() !== "ftyp")
    throw new Error("Invalid Limrun recording");
  return { data };
}

// The session's own video. It has its own ID, so an agent can still start and
// stop a recording, and a server restart does not lose the association.
const replayId = (digest: string) => "shiply-" + digest;

export async function startReplay(call: Call, digest: string) {
  await call("record", "start", replayId(digest));
}

export async function stopReplay(call: Call, cwd: string, digest: string) {
  const file = join(cwd, "replay.mp4");
  await call("record", "stop", replayId(digest), "--output", file);
  return (await recording(file)).data;
}

function confirmed(value: unknown, id: string) {
  const ack = object(value);
  if (ack.ok === false || (ack.instanceId && ack.instanceId !== id))
    throw new Error("Unconfirmed Android action");
}

async function android(
  call: Call,
  file: string,
  { id, digest }: { id: string; digest: string },
  action: Action,
): Promise<Result> {
  if (action.type === "type") {
    if (!action.text.isWellFormed() || action.text.includes("\0"))
      throw new Error("Invalid Android text");
    const ack = object(await call("type", "--focused", "--", action.text));
    if (
      ack.ok !== true ||
      ack.instanceId !== id ||
      ack.textLength !== action.text.length ||
      object(object(ack.target).selector).focused !== true
    )
      throw new Error("Unconfirmed Android input");
    return {};
  }
  switch (action.type) {
    case "install-url": {
      confirmed(await call("install", action.url), id);
      // The acknowledgement can come before the package manager is done.
      const deadline = Date.now() + 30_000;
      for (;;) {
        const { text } = await execute(
          "android",
          call,
          `pm path ${action.appId}`,
        );
        if (text?.includes("package:")) return {};
        if (Date.now() >= deadline)
          throw new Error("Android app was not installed");
        await wait(1000);
      }
    }
    case "launch":
      confirmed(
        await call(
          "launch-app",
          action.appId,
          "--detach",
          "--mode",
          "RelaunchIfRunning",
        ),
        id,
      );
      return {};
    case "open-url":
      confirmed(await call("open-url", action.url), id);
      return {};
  }
  if (action.type !== "record") throw new Error("Unsupported Limrun action");

  // Without an explicit ID, stop would select the latest recording on the guest.
  // Use the lease digest so a server restart cannot lose the association.
  const recordingId = "agentdevices-" + digest;
  const start = action.state === "start";
  const ack = object(
    await call(
      "record",
      action.state,
      recordingId,
      ...(start ? [] : ["--output", file]),
    ),
  );
  if (
    ack.ok !== true ||
    ack.instanceId !== id ||
    ack.recording !== start ||
    (start
      ? ack.recordingId !== recordingId || ack.persist !== false
      : ack.localPath !== file || ack.uploaded !== false)
  )
    throw new Error("Unconfirmed Android recording");
  return start ? {} : recording(file);
}

// Returned as bytes, because a page may show addresses that text would redact.
const json = (value: unknown): Result => ({
  data: Buffer.from(JSON.stringify(value)),
});

async function automate(
  call: Call,
  file: string,
  action: Action,
): Promise<Result> {
  switch (action.type) {
    case "elements": {
      const tree = await call("element-tree", "--visible-only");
      if (!Array.isArray(tree)) throw new Error("Invalid Limrun element tree");
      return json(tree);
    }
    case "info": {
      const { model, screenWidth, screenHeight } = object(await call("info"));
      return json({ model, screenWidth, screenHeight });
    }
    case "install-url": {
      const { bundleId } = object(await call("install", action.url));
      if (bundleId && bundleId !== action.appId)
        throw new Error("Installed app ID mismatch");
      return {};
    }
    case "launch":
      await call(
        "launch-app",
        action.appId,
        "--detach",
        "--mode",
        "RelaunchIfRunning",
      );
      return {};
    case "open-url":
      await call("open-url", action.url);
      return {};
    case "type":
      // Everything after -- is text, even when it starts with a dash.
      await call("type", "--require-focus", "--", action.text);
      return {};
    case "press-key":
      await call(
        "press-key",
        action.key,
        ...(action.modifier ? ["--modifier", action.modifier] : []),
      );
      return {};
    case "scroll":
      await call(
        "scroll",
        action.direction,
        "--amount",
        String(action.amount),
        "--momentum",
        "0",
        "--coordinate",
        `${action.x},${action.y}`,
      );
      return {};
    case "record": {
      if (action.state === "start") {
        await call("record", "start", "--no-audio");
        return {};
      }
      await call("record", "stop", "--output", file);
      return recording(file);
    }
    default:
      throw new Error("Unsupported Limrun action");
  }
}

export async function act(
  lease: { platform: Platform; id: string; digest: string },
  call: Call,
  cwd: string,
  action: Action,
): Promise<Result> {
  const { platform } = lease;
  const file = join(cwd, "download");
  switch (action.type) {
    case "exec":
      return execute(platform, call, action.cmd);
    case "write": {
      const dest = filename(platform, action.path);
      if (platform === "xcode") {
        // Xcode only offers whole-project sync. Avoid replacing other workspace
        // files and keep the encoded argument below Linux's 128 KiB limit.
        if (action.data.length > 80 * 1024)
          throw new Error("Xcode file too large");
        await xcode(
          call,
          `printf '%s' '${action.data.toString("base64")}' | base64 -D > ${dest}`,
        );
      } else {
        await writeFile(file, action.data);
        await call("push-file", file, dest);
      }
      return {};
    }
    case "poster-png": {
      if (platform !== "ios") throw new Error("Expected iOS");
      // The only readable app file is our own explicit export.
      await call(
        "pull-file",
        "Documents/Offset.png",
        file,
        "--bundle-id",
        studioId,
        "--container-type",
        "data",
      );
      const data = await readFile(file);
      if (
        data.length < 24 ||
        data.length > 16 * 1024 * 1024 ||
        !data
          .subarray(0, 8)
          .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
        data.readUInt32BE(16) !== 1600 ||
        data.readUInt32BE(20) !== 2000
      )
        throw new Error("Invalid Offset export");
      return { data };
    }
    case "read":
      await call(
        platform === "macos" ? "pull" : "pull-file",
        filename(platform, action.path),
        file,
      );
      return { data: await readFile(file) };
    case "build-ios": {
      const dir = "build-" + randomUUID();
      // Only the explicitly staged source directory is synced. HOME and the
      // CLI cache live outside this directory.
      await mkdir(join(cwd, dir));
      const studio = action.seed !== undefined;
      await writeFile(
        join(cwd, dir, studio ? "Offset.swift" : "main.swift"),
        action.source,
      );
      if (action.seed)
        await writeFile(join(cwd, dir, "Seed.swift"), action.seed);
      await call("sync", cwd, "--no-install");
      await xcode(call, buildScript(dir, studio));
      await call(
        "pull-file",
        `${dir}/${studio ? "Offset" : "Marker"}.zip`,
        file,
      );
      const data = await readFile(file);
      if (!data.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4])))
        throw new Error("Invalid simulator archive");
      return { data };
    }
    case "install": {
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(action.appId))
        throw new Error("Invalid app identifier");
      const path = join(
        cwd,
        randomUUID() + (platform === "android" ? ".apk" : ".zip"),
      );
      await writeFile(path, action.bundle);
      const install = await call("install", path, "--asset-ttl", "10m");
      const bundleId = install && object(install).bundleId;
      if (bundleId && bundleId !== action.appId)
        throw new Error("Installed app ID mismatch");
      await call(
        "launch-app",
        action.appId,
        ...(platform === "macos" ? [] : ["--detach"]),
      );
      return {};
    }
    case "screen": {
      await call("screenshot", file);
      const data = await readFile(file);
      if (
        !data
          .subarray(0, 8)
          .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
        !data.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
      )
        throw new Error("Invalid Limrun screenshot");
      return { data };
    }
    case "inspect":
      return {
        text: labels(
          platform,
          await call(
            "element-tree",
            ...(platform === "ios" ? ["--visible-only"] : []),
          ),
        ),
      };
    case "drag":
      if (platform === "android") {
        const result = object(
          await call(
            "adb-shell",
            "--",
            "input",
            "swipe",
            ...[
              action.x,
              action.y,
              action.endX,
              action.endY,
              action.duration,
            ].map(String),
          ),
        );
        if (result.exitCode !== 0) throw Error();
      } else if (platform === "macos") {
        await call(
          "drag",
          "--from",
          action.x + "," + action.y,
          "--to",
          action.endX + "," + action.endY,
          "--duration",
          String(action.duration),
        );
      } else throw Error();
      return {};
    case "type":
    case "press-key":
    case "scroll":
      if (platform === "android" && action.type === "type")
        return android(call, file, lease, action);
      if (platform === "ios") return automate(call, file, action);
      if (platform !== "android" && platform !== "macos") throw Error();
      if (action.type === "type") await call("type", "--", action.text);
      else if (action.type === "press-key")
        await call(
          "press-key",
          action.key,
          ...(action.modifier ? ["--modifier", action.modifier] : []),
        );
      else
        await call(
          "scroll",
          action.direction,
          "--amount",
          String(action.amount),
          ...(platform === "macos"
            ? ["--coordinate", action.x + "," + action.y]
            : ["--x", String(action.x), "--y", String(action.y)]),
        );
      return {};
    case "tap":
      if (![action.x, action.y].every((n) => Number.isSafeInteger(n) && n >= 0))
        throw new Error("Invalid tap coordinates");
      await call("tap", String(action.x), String(action.y));
      return {};
    default:
      if (platform === "android") return android(call, file, lease, action);
      if (platform !== "ios") throw new Error("Expected iOS");
      return automate(call, file, action);
  }
}
