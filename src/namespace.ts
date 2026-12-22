import { createHash, randomBytes, randomUUID } from "node:crypto";
import { posix } from "node:path";
import { fromBearerToken } from "@namespacelabs/sdk/auth";
import { createDevboxClient, type Devbox } from "@namespacelabs/sdk/devbox";
import { bearerAuthInterceptor } from "@namespacelabs/sdk/api";
import { createConnectTransport } from "@connectrpc/connect-node";
import {
  Fault,
  KeyRejected,
  NotCreated,
  requireThat,
  type Action,
  type Capability,
  OWN_MAC_COMMAND_MINUTES,
  OWN_MAC_MINUTES,
  type Provider,
  type Result,
} from "./provider.js";

// Everything here is billed to the person's own Namespace account. The key
// is used to open one client and to derive a label, and goes nowhere else.
// No SDK error text may leave this file, because it can echo the key.

const HOME = "/Users/runner";
const WORK = HOME + "/shiply";
const STATE = HOME + "/.shiply";
const ENDPOINT = "https://private-api.iad.namespaceapis.com";
const MAX_OUTPUT = 256 * 1024;
const MAX_FILE = 32 * 1024 * 1024;
const MAX_VIDEO = 64 * 1024 * 1024;
const MAX_TEXT = 10_000;
// What the read action and a checkpoint accept, as in operations.ts.
const MAX_SOURCE = 80 * 1024;
// Exit codes, directory names and stat lines.
const MAX_NOTE = 1024;
// One ranged read is a chain of 64 KiB round trips, so run several at once.
const CHUNK = 1024 * 1024;
const PARALLEL = 8;
export const namespaceCapabilities: readonly Capability[] = [
  "exec",
  "files",
  "screen",
  "tap",
  "input",
  "record",
];

export type Box = {
  id: string;
  label?: string;
  launch(argv: string[]): Promise<void>;
  exists(path: string): Promise<boolean>;
  // Returns at most max + 1 bytes, so the extra one shows the file is over.
  // ms is for file contents, which can take far longer than other calls.
  read(path: string, max: number, ms?: number): Promise<Buffer>;
  write(path: string, data: Buffer, ms?: number): Promise<void>;
  remove(): Promise<void>;
};
export type Account = {
  create(input: { name: string; label: string }): Promise<Box>;
  find(label: string): Promise<Box[]>;
  // Undefined only when Namespace says not_found (Connect code 5).
  get(id: string): Promise<Box | undefined>;
  close(): void;
};
export type Open = (key: string) => Account;
export type Timing = {
  // Command ceiling, first-command wait, release wait, poll start and end.
  commandMs: number;
  bootMs: number;
  releaseMs: number;
  pollMs: number;
  pollMaxMs: number;
};
const defaultTiming: Timing = {
  commandMs: 180_000,
  bootMs: 150_000,
  releaseMs: 30_000,
  pollMs: 150,
  pollMaxMs: 1000,
};

const sdkMs = 30_000;
// Never asks for more than max + 1 bytes. A whole-file read would buffer a
// link to /dev/zero until the server dies.
async function readUpTo(d: Devbox, path: string, max: number, ms: number) {
  const limit = max + 1;
  const deadline = Date.now() + ms;
  const range = (offset: number) =>
    d.fs.read(path, {
      offset,
      length: Math.min(CHUNK, limit - offset),
      format: "bytes",
      timeoutMs: Math.max(1, deadline - Date.now()),
    });
  const parts: Uint8Array[] = [];
  for (let next = 0, wave = 1; next < limit; wave = PARALLEL) {
    const offsets: number[] = [];
    for (; offsets.length < wave && next < limit; next += CHUNK)
      offsets.push(next);
    for (const [i, part] of (await Promise.all(offsets.map(range))).entries()) {
      parts.push(part);
      // A short range is the end of the file.
      if (part.length < Math.min(CHUNK, limit - offsets[i]))
        return Buffer.concat(parts);
    }
  }
  return Buffer.concat(parts);
}

export function wrap(d: Devbox): Box {
  const options = { timeoutMs: sdkMs };
  return {
    id: d.id,
    label: d.info.labels?.shiply,
    // start() returns once the agent accepted the command, never on exit.
    launch: async (argv) => void (await d.executions.start(argv, options)),
    exists: (path) => d.fs.exists(path, options),
    read: (path, max, ms = sdkMs) => readUpTo(d, path, max, ms),
    write: (path, data, ms = sdkMs) =>
      d.fs.writeFile(path, data, { timeoutMs: ms }),
    remove: () => d.delete(options),
  };
}

