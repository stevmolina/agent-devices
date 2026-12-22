import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  BookingConflict,
  Fault,
  NotCreated,
  type Action,
  type Provider,
  type Result,
  type Target,
} from "./provider.js";

const base = "https://api.instabox.sh";
const home = "/data/home";
const maxBytes = 80 * 1024;
const maxPng = 16 * 1024 * 1024;
const maxApk = 200 * 1024 * 1024;
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const label = "shiply-allocation";
const templates = { linux: "agent-browser", android: "android" } as const;
// List prices in dollars per hour. Egress and disk are not counted.
const vcpuHour = 0.004;
const gibHour = 0.00225;

type OS = keyof typeof templates;
type Instabox = Provider & {
  reconcile(key: string): Promise<string | undefined>;
};

// A paid workspace mounts one folder into every machine. Unmount it in the same
// bash process that then runs the caller's text, which arrives only as $1.
const sharedMarker = "shiply-shared-volume";
const guard = `command -v mountpoint >/dev/null || { echo ${sharedMarker} >&2; exit 97; }
for d in /insta_volume /insta_drive; do
  if mountpoint -q "$d"; then sudo -n umount -l "$d" >/dev/null 2>&1; fi
done
for d in /insta_volume /insta_drive; do
  if mountpoint -q "$d"; then echo ${sharedMarker} >&2; exit 97; fi
done
if [ -n "$1" ]; then exec bash -c -- "$1"; fi`;

// Open once and check the descriptor before truncating, so links are never
// followed. The name is an argument and the contents arrive on stdin.
const fileScript = `import base64, os, stat, sys
if os.getcwd() != "${home}": sys.exit(1)
write = sys.argv[2] == "write"
mode = os.O_WRONLY | os.O_CREAT if write else os.O_RDONLY
fd = os.open(sys.argv[1], os.O_NOFOLLOW | os.O_NONBLOCK | mode, 0o600)
s = os.fstat(fd)
if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1: sys.exit(1)
if write:
    data = base64.b64decode(sys.stdin.read())
    os.ftruncate(fd, 0)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
else:
    with os.fdopen(fd, "rb") as f:
        data = f.read(${maxBytes + 1})
    if len(data) > ${maxBytes}: sys.exit(1)
    print(base64.b64encode(data).decode() + "!")`;

const abiScript = `import re, sys, zipfile
found = set()
for name in zipfile.ZipFile(sys.argv[1]).namelist():
    m = re.match(r"lib/([A-Za-z0-9_-]+)/.", name)
    if m: found.add(m.group(1))
print("abis:" + ",".join(sorted(found)))`;

// Android keycodes for the key names the other adapters accept.
const keys: Record<string, number> = {
  enter: 66,
  backspace: 67,
  escape: 4,
  back: 4,
  home: 3,
  tab: 61,
  up: 19,
  down: 20,
  left: 21,
  right: 22,
};
[..."0123456789"].forEach((c, i) => (keys[c] = 7 + i));
[..."abcdefghijklmnopqrstuvwxyz"].forEach((c, i) => (keys[c] = 29 + i));

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid InstaBox response");
  return value as Record<string, unknown>;
}

function machineId(value: unknown): string {
  if (typeof value !== "string" || !/^m_[a-z2-7]{26}$/.test(value))
    throw new Error("Invalid InstaBox machine ID");
  return value;
}

function parse(handle: string): { os: OS; id: string } {
  const [os, id, ...rest] = handle.split(":");
  if ((os !== "linux" && os !== "android") || rest.length)
    throw new Error("Invalid InstaBox handle");
  return { os, id: machineId(id) };
}

function hexKey(key: string) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(key))
    throw new Error("Expected a UUID allocation key");
  return key.toLowerCase().replaceAll("-", "");
}

function filename(name: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(name))
    throw new Error("Expected a simple filename");
  return name;
}

function appName(id: string) {
  if (!/^[A-Za-z][A-Za-z0-9_.]{0,254}$/.test(id))
    throw new Error("Invalid app identifier");
  return id;
}

// For Android's own shell, which adb hands one command line.
const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

const temp = (ext: string) => `/tmp/shiply-${randomUUID()}.${ext}`;

function point(...values: number[]) {
  if (!values.every((n) => Number.isSafeInteger(n) && n >= 0))
    throw new Error("Invalid coordinate");
  return values.join(" ");
}

