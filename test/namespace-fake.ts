import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Account, Box } from "../src/namespace.js";

// A stand-in for the Namespace SDK. No network, no real Mac.
export const KEY = "nsc_fake_KEY_0123456789abcdefghij";
export const STATE = "/Users/runner/.shiply";

// What a command run on the fake Mac does. "hang" never finishes.
export type Outcome = { code: number; out?: string | Buffer; err?: string };
export type Program = (
  argv: string[],
  box: FakeBox,
  dir: string,
) => Outcome | "hang" | undefined;

// A Connect error as the SDK throws it, carrying the key in every text field.
export function connectError(code: number, text = KEY) {
  const e = new Error(`[unauthenticated] ${text}`);
  e.name = "ConnectError";
  Object.assign(e, { code, rawMessage: text });
  e.stack = `ConnectError: ${text}\n    at ${text}`;
  return e;
}
export function gatewayError(statusCode: number) {
  const e = new Error(`gateway ${KEY}`);
  e.name = "DevboxGatewayError";
  return Object.assign(e, { statusCode });
}
export const wrapped = (inner: unknown) =>
  Object.assign(new Error("outer " + KEY), { cause: inner });

export class FakeBox implements Box {
  files = new Map<string, Buffer>();
  dirs = new Set<string>();
  // Every argv handed to the agent, and the command inside each launch.
  launched: string[][] = [];
  runs: string[][] = [];
  osa: string[][] = [];
  opens: string[][] = [];
  kills: string[] = [];
  armed?: number;
  armCode = 0;
  exitOf: Record<string, number> = {};
  execute: (cmd: string) => Outcome = () => ({ code: 0, out: "ok\n" });
  program?: Program;
  launchFail?: (n: number) => unknown;
  launchLose?: (n: number) => boolean;
  readFail?: (path: string) => unknown;
  removeError?: () => unknown;
  removed = 0;
  // A PNG signature and header for a 1280x800 picture.
  png = Buffer.from("89504e470d0a1a0a0000000d494844520000050000000320", "hex");
  private n = 0;
  constructor(
    readonly id: string,
    readonly label: string | undefined,
    private onRemove: (box: FakeBox) => void,
  ) {}

  finish(dir: string, code: number) {
    this.files.set(dir + "/code", Buffer.from(code + "\n"));
  }
  private defaults(argv: string[], dir: string): Outcome | "hang" {
    const [bin, flag, script] = argv;
    if (bin === "/bin/mkdir") return { code: 0 };
    if (bin === "/bin/sh" && flag === "-c") {
      if (script.includes("screencapture")) {
        this.files.set(argv[4], this.png);
        return { code: 0 };
      }
      if (script.includes("shutdown")) {
        this.armed = Number(argv[4]);
        return { code: this.armCode };
      }
      if (script.includes("kill -9")) {
        this.kills.push(argv[4]);
        return { code: 0 };
      }
      if (script.includes("kill -INT")) {
        this.finish(argv[4], 0);
        return { code: 0 };
      }
      if (script.includes("wc -c")) {
        for (const f of ["out", "err"]) {
          const path = argv[4] + "/" + f;
          const data = this.files.get(path);
          if (data && data.length > 256 * 1024) {
            this.files.set(path, data.subarray(-256 * 1024));
            this.files.set(argv[4] + "/cut", Buffer.from("cut\n"));
          }
        }
        return { code: 0 };
      }
      if (script.includes(">>")) {
        const to = argv[5];
        this.files.set(
          to,
          Buffer.concat([
            this.files.get(to) ?? Buffer.alloc(0),
            this.files.get(argv[4])!,
          ]),
        );
        this.files.delete(argv[4]);
        return { code: 0 };
      }
    }
    if (bin === "/usr/bin/stat") {
      const data = this.files.get(argv[3]);
      return data
        ? {
            code: 0,
            out: `${this.sizes[argv[3]] ?? data.length} Regular File\n`,
          }
        : { code: 1 };
    }
    if (bin === "/usr/sbin/screencapture") {
      return "hang";
    }
    if (bin === "/bin/rm") {
      for (const f of argv.slice(2)) this.files.delete(f);
      return { code: 0 };
    }
    if (bin === "/usr/bin/osascript") {
      this.osa.push(argv);
      return { code: this.exitOf.osascript ?? 0 };
    }
    if (bin === "/usr/bin/open") {
      this.opens.push(argv);
      return { code: this.exitOf[argv[1]] ?? 0 };
    }
    if (bin === "/bin/zsh") {
      if (script.startsWith("ffmpeg")) {
        this.files.set(
          argv[5],
          Buffer.concat([Buffer.from("\0\0\0\x18ftypmp42"), Buffer.alloc(8)]),
        );
        return { code: 0 };
      }
      return this.execute(argv[4]);
    }
    void dir;
    return { code: 0 };
  }
  sizes: Record<string, number> = {};