export function connectSdk(key: string): Account {
  const source = fromBearerToken(key);
  // Namespace picks the macOS image by selector, which the SDK cannot send.
  const pick = (next: (req: any) => Promise<any>) => async (req: any) => {
    if (req.method.name === "Create")
      req.message.instanceShape.selectors = [
        {
          $typeName: "namespace.stdlib.Label",
          name: "macos.version",
          value: "26.x",
        },
      ];
    return next(req);
  };
  const client = createDevboxClient({
    tokenSource: source,
    transport: createConnectTransport({
      httpVersion: "1.1",
      useBinaryFormat: false,
      baseUrl: ENDPOINT,
      interceptors: [bearerAuthInterceptor(source), pick as never],
    }),
  });
  return {
    async create({ name, label }) {
      return wrap(
        await client.devboxes.create(
          {
            name,
            os: "macos",
            size: "m",
            ephemeral: { stoppedRetentionMs: 0 },
            access: "private",
            versionControl: {},
            labels: { shiply: label },
          },
          { timeoutMs: 170_000 },
        ),
      );
    },
    async find(label) {
      const found: Box[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 50; page++) {
        const { items, nextCursor } = await client.devboxes.list({
          labelFilters: [{ name: "shiply", value: label }],
          cursor,
          timeoutMs: sdkMs,
        });
        found.push(...items.map(wrap));
        if (!nextCursor) break;
        cursor = nextCursor;
      }
      return found;
    },
    async get(id) {
      try {
        return wrap(await client.devboxes.get(id, { timeoutMs: sdkMs }));
      } catch (e) {
        if (codeOf(e) === 5) return undefined;
        throw e;
      }
    },
    close: () => client.close(),
  };
}

// Connect errors carry a numeric code and may be wrapped. Look through causes.
function chain(e: unknown) {
  const seen: any[] = [];
  for (let c: any = e; c && typeof c === "object" && seen.length < 6;) {
    seen.push(c);
    c = c.cause;
  }
  return seen;
}
function codeOf(e: unknown): number | undefined {
  return chain(e).find(
    (c) => c.name === "ConnectError" && typeof c.code === "number",
  )?.code;
}
function statusOf(e: unknown): number | undefined {
  return chain(e).find(
    (c) => c.name === "DevboxGatewayError" && typeof c.statusCode === "number",
  )?.statusCode;
}

// A file that did not arrive in time is not an outage.
function slow(e: unknown) {
  return chain(e).some((c) => c.name === "DevboxTimeoutError")
    ? new Fault("TRANSFER_TIMEOUT")
    : fail(e);
}

// The only errors that leave this file. They hold a code and nothing else.
function fail(e: unknown, creating = false): Fault {
  if (e instanceof Fault) return e;
  const code = codeOf(e);
  const status = statusOf(e);
  if (code === 16 || status === 401)
    return creating
      ? new NotCreated("NAMESPACE_KEY_REJECTED")
      : new KeyRejected("NAMESPACE_KEY_REJECTED");
  if (code === 7 || status === 403)
    return creating
      ? new NotCreated("NAMESPACE_KEY_TOO_LIMITED")
      : new Fault("NAMESPACE_KEY_TOO_LIMITED");
  if (creating && code === 8) return new NotCreated("NAMESPACE_LIMIT_REACHED");
  if (creating && (code === 3 || code === 9))
    return new NotCreated("NAMESPACE_REFUSED");
  // Anything else on create is uncertain: the Mac may exist. The caller
  // reconciles by label.
  return new Fault("NAMESPACE_UNAVAILABLE");
}
// Retrying cannot help these.
const final = (f: Fault) =>
  f instanceof KeyRejected || f.message === "NAMESPACE_KEY_TOO_LIMITED";

const labelFor = (key: string) =>
  createHash("sha256").update(key).digest("hex").slice(0, 32);
const handleOf = (id: string, label: string) => `mac:${id}:${label}`;
export function parseHandle(handle: string) {
  const m = /^mac:([A-Za-z0-9_-]{1,128}):([a-f0-9]{32})$/.exec(handle);
  requireThat(m, "INVALID_HANDLE");
  return { id: m[1], label: m[2] };
}