function unescapeXml(s: string) {
  const named: Record<string, string> = {
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    amp: "&",
  };
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] !== "#") return named[e] ?? all;
    const code = Number(e[1] === "x" ? "0" + e.slice(1) : e.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

function labels(xml: string) {
  const out: string[] = [];
  for (const [, attributes] of xml.matchAll(
    /<node\b((?:\s+[\w:-]+="[^"]*")*)\s*\/?>/g,
  ))
    for (const name of ["content-desc", "text"]) {
      const value = attributes!.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
      if (value?.trim()) out.push(unescapeXml(value));
    }
  return out.join("\n");
}

// A refusal with a readable error body means no machine was made.
function refusal(status: number, code: string) {
  if (status === 401) return "INSTABOX_KEY_REJECTED";
  if (status === 402) return "INSTABOX_BILLING";
  if (status === 403) return "INSTABOX_NOT_ALLOWED";
  if (status === 429) return "INSTABOX_LIMIT_REACHED";
  if (status === 503 && code === "no_capacity") return "INSTABOX_NO_CAPACITY";
  // The docs say of this one that nothing was created.
  if (status === 503 && code === "template_unavailable")
    return "INSTABOX_REFUSED";
  if (status === 400 || status === 404) return "INSTABOX_REFUSED";
}

export function instabox(
  apiKey: string,
  options: { pollMs?: number } = {},
): Instabox {
  if (!apiKey.trim()) throw new Error("Missing InstaBox key");
  const pollMs = options.pollMs ?? 1000;
  const attempted = new Set<string>();
  const conflicts = new Set<string>();

  // Errors are replaced: transport errors and bodies can hold the key or URLs.
  async function send(
    method: string,
    path: string,
    init: { body?: string | Buffer; headers?: Record<string, string> } = {},
    timeout = 30_000,
  ) {
    try {
      return await fetch(base + path, {
        method,
        headers: {
          "X-API-Key": apiKey,
          ...(typeof init.body === "string"
            ? { "Content-Type": "application/json" }
            : {}),
          ...init.headers,
        },
        ...(init.body === undefined
          ? {}
          : { body: init.body as string | Uint8Array<ArrayBuffer> }),
        redirect: "error",
        signal: AbortSignal.timeout(timeout),
      });
    } catch {
      throw new Error("InstaBox request failed");
    }
  }

  async function read(response: Response) {
    try {
      return record(await response.json());
    } catch {
      throw new Error("Invalid InstaBox response");
    }
  }

  async function json(
    method: string,
    path: string,
    body?: object,
    timeout?: number,
  ) {
    const response = await send(
      method,
      path,
      body ? { body: JSON.stringify(body) } : {},
      timeout,
    );
    if (response.ok) return read(response);
    await response.body?.cancel();
    throw new Error("InstaBox request failed");
  }

  // undefined only when the API itself says there is no such machine.
  async function machine(id: string) {
    const response = await send("GET", "/v1/machines/" + id);
    if (response.ok) return read(response);
    if (response.status === 404) {
      record((await read(response)).error);
      return undefined;
    }
    await response.body?.cancel();
    throw new Error("InstaBox request failed");
  }

  // The label is checked here too, in case the server ignores the filter.
  async function labelled(hex: string) {
    const found: { id: string; os: unknown }[] = [];
    let cursor = "";
    for (let page = 0; page < 20; page++) {
      const query = new URLSearchParams({ metadata: `${label}:${hex}` });
      if (cursor) query.set("cursor", cursor);
      const { machines, nextCursor } = await json(
        "GET",
        "/v1/machines?" + query,
      );
      if (!Array.isArray(machines)) throw new Error("Invalid machine list");
      for (const value of machines) {
        const m = record(value);
        const metadata = record(m.metadata);
        if (metadata[label] === hex)
          found.push({ id: machineId(m.id), os: metadata["shiply-os"] });
      }
      if (nextCursor === null || nextCursor === "") return found;
      if (typeof nextCursor !== "string") break;
      cursor = nextCursor;
    }
    throw new Error("Invalid machine list");
  }

  async function exec(
    id: string,
    command: { argv: string[]; stdin?: string; cwd?: string },
    timeoutSeconds = 60,
    noHistory = true,
  ) {
    const { stdout, stderr, exitCode, timedOut, truncated } = await json(
      "POST",
      `/v1/machines/${id}/exec`,
      { ...command, timeoutSeconds, ...(noHistory ? { noHistory } : {}) },
      (timeoutSeconds + 30) * 1000,
    );
    if (
      typeof stdout !== "string" ||
      typeof stderr !== "string" ||
      typeof exitCode !== "number" ||
      !Number.isInteger(exitCode) ||
      typeof timedOut !== "boolean" ||
      typeof truncated !== "boolean"
    )
      throw new Error("Invalid InstaBox command result");
    return { stdout, stderr, exitCode, timedOut, truncated };
  }

  // Housekeeping: anything but a whole, successful run is a failure.
  async function run(
    id: string,
    argv: string[],
    code = "INSTABOX_COMMAND_FAILED",
    timeoutSeconds?: number,
  ) {
    const result = await exec(id, { argv }, timeoutSeconds);
    if (result.timedOut || result.truncated || result.exitCode !== 0)
      throw new Fault(code);
    return result.stdout;
  }

  const adb = (id: string, script: string, code?: string) =>
    run(id, ["adb", "shell", script], code);

  const remove = (id: string, path: string) =>
    run(id, ["rm", "-rf", "--", path]).catch(() => undefined);

  function checkGuard(result: { exitCode: number; stderr: string }) {
    if (result.exitCode === 97 && result.stderr.includes(sharedMarker))
      throw new Fault("INSTABOX_SHARED_VOLUME");
  }

  async function upload(id: string, path: string, data: Buffer) {
    const response = await send(
      "PUT",
      `/v1/machines/${id}/files?${new URLSearchParams({ path })}`,
      { body: data, headers: { "Content-Type": "application/octet-stream" } },
      120_000,
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("InstaBox upload failed");
    }
    if ((await read(response)).size !== data.length)
      throw new Error("InstaBox upload was incomplete");
  }

  async function download(id: string, path: string, max: number) {
    const response = await send(
      "GET",
      `/v1/machines/${id}/files/content?${new URLSearchParams({ path })}`,
      {},
      120_000,
    );
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (response.ok && response.body) {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return Buffer.concat(chunks);
        size += value.length;
        if (size > max) break;
        chunks.push(value);
      }
      await reader.cancel();
    } else await response.body?.cancel();
    throw new Error("InstaBox download failed");
  }

  async function screenshot(id: string, os: OS): Promise<Result> {
    const path = temp("png");
    if (os === "linux") {
      const desktop = await json("POST", `/v1/machines/${id}/desktop`, {
        action: "start",
        width: 1280,
        height: 800,
      });
      if (desktop.running !== true) throw new Fault("NO_FRAME");
    }
    try {
      await run(
        id,
        os === "linux"
          ? ["env", "DISPLAY=:1", "scrot", "-o", path]
          : ["bash", "-c", 'adb exec-out screencap -p > "$1"', "bash", path],
        "NO_FRAME",
      );
      const data = await download(id, path, maxPng);
      if (!data.subarray(0, 8).equals(png)) throw new Fault("NO_FRAME");
      return { data };
    } finally {
      await remove(id, path);
    }
  }

  // Checks the APK's native builds before Android ever sees it.
  async function install(id: string, apk: string, appId: string) {
    const out = await run(
      id,
      ["python3", "-I", "-c", abiScript, apk],
      "INVALID_APP_ARCHIVE",
    );
    const list = out.match(/^abis:([A-Za-z0-9_,-]*)$/m)?.[1];
    if (list === undefined) throw new Fault("INVALID_APP_ARCHIVE");
    if (list && !list.split(",").includes("x86_64"))
      throw new Fault("ANDROID_ABI_UNSUPPORTED");
    await run(id, ["adb", "install", "-r", apk], "APP_INSTALL_FAILED", 180);
    // An older copy of the app may already be there, so compare the file itself.
    const [sent] = (await run(id, ["sha256sum", apk])).split(" ");
    const installed = await adb(
      id,
      `p=$(pm path ${appId} | head -n 1) && sha256sum "\${p#package:}"`,
      "INSTALLED_APP_MISMATCH",
    );
    if (!/^[a-f0-9]{64}$/.test(sent!) || installed.split(" ")[0] !== sent)
      throw new Fault("INSTALLED_APP_MISMATCH");
  }

  async function launch(id: string, appId: string) {
    const out = await adb(
      id,
      `monkey -p ${appName(appId)} -c android.intent.category.LAUNCHER 1`,
      "APP_LAUNCH_FAILED",
    );
    if (!out.includes("Events injected: 1"))
      throw new Fault("APP_LAUNCH_FAILED");
  }

  async function agentExec(id: string, os: OS, cmd: string) {
    if (cmd.includes("\0")) throw new Fault("INVALID_COMMAND");
    const result = await exec(
      id,
      {
        argv:
          os === "linux"
            ? ["bash", "-lc", guard, "bash", cmd]
            : ["adb", "shell", cmd],
      },
      180,
      false,
    );
    if (os === "linux") checkGuard(result);
    if (result.timedOut) throw new Fault("COMMAND_TIMEOUT");
    const text = (result.stdout + result.stderr).replaceAll(
      apiKey,
      "[redacted]",
    );
    return {
      text: result.truncated ? text + "\n[output truncated]" : text,
      exitCode: result.exitCode,
    };
  }

  async function linux(id: string, action: Action): Promise<Result> {
    if (action.type === "screen") return screenshot(id, "linux");
    if (action.type !== "read" && action.type !== "write")
      throw new Fault("UNSUPPORTED_ACTION");
    const write = action.type === "write";
    if (write && action.data.length > maxBytes) throw new Error("File too big");
    const result = await exec(id, {
      argv: [
        "python3",
        "-IS",
        "-c",
        fileScript,
        filename(action.path),
        action.type,
      ],
      cwd: home,
      ...(write ? { stdin: action.data.toString("base64") } : {}),
    });
    if (result.timedOut || result.truncated || result.exitCode !== 0)
      throw new Error("InstaBox file operation failed");
    if (write) return {};
    const encoded = result.stdout.trimEnd();
    const data = Buffer.from(encoded.slice(0, -1), "base64");
    if (data.length > maxBytes || data.toString("base64") + "!" !== encoded)
      throw new Error("Invalid InstaBox file content");
    return { data };
  }

  async function android(id: string, action: Action): Promise<Result> {
    switch (action.type) {
      case "screen":
        return screenshot(id, "android");
      case "read":
      case "write": {
        const device = "/data/local/tmp/" + filename(action.path);
        const path = temp("file");
        try {
          if (action.type === "write") {
            await upload(id, path, action.data);
            await run(id, ["adb", "push", path, device]);
            return {};
          }
          await run(id, ["adb", "pull", device, path]);
          return { data: await download(id, path, maxPng) };
        } finally {
          await remove(id, path);
        }
      }
      case "install": {
        const appId = appName(action.appId);
        const apk = temp("apk");
        try {
          await upload(id, apk, action.bundle);
          await install(id, apk, appId);
        } finally {
          await remove(id, apk);
        }
        await launch(id, appId);
        return {};
      }
      case "install-url": {
        const appId = appName(action.appId);
        if (!/^https:\/\//i.test(action.url)) throw new Fault("INVALID_URL");
        const apk = temp("apk");
        try {
          await run(
            id,
            [
              "curl",
              "-fsSL",
              "--proto",
              "=https",
              "--proto-redir",
              "=https",
              "--max-redirs",
              "5",
              "--max-filesize",
              String(maxApk),
              "--max-time",
              "150",
              "-o",
              apk,
              "--url",
              action.url,
            ],
            "DOWNLOAD_FAILED",
            170,
          );
          // Older curl only applies the limit when the size is announced.
          const size = Number(await run(id, ["stat", "-c", "%s", apk]));
          if (!(size > 0 && size <= maxApk)) throw new Fault("DOWNLOAD_FAILED");
          await install(id, apk, appId);
        } finally {
          await remove(id, apk);
        }
        return {};
      }
      case "launch":
        await launch(id, action.appId);
        return {};
      case "open-url": {
        if (!/^[a-z][a-z0-9+.-]*:[^\0]{1,4000}$/i.test(action.url))
          throw new Fault("INVALID_URL");
        // am exits 0 even when nothing can open the link.
        const out = await adb(
          id,
          `am start -a android.intent.action.VIEW -d ${quote(action.url)} 2>&1`,
          "OPEN_URL_FAILED",
        );
        if (/^Error/m.test(out)) throw new Fault("OPEN_URL_FAILED");
        return {};
      }
      case "inspect": {
        const dump = `/data/local/tmp/shiply-ui-${randomUUID()}.xml`;
        const xml = await run(id, [
          "bash",
          "-c",
          'adb shell uiautomator dump "$1" >/dev/null && adb exec-out cat "$1"; s=$?; adb shell rm -f "$1"; exit $s',
          "bash",
          dump,
        ]);
        if (!xml.includes("<hierarchy")) throw new Fault("INSPECT_FAILED");
        return { text: labels(xml) };
      }
      case "info": {
        const out = await adb(id, "getprop ro.product.model; wm size");
        const [model] = out.split("\n");
        // An override, when set, is listed last and is what taps use.
        const size = [...out.matchAll(/size: (\d+)x(\d+)/g)].at(-1);
        if (!model?.trim() || !size) throw new Error("Invalid Android info");
        return {
          data: Buffer.from(
            JSON.stringify({
              model: model.trim(),
              screenWidth: Number(size[1]),
              screenHeight: Number(size[2]),
            }),
          ),
        };
      }
      case "tap":
        await adb(id, `input tap ${point(action.x, action.y)}`);
        return {};
      case "drag": {
        const { x, y, endX, endY, duration } = action;
        await adb(id, `input swipe ${point(x, y, endX, endY, duration)}`);
        return {};
      }
      case "scroll": {
        const { x, y, amount, direction } = action;
        // Scrolling down means the finger moves up, and so on.
        const dx = { up: 0, down: 0, left: 1, right: -1 }[direction];
        const dy = { up: 1, down: -1, left: 0, right: 0 }[direction];
        const end = point(
          Math.max(0, x + dx * amount),
          Math.max(0, y + dy * amount),
        );
        await adb(id, `input swipe ${point(x, y)} ${end} 300`);
        return {};
      }
      case "press-key": {
        const code = Object.hasOwn(keys, action.key)
          ? keys[action.key]
          : undefined;
        if (code === undefined || action.modifier)
          throw new Fault("UNSUPPORTED_ACTION");
        await adb(id, `input keyevent ${code}`);
        return {};
      }
      case "type": {
        if (!/^[\x20-\x7e]+$/.test(action.text))
          throw new Fault("UNSUPPORTED_TEXT");
        // input reads %s as a space, so never send a literal % and s together.
        const script = action.text
          .split(/(?<=%)(?=s)/)
          .map((part) => `input text ${quote(part.replaceAll(" ", "%s"))}`)
          .join(" && ");
        await adb(id, script);
        return {};
      }
      default:
        throw new Fault("UNSUPPORTED_ACTION");
    }
  }

  // One create attempt. Only a readable refusal proves nothing was made.
  async function create(body: string, key: string) {
    try {
      const response = await send("POST", "/v1/machines", {
        body,
        headers: { "Idempotency-Key": key },
      });
      const reply = await read(response);
      if (response.ok) {
        const { id, machineId: made } = reply;
        if (typeof id === "string" && /^op_[A-Za-z0-9]{1,64}$/.test(id))
          return { operation: id, id: machineId(made) };
        return {};
      }
      const { code } = record(reply.error);
      if (typeof code !== "string") return {};
      return { refused: refusal(response.status, code) };
    } catch {
      return {};
    }
  }

  async function started(operation: string, id: string, hex: string, os: OS) {
    const deadline = Date.now() + 180_000;
    const pause = async () => {
      if (Date.now() > deadline) throw new Error("InstaBox create timed out");
      await sleep(pollMs);
    };
    for (;;) {
      // A failed read says nothing about the operation, so ask again.
      const op = await json(
        "GET",
        `/v1/operations/${operation}?wait=25s`,
        undefined,
        40_000,
      ).catch(() => undefined);
      if (op?.state === "succeeded") break;
      if (op?.state === "failed") {
        // A host can fill up after the create was accepted. The operation is
        // over, so a machine that is not there now never will be.
        if (!(await machine(id)))
          throw new NotCreated(
            (op.error as { code?: unknown } | null | undefined)?.code ===
              "no_capacity"
              ? "INSTABOX_NO_CAPACITY"
              : "INSTABOX_REFUSED",
          );
        throw new Error("InstaBox create failed");
      }
      await pause();
    }
    for (;;) {
      const m = await machine(id).catch(() => null);
      if (m === undefined) throw new Error("InstaBox machine is missing");
      if (m) {
        const metadata = record(m.metadata);
        if (
          m.id !== id ||
          metadata[label] !== hex ||
          metadata["shiply-os"] !== os ||
          record(m.template).id !== templates[os]
        )
          throw new Error("Unconfirmed InstaBox machine");
        if (record(m.runtime).ready === true) return;
      }
      await pause();
    }
  }

  async function booted(id: string) {
    const deadline = Date.now() + 120_000;
    const script =
      '[ "$(docker exec instabox-android getprop sys.boot_completed 2>/dev/null)" = 1 ] && [ "$(adb get-state 2>/dev/null)" = device ]';
    for (;;) {
      const result = await exec(id, { argv: ["bash", "-c", script] }, 20).catch(
        () => undefined,
      );
      if (result?.exitCode === 0) break;
      if (Date.now() > deadline) throw new Error("Android did not boot");
      await sleep(pollMs);
    }
    const abis = await adb(id, "getprop ro.product.cpu.abilist");
    if (!abis.trim().split(",").includes("x86_64"))
      throw new Error("Android is not x86_64");
  }

  // What the last free check saw. It only ever feeds availability().
  let seen:
    | {
        status: "ok" | "rejected" | "unknown";
        tier?: string;
        full?: boolean;
        ready?: Set<string>;
      }
    | undefined;
  let checkedAt = 0;
  let checking: Promise<void> | undefined;

  async function check() {
    try {
      const replies = await Promise.all(
        ["/v1/usage", "/v1/templates"].map((path) =>
          send("GET", path, {}, 5000),
        ),
      );
      if (replies.some((r) => r.status === 401 || r.status === 403)) {
        seen = { status: "rejected" };
        return;
      }
      if (replies.some((r) => !r.ok)) throw new Error("check failed");
      const [usage, catalog] = await Promise.all(replies.map(read));
      const { maxMachines, unlimited } = record(usage!.limits);
      const { machines } = usage!;
      if (
        !Number.isInteger(machines) ||
        !Number.isInteger(maxMachines) ||
        !Array.isArray(catalog!.templates)
      )
        throw new Error("check failed");
      const tier = usage!.org ? record(usage!.org).tier : undefined;
      seen = {
        status: "ok",
        ...(typeof tier === "string" ? { tier } : {}),
        full:
          !(Array.isArray(unlimited) && unlimited.includes("maxMachines")) &&
          (machines as number) >= (maxMachines as number),
        ready: new Set(
          catalog!.templates
            .map(record)
            .filter(
              (t) =>
                t.creatable === true &&
                t.latest === true &&
                t.arch === "x86_64",
            )
            .map((t) => String(t.id)),
        ),
      };
    } catch {
      seen = { status: "unknown", tier: seen?.tier };
    } finally {
      checkedAt = Date.now();
    }
  }

  const targets: Target[] = [
    { os: "linux", kind: "vm", capabilities: ["exec", "files", "screen"] },
    {
      os: "android",
      kind: "container",
      model: "phone",
      capabilities: [
        "exec",
        "files",
        "install",
        "screen",
        "inspect",
        "tap",
        "input",
      ],
      limits: { abis: ["x86_64"], playServices: false },
    },
  ];
  const offered = (target: Target) =>
    targets.find((t) => t.os === target.os && t.kind === target.kind);

  return {
    id: "instabox",
    accountTag: createHash("sha256").update(apiKey).digest("hex"),
    selfDeletes: true,
    targets,

    async refresh() {
      if (!checking && Date.now() - checkedAt >= 30_000)
        checking = check().finally(() => (checking = undefined));
      await checking;
    },

    availability(target) {
      // routing.ts reads "not checked yet" as usable; the type does not say so.
      if (!seen) return undefined as never;
      if (seen.status === "rejected") return "unavailable";
      if (seen.status === "unknown") return "unknown";
      const os = offered(target)?.os as OS | undefined;
      if (!os || !seen.ready!.has(templates[os])) return "unavailable";
      return seen.full ? "saturated" : "available";
    },

    async acquire({ target, key, minutes, dispatch }) {
      const match = offered(target);
      if (
        !match ||
        (target.model !== undefined && target.model !== match.model) ||
        target.capabilities.some((c) => !match.capabilities.includes(c)) ||
        !Number.isInteger(minutes) ||
        minutes < 1 ||
        minutes > 15
      )
        throw new Error("Unsupported InstaBox request");
      const os = match.os as OS;
      const hex = hexKey(key);
      if (attempted.has(hex))
        throw new Error("Reconcile the prior allocation first");
      attempted.add(hex);
      if ((await labelled(hex)).length) {
        conflicts.add(hex);
        throw new BookingConflict("InstaBox allocation already exists");
      }
      const body = JSON.stringify({
        name: "shiply-" + hex,
        templateId: templates[os],
        metadata: { [label]: hex, "shiply-os": os },
        failFast: true,
        vault: false,
        secrets: [],
        envSecrets: [],
        // Deletes itself even if Shiply never comes back.
        deleteAfterSeconds: minutes * 60 + 300,
      });
      dispatch?.();
      let reply = await create(body, key);
      if (reply.refused) throw new NotCreated(reply.refused);
      // Same key and body: the API replays and never creates twice. A refusal
      // now proves nothing about the first try.
      if (!reply.operation) reply = await create(body, key);
      if (!reply.operation)
        throw new Error("InstaBox create could not be confirmed");
      checkedAt = 0;
      await started(reply.operation, reply.id, hex, os);
      if (os === "android") await booted(reply.id);
      const detached = await exec(reply.id, {
        argv: ["bash", "-lc", guard, "bash", ""],
      });
      checkGuard(detached);
      if (detached.exitCode !== 0 || detached.timedOut)
        throw new Error("InstaBox setup failed");
      return `${os}:${reply.id}`;
    },

    async reconcile(key) {
      const hex = hexKey(key);
      if (conflicts.has(hex)) throw new Error("InstaBox allocation conflict");
      const [found, ...others] = await labelled(hex);
      if (others.length) throw new Error("Ambiguous InstaBox allocation");
      if (!found) return undefined;
      if (found.os !== "linux" && found.os !== "android")
        throw new Error("Unknown InstaBox machine type");
      return `${found.os}:${found.id}`;
    },

    async act(handle, action) {
      const { os, id } = parse(handle);
      if (action.type === "exec") return agentExec(id, os, action.cmd);
      return os === "linux" ? linux(id, action) : android(id, action);
    },

    // Only a 404 proves the machine is gone.
    async release(handle) {
      try {
        const { id } = parse(handle);
        const found = await machine(id);
        if (!found) return true;
        // Never delete a machine Shiply did not make.
        const owner = record(found.metadata)[label];
        if (typeof owner !== "string" || !/^[a-f0-9]{32}$/.test(owner))
          return false;
        // A lost reply or a 409 is settled by the reads below.
        await send("DELETE", "/v1/machines/" + id, {
          headers: {
            "Idempotency-Key": randomUUID(),
            "X-Confirm-Delete": id,
          },
        })
          .then((r) => r.body?.cancel())
          .catch(() => undefined);
        const deadline = Date.now() + 30_000;
        for (let i = 0; i < 30 && Date.now() < deadline; i++) {
          if ((await machine(id).catch(() => null)) === undefined) {
            checkedAt = 0;
            return true;
          }
          await sleep(pollMs);
        }
        return false;
      } catch {
        return false;
      }
    },

    async actualCents(handle, since = Date.now() - 7 * 86_400_000) {
      try {
        const { id } = parse(handle);
        if (seen?.tier === "free") return 0;
        // The default window starts this month and would cut a lease in two.
        const from = new Date(since).toISOString();
        const { vcpuSeconds, memGiBSeconds } = await json(
          "GET",
          `/v1/machines/${id}/usage?${new URLSearchParams({ from })}`,
        );
        if (
          typeof vcpuSeconds !== "number" ||
          typeof memGiBSeconds !== "number" ||
          !(vcpuSeconds >= 0) ||
          !(memGiBSeconds >= 0)
        )
          return undefined;
        const dollars =
          (vcpuSeconds * vcpuHour + memGiBSeconds * gibHour) / 3600;
        const cents = Math.ceil(dollars * 100 - 1e-9);
        return Number.isSafeInteger(cents) ? Math.max(0, cents) : undefined;
      } catch {
        return undefined;
      }
    },
  };
}