  async launch(argv: string[]) {
    const call = ++this.n;
    this.launched.push(argv);
    const failure = this.launchFail?.(call);
    if (failure) throw failure;
    const id = argv[4];
    const dir = `${STATE}/${id}`;
    if (!this.dirs.has(dir)) {
      this.dirs.add(dir);
      const run = argv.slice(5);
      this.runs.push(run);
      const outcome = this.program?.(run, this, dir) ?? this.defaults(run, dir);
      if (outcome !== "hang") {
        this.files.set(dir + "/out", Buffer.from(outcome.out ?? ""));
        this.files.set(dir + "/err", Buffer.from(outcome.err ?? ""));
        this.files.set(dir + "/pid", Buffer.from("1\n"));
        this.finish(dir, outcome.code);
      }
    }
    // The command ran, but the reply never made it back.
    if (this.launchLose?.(call)) throw wrapped(new Error("Premature close"));
  }
  async exists(path: string) {
    return this.files.has(path) || this.dirs.has(path);
  }
  // Files that never end, like a link to /dev/zero.
  endless = new Set<string>();
  async read(path: string, max: number) {
    const failure = this.readFail?.(path);
    if (failure) throw failure;
    if (this.endless.has(path)) return Buffer.alloc(max + 1);
    const data = this.files.get(path);
    if (!data) throw new Error("no such file " + KEY);
    return data.subarray(0, max + 1);
  }
  async write(path: string, data: Buffer) {
    this.files.set(path, Buffer.from(data));
  }
  async remove() {
    if (this.removeError) throw this.removeError();
    this.removed++;
    this.onRemove(this);
  }
}

// Runs the real launcher with the real /bin/sh, with the Mac's home mapped to
// a temp folder. Proves the shell text and not just our reading of it.
export class RealBox implements Box {
  launches = 0;
  // Performs the launch, then loses the reply.
  lose?: (n: number) => boolean;
  constructor(
    readonly id: string,
    readonly label: string | undefined,
    readonly home: string,
  ) {}
  private path = (p: string) => p.replaceAll("/Users/runner", this.home);
  async launch(argv: string[]) {
    this.launches++;
    // Never arm a real shutdown on the machine running the tests.
    if (argv[2]?.includes("shutdown")) return;
    const r = spawnSync(argv[0], argv.slice(1).map(this.path), {
      env: { HOME: this.home, PATH: process.env.PATH },
      timeout: 20_000,
    });
    if (r.status !== 0) throw new Error("launcher failed");
    if (this.lose?.(this.launches)) throw new Error("Premature close " + KEY);
  }
  async exists(path: string) {
    return existsSync(this.path(path));
  }
  async read(path: string, max: number) {
    return readFileSync(this.path(path)).subarray(0, max + 1);
  }
  async write(path: string, data: Buffer) {
    mkdirSync(dirname(this.path(path)), { recursive: true });
    writeFileSync(this.path(path), data);
  }
  async remove() {}
  count(file: string) {
    return existsSync(join(this.home, file))
      ? readFileSync(join(this.home, file), "utf8").split("\n").length - 1
      : 0;
  }
  append(file: string, text: string) {
    appendFileSync(join(this.home, file), text);
  }
}

export class FakeAccount implements Account {
  boxes = new Map<string, Box>();
  creates: { name: string; label: string }[] = [];
  getCalls = 0;
  closed = 0;
  createError?: () => unknown;
  // The create failed at the client, but Namespace made the Mac anyway.
  createCommits = false;
  getError?: () => unknown;
  findError?: () => unknown;
  // Gets that still return the Mac after remove(). Infinity means never gone.
  removeLag = 0;
  private lag = new Map<string, number>();
  private n = 0;
  make: (id: string, label: string) => Box = (id, label) =>
    new FakeBox(id, label, (box) => this.lag.set(box.id, this.removeLag));

  private add(label: string) {
    const id = "box" + ++this.n;
    const box = this.make(id, label);
    this.boxes.set(id, box);
    return box;
  }
  async create(input: { name: string; label: string }) {
    this.creates.push(input);
    if (this.createError) {
      if (this.createCommits) this.add(input.label);
      throw this.createError();
    }
    return this.add(input.label);
  }
  async find(label: string) {
    if (this.findError) throw this.findError();
    return [...this.boxes.values()].filter((b) => b.label === label);
  }
  async get(id: string) {
    this.getCalls++;
    if (this.getError) throw this.getError();
    const box = this.boxes.get(id);
    const left = this.lag.get(id);
    if (box && left !== undefined) {
      if (left > 0) {
        this.lag.set(id, left - 1);
        return box;
      }
      this.boxes.delete(id);
      return undefined;
    }
    return box;
  }
  close() {
    this.closed++;
  }
  get only() {
    return [...this.boxes.values()][0] as FakeBox;
  }
}

export const open = (account: FakeAccount) => (key: string) => {
  if (key.length < 8) throw new Error("bad key");
  return account;
};