// Node 24 can lose a fast reply ("Premature close") while the command still
// runs. So each command starts at most once, keyed by its directory, and its
// result is polled from files instead of read from the reply.
const LAUNCH = `d="$HOME/.shiply/$1"; shift; mkdir -p "$HOME/.shiply"; mkdir "$d" 2>/dev/null || exit 0; ( "$@" >"$d/out" 2>"$d/err" </dev/null & echo $! >"$d/pid"; wait $!; echo $? >"$d/tmp"; mv "$d/tmp" "$d/code" ) >/dev/null 2>&1 &`;
// Children first, so nothing is left to be re-parented.
const KILL = `k(){ for c in $(pgrep -P "$1" 2>/dev/null); do k "$c"; done; kill -9 "$1" 2>/dev/null; }; [ -f "$1/pid" ] && k "$(cat "$1/pid")"; exit 0`;
const TRIM = `for f in out err; do s=$(wc -c <"$1/$f"); if [ "$s" -gt ${MAX_OUTPUT} ]; then tail -c ${MAX_OUTPUT} "$1/$f" >"$1/$f.t" && mv "$1/$f.t" "$1/$f" && echo cut >"$1/cut"; fi; done; exit 0`;
// A detached root sleep, then the Mac powers itself off. Alive after two
// seconds means sudo accepted it.
const ARM = `nohup sudo -n /bin/sh -c 'sleep "$1"; exec /sbin/shutdown -h now' sh "$1" >/dev/null 2>&1 </dev/null & p=$!; sleep 2; kill -0 "$p"`;
// A background command carries its own time limit, so it stops even if Shiply
// is gone. $1 is the limit in seconds, $2 the command. Job control gives the
// command its own process group, which still holds a child whose parent left.
export const JOB = `set -m; k(){ for c in $(pgrep -P "$1" 2>/dev/null); do k "$c"; done; kill -9 "$1" 2>/dev/null; }; /bin/zsh -lc 'cd "$HOME/shiply" && eval "$1"' zsh "$2" 2>&1 & p=$!; ( sleep "$1"; echo "[stopped: ran past its time limit]"; k "$p"; kill -9 -- "-$p" 2>/dev/null ) & w=$!; wait "$p"; rc=$?; kill -9 -- "-$w" 2>/dev/null; exit "$rc"`;
// How much of a running log one status call returns.
const TAIL = 16 * 1024;
const APPEND = `mkdir -p -- "$(dirname -- "$2")" && cat -- "$1" >> "$2"; r=$?; rm -f -- "$1"; exit $r`;

// Events are posted from inside the Mac. Clicks sent from outside close
// menu-bar panels. Coordinates are display points, which are also the pixels
// of a screenshot, because it is shrunk to the point size on the Mac.
const MOUSE = `ObjC.import('CoreGraphics');const ev=(t,x,y,b)=>$.CGEventPost(0,$.CGEventCreateMouseEvent(null,t,$.CGPointMake(x,y),0));`;
// Height then width, the order sips takes.
const SIZE = `ObjC.import('CoreGraphics');const m=$.CGDisplayCopyDisplayMode($.CGMainDisplayID());$.CGDisplayModeGetHeight(m)+' '+$.CGDisplayModeGetWidth(m)`;
const SHOT = `/usr/sbin/screencapture -x -t png "$1" && s=$(/usr/bin/osascript -l JavaScript -e "$2") && /usr/bin/sips -z $s "$1" >/dev/null`;
const TAP = `${MOUSE}function run(a){const x=Number(a[0]),y=Number(a[1]);for(const t of [5,1,2]){ev(t,x,y);delay(0.05);}}`;
const DRAG = `${MOUSE}function run(a){const [x,y,X,Y,ms]=a.map(Number);const n=Math.max(5,Math.min(100,Math.round(ms/16)));ev(5,x,y);delay(0.05);ev(1,x,y);for(let i=1;i<=n;i++){ev(6,x+(X-x)*i/n,y+(Y-y)*i/n);delay(ms/1000/n);}ev(2,X,Y);}`;
const SCROLL = `${MOUSE}function run(a){const x=Number(a[0]),y=Number(a[1]),dx=Number(a[2]),dy=Number(a[3]);ev(5,x,y);delay(0.05);const n=Math.max(1,Math.ceil(Math.max(Math.abs(dx),Math.abs(dy))/100));for(let i=0;i<n;i++){$.CGEventPost(0,$.CGEventCreateScrollWheelEvent(null,0,2,Math.round(dy/n),Math.round(dx/n)));delay(0.01);}}`;
const TYPE = `ObjC.import('CoreGraphics');function run(argv){for(const ch of Array.from(argv[0])){for(const d of [true,false]){const e=$.CGEventCreateKeyboardEvent(null,ch==="\\n"?36:0,d);if(ch!=="\\n"){const r=Ref('unsigned short');for(let i=0;i<ch.length;i++)r[i]=ch.charCodeAt(i);$.CGEventKeyboardSetUnicodeString(e,ch.length,r);}$.CGEventSetFlags(e,0);$.CGEventPost(0,e);}delay(0.012);}}`;
const KEY = `ObjC.import('CoreGraphics');function run(a){for(const d of [true,false]){const e=$.CGEventCreateKeyboardEvent(null,Number(a[0]),d);$.CGEventSetFlags(e,Number(a[1]));$.CGEventPost(0,e);delay(0.02);}}`;

// US layout virtual key codes. Built by name so each one can be checked.
const codes: Record<string, number> = {
  a: 0,
  s: 1,
  d: 2,
  f: 3,
  h: 4,
  g: 5,
  z: 6,
  x: 7,
  c: 8,
  v: 9,
  b: 11,
  q: 12,
  w: 13,
  e: 14,
  r: 15,
  y: 16,
  t: 17,
  "1": 18,
  "2": 19,
  "3": 20,
  "4": 21,
  "6": 22,
  "5": 23,
  "9": 25,
  "7": 26,
  "8": 28,
  "0": 29,
  o: 31,
  u: 32,
  i: 34,
  p: 35,
  l: 37,
  j: 38,
  k: 40,
  n: 45,
  m: 46,
  return: 36,
  enter: 36,
  tab: 48,
  space: 49,
  delete: 51,
  backspace: 51,
  escape: 53,
  left: 123,
  right: 124,
  down: 125,
  up: 126,
  home: 115,
  end: 119,
  pageup: 116,
  pagedown: 121,
  f1: 122,
  f2: 120,
  f3: 99,
  f4: 118,
  f5: 96,
  f6: 97,
  f7: 98,
  f8: 100,
  f9: 101,
  f10: 109,
  f11: 103,
  f12: 111,
};
const modifiers = { command: 0x100000, shift: 0x20000 };

function bounded(path: string) {
  requireThat(
    typeof path === "string" &&
      path.length > 0 &&
      path.length <= 1024 &&
      !path.includes("\0"),
    "INVALID_PATH",
  );
  return posix.resolve(WORK, path);
}
const simple = (name: string) => {
  requireThat(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(name), "INVALID_PATH");
  return WORK + "/" + name;
};

type Entry = {
  box: Box;
  label: string;
  closed: boolean;
  timers: NodeJS.Timeout[];
};

export function namespace(
  key: string,
  tag: string,
  open: Open = connectSdk,
  timing: Partial<Timing> = {},
): Provider & {
  check(): Promise<void>;
  owns(allocation: string): Promise<boolean>;
  close(): void;
} {
  const time = { ...defaultTiming, ...timing };
  const account = open(key);
  const live = new Map<string, Entry>();
  const sleep = (ms: number) =>
    new Promise<void>((done) => setTimeout(done, ms));

  async function guard<T>(run: () => Promise<T>, creating = false) {
    try {
      return await run();
    } catch (e) {
      throw fail(e, creating);
    }
  }

  // Start a command exactly once. Returns its directory on the Mac.
  async function launch(
    box: Box,
    argv: string[],
    deadline: number,
    id: string = randomUUID(),
  ) {
    const dir = `${STATE}/${id}`;
    for (let attempt = 1; ; attempt++) {
      try {
        await box.launch(["/bin/sh", "-c", LAUNCH, "sh", id, ...argv]);
        return dir;
      } catch (e) {
        const f = fail(e);
        if (final(f)) throw f;
        // The directory is made before anything runs, so it proves a start.
        if (await box.exists(dir).catch(() => false)) return dir;
        if (attempt >= 6 || Date.now() >= deadline) throw f;
        await sleep(time.pollMs);
      }
    }
  }

  async function wait(
    entry: Entry,
    dir: string,
    deadline: number,
    timeout: string,
  ) {
    let delay = time.pollMs;
    let errors = 0;
    for (;;) {
      requireThat(!entry.closed, "MAC_GONE");
      try {
        if (await entry.box.exists(dir + "/code")) {
          const code = await entry.box.read(dir + "/code", MAX_NOTE);
          const text = code.toString().trim();
          // A half-written file cannot happen: the launcher renames it in.
          requireThat(/^\d{1,3}$/.test(text), "NAMESPACE_UNAVAILABLE");
          return Number(text);
        }
        errors = 0;
      } catch (e) {
        const f = fail(e);
        if (final(f) || ++errors > 5) throw f;
      }
      if (Date.now() >= deadline) throw new Fault(timeout);
      await sleep(delay);
      delay = Math.min(time.pollMaxMs, Math.round(delay * 1.5));
    }
  }

  async function get(
    entry: Entry,
    path: string,
    max: number,
    ms = time.commandMs,
  ) {
    let data: Buffer;
    try {
      data = await entry.box.read(path, max, ms);
    } catch (e) {
      throw slow(e);
    }
    requireThat(data.length <= max, "FILE_TOO_LARGE");
    return data;
  }
  async function note(entry: Entry, path: string) {
    return (await get(entry, path, MAX_NOTE, sdkMs)).toString("utf8");
  }

  // Runs argv on the Mac and returns its exit code and output directory.
  async function run(entry: Entry, argv: string[], ms = 60_000) {
    const deadline = Date.now() + ms;
    const dir = await launch(entry.box, argv, deadline);
    try {
      const code = await wait(entry, dir, deadline, "COMMAND_TIMEOUT");
      return { code, dir };
    } catch (e) {
      // Past its time, or out of sight, the process must not keep running.
      if (!entry.closed && !(e instanceof KeyRejected)) {
        const stop = Date.now() + 15_000;
        await launch(entry.box, ["/bin/sh", "-c", KILL, "sh", dir], stop)
          .then(() => undefined)
          .catch(() => undefined);
      }
      throw e;
    }
  }
  async function ok(entry: Entry, argv: string[], ms?: number) {
    const { code, dir } = await run(entry, argv, ms);
    requireThat(code === 0, "ACTION_FAILED");
    return dir;
  }

  async function exec(entry: Entry, cmd: string) {
    requireThat(
      typeof cmd === "string" && !cmd.includes("\0"),
      "INVALID_COMMAND",
    );
    const { code, dir } = await run(
      entry,
      ["/bin/zsh", "-lc", 'cd "$HOME/shiply" && eval "$1"', "zsh", cmd],
      time.commandMs,
    );
    await ok(entry, ["/bin/sh", "-c", TRIM, "sh", dir]);
    const [out, err, cut] = await Promise.all([
      guard(() => entry.box.read(dir + "/out", MAX_OUTPUT)),
      guard(() => entry.box.read(dir + "/err", MAX_OUTPUT)),
      guard(() => entry.box.exists(dir + "/cut")),
    ]);
    // Something left running can refill a file after it was trimmed. The
    // command still finished, so return what fits.
    const over = out.length > MAX_OUTPUT || err.length > MAX_OUTPUT;
    const fits = (b: Buffer) => b.subarray(0, MAX_OUTPUT).toString("utf8");
    return {
      text: fits(out) + fits(err) + (cut || over ? "\n[output cut]" : ""),
      exitCode: code,
    };
  }

  async function execStart(
    entry: Entry,
    cmd: string,
    job: string,
    minutes = 3,
  ) {
    requireThat(
      typeof cmd === "string" && !cmd.includes("\0"),
      "INVALID_COMMAND",
    );
    requireThat(
      Number.isInteger(minutes) &&
        minutes >= 1 &&
        minutes <= OWN_MAC_COMMAND_MINUTES,
      "INVALID_DURATION",
    );
    const dir = await launch(
      entry.box,
      ["/bin/sh", "-c", JOB, "sh", String(minutes * 60), cmd],
      Date.now() + 60_000,
      job,
    );
    // Accepted is not yet started. A poll before this would find no log.
    const ready = Date.now() + 15_000;
    while (!(await guard(() => entry.box.exists(dir + "/pid")))) {
      requireThat(Date.now() < ready, "NAMESPACE_UNAVAILABLE");
      await sleep(time.pollMs);
    }
    return { job, text: `Started. Poll exec-status. Full log: ${dir}/out` };
  }

  // No exit code means the command is still running.
  async function execStatus(entry: Entry, job: string) {
    requireThat(/^[a-f0-9-]{36}$/.test(job), "UNKNOWN_JOB");
    const dir = `${STATE}/${job}`;
    requireThat(await guard(() => entry.box.exists(dir)), "UNKNOWN_JOB");
    // Checked before the log is read, so a finished command has all of it.
    const done = await guard(() => entry.box.exists(dir + "/code"));
    const exitCode = done
      ? Number(await note(entry, dir + "/code"))
      : undefined;
    await ok(entry, [
      "/bin/sh",
      "-c",
      `tail -c ${TAIL} "$1/out" >"$1/tail"`,
      "sh",
      dir,
    ]);
    const text = (await get(entry, dir + "/tail", TAIL, sdkMs)).toString(
      "utf8",
    );
    return { job, text, ...(done ? { exitCode } : {}) };
  }

  async function put(entry: Entry, path: string, data: Buffer) {
    requireThat(data.length <= MAX_FILE, "FILE_TOO_LARGE");
    // A lost reply is harmless: writing the same bytes again is idempotent.
    for (let attempt = 1; ; attempt++) {
      try {
        return await entry.box.write(path, data, time.commandMs);
      } catch (e) {
        const f = slow(e);
        if (final(f) || f.message === "TRANSFER_TIMEOUT" || attempt >= 3)
          throw f;
      }
    }
  }

  async function download(entry: Entry, path: string, max = MAX_FILE) {
    const { code, dir } = await run(entry, [
      "/usr/bin/stat",
      "-f",
      "%z %HT",
      path,
    ]);
    const stat = /^(\d+) Regular File$/.exec(
      (await note(entry, dir + "/out")).trim(),
    );
    requireThat(code === 0 && stat, "FILE_NOT_FOUND");
    requireThat(Number(stat[1]) <= max, "FILE_TOO_LARGE");
    return { data: await get(entry, path, max) };
  }

  async function upload(
    entry: Entry,
    path: string,
    data: Buffer,
    append: boolean,
  ) {
    requireThat(data.length <= MAX_FILE, "FILE_TOO_LARGE");
    if (append) {
      const temp = `${STATE}/up-${randomUUID()}`;
      await guard(() => run(entry, ["/bin/mkdir", "-p", STATE]));
      await guard(() => put(entry, temp, data));
      await ok(entry, ["/bin/sh", "-c", APPEND, "sh", temp, path]);
      return { text: `${data.length} bytes appended` };
    }
    const folder = posix.dirname(path);
    if (!(await guard(() => entry.box.exists(folder))))
      await ok(entry, ["/bin/mkdir", "-p", folder]);
    await guard(() => put(entry, path, data));
    return { text: `${data.length} bytes written` };
  }

  async function screen(entry: Entry) {
    const file = `${STATE}/shot-${randomUUID()}.png`;
    try {
      await ok(entry, ["/bin/sh", "-c", SHOT, "sh", file, SIZE]);
      const data = await get(entry, file, MAX_FILE);
      requireThat(
        data
          .subarray(0, 8)
          .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
        "ACTION_FAILED",
      );
      return { data };
    } finally {
      await run(entry, ["/bin/rm", "-f", file]).catch(() => undefined);
    }
  }

  const osa = (entry: Entry, script: string, ...args: (string | number)[]) => {
    requireThat(
      args.every((a) => typeof a === "string" || Number.isFinite(a)),
      "INVALID_ACTION",
    );
    // "--" keeps a text argument that starts with "-" from being an option.
    return ok(
      entry,
      [
        "/usr/bin/osascript",
        "-l",
        "JavaScript",
        "-e",
        script,
        "--",
        ...args.map(String),
      ],
      time.commandMs,
    ).then((): Result => ({}));
  };

  function pressKey(entry: Entry, name: string, modifier?: string) {
    const code = codes[String(name).toLowerCase()];
    requireThat(code !== undefined, "UNSUPPORTED_KEY");
    const flags = modifier ? modifiers[modifier as "command"] : 0;
    requireThat(flags !== undefined, "UNSUPPORTED_KEY");
    return osa(entry, KEY, code, flags);
  }

  const recording = `${STATE}/rec.id`;
  async function record(
    entry: Entry,
    state: "start" | "stop",
  ): Promise<Result> {
    if (state === "start") {
      if (await guard(() => entry.box.exists(recording))) {
        const dir = (await note(entry, recording)).trim();
        requireThat(
          await guard(() => entry.box.exists(dir + "/code")),
          "RECORDING_ACTIVE",
        );
      }
      await ok(entry, [
        "/bin/rm",
        "-f",
        STATE + "/rec.mov",
        STATE + "/rec.mp4",
      ]);
      const dir = await launch(
        entry.box,
        ["/usr/sbin/screencapture", "-v", "-x", STATE + "/rec.mov"],
        Date.now() + 60_000,
      );
      await put(entry, recording, Buffer.from(dir));
      await sleep(2000);
      // Already finished means it never started recording.
      requireThat(
        !(await guard(() => entry.box.exists(dir + "/code"))),
        "ACTION_FAILED",
      );
      return {};
    }
    requireThat(await guard(() => entry.box.exists(recording)), "NO_RECORDING");
    const dir = (await note(entry, recording)).trim();
    requireThat(
      dir.startsWith(STATE + "/") &&
        /^[a-f0-9-]{36}$/.test(dir.slice(STATE.length + 1)),
      "NO_RECORDING",
    );
    // SIGINT lets screencapture close the file, and its exit proves it did.
    await ok(entry, [
      "/bin/sh",
      "-c",
      'kill -INT "$(cat "$1/pid")"; exit 0',
      "sh",
      dir,
    ]);
    await wait(entry, dir, Date.now() + 30_000, "ACTION_FAILED");
    await ok(
      entry,
      [
        "/bin/zsh",
        "-lc",
        'ffmpeg -y -i "$1" -c:v libx264 -pix_fmt yuv420p -vf scale=1280:-2 -movflags +faststart "$2"',
        "zsh",
        STATE + "/rec.mov",
        STATE + "/rec.mp4",
      ],
      time.commandMs,
    );
    const video = await download(entry, STATE + "/rec.mp4", MAX_VIDEO);
    await run(entry, ["/bin/rm", "-f", recording]).catch(() => undefined);
    return video;
  }

  async function open_(id: string, label: string) {
    const cached = live.get(id);
    if (cached) {
      requireThat(cached.label === label && !cached.closed, "MAC_GONE");
      return cached;
    }
    const box = await guard(() => account.get(id));
    requireThat(box, "MAC_GONE");
    requireThat(box.label === label, "MAC_MISMATCH");
    const entry: Entry = { box, label, closed: false, timers: [] };
    live.set(id, entry);
    return entry;
  }

  async function files(entry: Entry, action: Action): Promise<Result> {
    switch (action.type) {
      case "write":
        await put(entry, simple(action.path), action.data);
        return {};
      case "read":
        // Refuses links, pipes and devices, like a download.
        return download(entry, simple(action.path), MAX_SOURCE);
      case "upload":
        return upload(
          entry,
          bounded(action.path),
          action.data,
          !!action.append,
        );
      case "download":
        return download(entry, bounded(action.path));
      default:
        throw new Fault("UNSUPPORTED_ACTION");
    }
  }

  async function act(handle: string, action: Action): Promise<Result> {
    const { id, label } = parseHandle(handle);
    const entry = await open_(id, label);
    switch (action.type) {
      case "exec":
        return exec(entry, action.cmd);
      case "exec-start":
        return execStart(entry, action.cmd, action.job, action.minutes);
      case "exec-status":
        return execStatus(entry, action.job);
      case "write":
      case "read":
      case "upload":
      case "download":
        return files(entry, action);
      case "screen":
        return screen(entry);
      case "tap":
        return osa(entry, TAP, action.x, action.y);
      case "drag":
        return osa(
          entry,
          DRAG,
          action.x,
          action.y,
          action.endX,
          action.endY,
          action.duration,
        );
      case "scroll": {
        const dy = { up: 1, down: -1, left: 0, right: 0 }[action.direction];
        const dx = { up: 0, down: 0, left: 1, right: -1 }[action.direction];
        return osa(
          entry,
          SCROLL,
          action.x,
          action.y,
          dx * action.amount,
          dy * action.amount,
        );
      }
      case "type":
        requireThat(
          action.text.length <= MAX_TEXT &&
            action.text.isWellFormed() &&
            !action.text.includes("\0"),
          "INVALID_TEXT",
        );
        return osa(entry, TYPE, action.text);
      case "press-key":
        return pressKey(entry, action.key, action.modifier);
      case "launch": {
        requireThat(
          /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,200}$/.test(action.appId),
          "INVALID_APP",
        );
        const first = await run(entry, ["/usr/bin/open", "-b", action.appId]);
        if (first.code !== 0)
          await ok(entry, ["/usr/bin/open", "-a", action.appId]);
        return {};
      }
      case "open-url":
        requireThat(
          /^[a-z][a-z0-9+.-]*:[^\0]{1,4000}$/i.test(action.url),
          "INVALID_URL",
        );
        await ok(entry, ["/usr/bin/open", action.url]);
        return {};
      case "record":
        return record(entry, action.state);
      default:
        throw new Fault("UNSUPPORTED_ACTION");
    }
  }

  // Deletes a Mac that is still there. Used by the timers and by cleanup.
  async function destroy(id: string, label: string) {
    const box = await account.get(id);
    if (box && box.label === label) await box.remove();
  }

  return {
    id: "namespace",
    personal: true,
    maxMinutes: OWN_MAC_MINUTES,
    accountTag: tag,
    targets: [
      { os: "macos", kind: "vm", capabilities: [...namespaceCapabilities] },
    ],

    async acquire({ target, key: allocation, minutes, dispatch }) {
      requireThat(
        target.os === "macos" &&
          target.kind === "vm" &&
          target.capabilities.every((c) => namespaceCapabilities.includes(c)),
        "UNSUPPORTED_TARGET",
      );
      requireThat(
        Number.isInteger(minutes) && minutes >= 1 && minutes <= OWN_MAC_MINUTES,
        "INVALID_MINUTES",
      );
      requireThat(dispatch, "DISPATCH_REQUIRED");
      const digest = createHash("sha256").update(allocation).digest("hex");
      const label = digest.slice(0, 32);
      dispatch();
      const started = Date.now();
      const box = await guard(
        () => account.create({ name: "shiply-" + digest.slice(0, 12), label }),
        true,
      );
      const entry: Entry = { box, label, closed: false, timers: [] };
      const lifetime = minutes * 60_000;
      try {
        requireThat(/^[A-Za-z0-9_-]{1,128}$/.test(box.id), "INVALID_HANDLE");
        live.set(box.id, entry);
        // The sweeper skips a task that is mid-command, so the process also
        // deletes the Mac at the end of the booking.
        const end = setTimeout(
          () => {
            entry.closed = true;
            destroy(box.id, label).catch(() => undefined);
          },
          Math.max(0, started + lifetime - Date.now()),
        );
        end.unref();
        entry.timers.push(end);

        // The first command doubles as the readiness check and makes the folder.
        const ready = Date.now() + time.bootMs;
        for (;;) {
          try {
            await ok(entry, ["/bin/mkdir", "-p", WORK], 30_000);
            break;
          } catch (e) {
            const f = fail(e);
            if (final(f) || Date.now() >= ready)
              throw final(f) ? f : new Fault("MAC_NOT_READY");
            await sleep(2000);
          }
        }
        // If this fails the Mac has no timer of its own, so the caller must
        // clean up, and we try first.
        const seconds = Math.max(
          30,
          Math.ceil((started + lifetime + 60_000 - Date.now()) / 1000),
        );
        const code = (
          await run(
            entry,
            ["/bin/sh", "-c", ARM, "sh", String(seconds)],
            30_000,
          )
        ).code;
        requireThat(code === 0, "MAC_NOT_ARMED");
      } catch (e) {
        try {
          await box.remove();
          entry.closed = true;
          entry.timers.forEach(clearTimeout);
          live.delete(box.id);
        } catch {
          // The deletion timer stays, and the caller reconciles by label.
        }
        throw fail(e);
      }
      return handleOf(box.id, label);
    },

    act,

    async release(handle) {
      const { id, label } = parseHandle(handle);
      const box = await guard(() => account.get(id));
      const entry = live.get(id);
      if (!box) {
        entry?.timers.forEach(clearTimeout);
        live.delete(id);
        return true;
      }
      requireThat(box.label === label, "MAC_MISMATCH");
      if (entry) entry.closed = true;
      try {
        await box.remove();
      } catch (e) {
        const f = fail(e);
        if (f instanceof KeyRejected) throw f;
        // The reply may be lost while the delete went through. Verify below.
      }
      // Only not_found proves it is gone.
      const deadline = Date.now() + time.releaseMs;
      for (let delay = time.pollMs; ;) {
        try {
          if (!(await account.get(id))) break;
        } catch (e) {
          const f = fail(e);
          if (f instanceof KeyRejected) throw f;
        }
        if (Date.now() >= deadline) return false;
        await sleep(delay);
        delay = Math.min(time.pollMaxMs, Math.round(delay * 1.5));
      }
      entry?.timers.forEach(clearTimeout);
      live.delete(id);
      return true;
    },

    async reconcile(allocation) {
      const label = labelFor(allocation);
      const found = (await guard(() => account.find(label))).filter(
        (b) => b.label === label,
      );
      requireThat(found.length <= 1, "AMBIGUOUS_ALLOCATION");
      return found[0] && handleOf(found[0].id, label);
    },

    async check() {
      await guard(() => account.find(randomBytes(16).toString("hex")));
      // A key that can list but not read anything is too limited to use.
      const missing = await guard(() =>
        account.get("shiply-check-" + randomBytes(8).toString("hex")),
      );
      requireThat(!missing, "NAMESPACE_UNAVAILABLE");
    },

    async owns(allocation) {
      const label = labelFor(allocation);
      const found = await guard(() => account.find(label));
      return found.some((b) => b.label === label);
    },

    close() {
      for (const entry of live.values()) {
        entry.closed = true;
        entry.timers.forEach(clearTimeout);
      }
      live.clear();
      account.close();
    },
  };
}
