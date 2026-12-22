// The free Linux browser: one leased browser per container, as a Provider.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { connect as dial } from "node:net";
import { Duplex } from "node:stream";
import {
  browser,
  Fault,
  NotCreated,
  type Action,
  type Provider,
  type Result,
  type Target,
} from "./provider.js";
import {
  fromWorker,
  input,
  marginMs,
  maxLeaseMs,
  maxRecordBytes,
  open,
  type Input,
  type ToWorker,
} from "./qa/session-protocol.js";
import { dialer, type DialerOptions } from "./qa/tunnel.js";
import { record, records } from "./qa/watch.js";

export type Connector = () => Duplex;

export const socketWorker =
  (path: string): Connector =>
  () =>
    dial(path);

// The same fixed command as deploy/shiply-session@.service.
export function sessionDockerArgs(name: string) {
  return [
    "run",
    "--name",
    name,
    "--rm",
    "--pull=never",
    "-i",
    "--init",
    "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--user=10001:10001",
    "--pids-limit=384",
    "--memory=1200m",
    "--memory-swap=1200m",
    "--cpus=1.5",
    "--tmpfs=/tmp:rw,nosuid,nodev,size=512m",
    "--shm-size=256m",
    "--log-driver=none",
    "--entrypoint=timeout",
    "shiply-qa:beta",
    "-k",
    "5",
    "1100",
    "node",
    "--import",
    "tsx",
    "scripts/session-worker.ts",
  ];
}

// Trusted local use only, without the systemd socket.
export function dockerSessionWorker(): Duplex {
  const name = "shiply-session-" + randomUUID();
  const child = spawn("docker", sessionDockerArgs(name), {
    stdio: ["pipe", "pipe", "ignore"],
  });
  child.on("error", (error) => stream.destroy(error));
  const stream = Duplex.from({ readable: child.stdout, writable: child.stdin });
  child.stdin.on("error", () => stream.destroy());
  stream.once("close", () => {
    // Stdin is closed, so the worker ends itself. This is the backstop.
    setTimeout(() => child.kill(), 10_000).unref();
  });
  return stream;
}

type Video = { data: Buffer; mime: "video/webm" | "video/mp4" };
type Ack = { text?: string; error?: string };
type Session = {
  id: string;
  key: string;
  stream: Duplex;
  size?: { width: number; height: number };
  frame?: Buffer;
  pending: Map<number, (ack?: Ack) => void>;
  last: number;
  chunks: Buffer[];
  bytes: number;
  video?: Video;
  started: PromiseWithResolvers<boolean>;
  ended: PromiseWithResolvers<void>;
  over: boolean;
  releasing?: Promise<boolean>;
};

export type LinuxOptions = {
  connect: Connector;
  // False when the socket is not there, so routing skips this provider.
  probe?: () => boolean;
  maxSessions?: number;
  tunnel?: DialerOptions;
  startMs?: number;
  actMs?: number;
  stopMs?: number;
  cooldownMs?: number;
  keepMs?: number;
};

export function linuxBrowser(options: LinuxOptions) {
  const sessions = new Map<string, Session>();
  const videos = new Map<string, Video>();
  const permitted = new Set<string>();
  const max = options.maxSessions ?? 2;
  let failedUntil = 0;

  const targets: Target[] = browser.options.map((name) => ({
    os: "linux",
    kind: "container",
    browser: name,
    capabilities: ["screen", "tap", "input", "inspect"],
  }));
  const running = (except?: string) =>
    [...sessions.values()].filter((s) => !s.over && s.key !== except).length;

  function write(s: Session, message: ToWorker) {
    if (!s.over && s.stream.writable) s.stream.write(record(message));
  }

  async function read(s: Session) {
    const tunnel = dialer((m) => write(s, m), options.tunnel);
    try {
      for await (const item of records(s.stream, maxRecordBytes)) {
        const message = fromWorker.parse(item);
        if (message.type === "tcp") tunnel.receive(message);
        else if (message.type === "ready") s.size = message;
        else if (message.type === "frame") {
          s.frame = Buffer.from(message.jpeg, "base64");
          if (s.size) s.started.resolve(true);
        } else if (message.type === "ack") {
          s.pending.get(message.id)?.(message);
          s.pending.delete(message.id);
        } else if (message.type === "video") {
          const chunk = Buffer.from(message.data, "base64");
          s.bytes += chunk.length;
          if (s.bytes > 32 * 1024 * 1024) throw Error("Video too large");
          s.chunks.push(chunk);
        } else {
          if (message.mime && s.bytes)
            s.video = { data: Buffer.concat(s.chunks), mime: message.mime };
          break;
        }
      }
    } catch {
      // A broken or lying worker ends the session. Nothing is logged.
    } finally {
      s.over = true;
      s.chunks = [];
      tunnel.close();
      s.stream.destroy();
      for (const reply of s.pending.values()) reply();
      s.pending.clear();
      s.started.resolve(false);
      s.ended.resolve();
    }
  }

  async function within<T>(work: Promise<T>, ms: number) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<undefined>((done) => {
          timer = setTimeout(() => done(undefined), ms);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  function live(id: string) {
    const s = sessions.get(id);
    if (!s || s.over || !s.size) throw new Fault("PROVIDER_FAILED");
    return s as Session & { size: NonNullable<Session["size"]> };
  }

  async function command(s: Session, action: Input) {
    if (s.pending.size >= 16) throw new Fault("BUSY");
    const id = ++s.last;
    const reply = Promise.withResolvers<Ack | undefined>();
    s.pending.set(id, reply.resolve);
    write(s, { type: "command", id, action });
    const ack = await within(reply.promise, options.actMs ?? 30_000);
    s.pending.delete(id);
    if (!ack) throw new Fault("PROVIDER_FAILED");
    if (ack.error) throw new Fault("ACTION_FAILED");
    return ack.text;
  }

  async function stop(s: Session) {
    write(s, { type: "stop" });
    const ended = await within(
      s.ended.promise.then(() => true),
      options.stopMs ?? 150_000,
    );
    if (!ended) {
      // Closing the pipe is the worker's dead-man signal.
      s.stream.destroy();
      await s.ended.promise;
    }
    if (s.video) {
      videos.set(s.id, s.video);
      // Read once, and never keep many in memory.
      for (const old of [...videos.keys()].slice(0, -4)) videos.delete(old);
      setTimeout(
        () => videos.delete(s.id),
        options.keepMs ?? 10 * 60_000,
      ).unref();
    }
    sessions.delete(s.id);
    return true;
  }

  const provider = {
    id: "shiply-linux",
    free: true,
    targets,
    rate: () => ({ source: "self-hosted", fixedCents: 0 }),
    allows: (owner: string) => permitted.has(owner),
    permit(owner: string, allowed = true) {
      if (allowed) permitted.add(owner);
      else permitted.delete(owner);
    },
    availability(_target: Target, own?: string) {
      if (options.probe?.() === false || Date.now() < failedUntil)
        return "unavailable" as const;
      return running(own) >= max
        ? ("saturated" as const)
        : ("available" as const);
    },
    async acquire(request: Parameters<Provider["acquire"]>[0]) {
      const target = open.safeParse(request.open ?? { app: "huerta" });
      if (!target.success) throw new NotCreated("INVALID_INPUT");
      request.dispatch?.();
      if (running() >= max) throw new NotCreated("PROVIDER_SATURATED");
      let stream: Duplex;
      try {
        stream = options.connect();
      } catch {
        failedUntil = Date.now() + (options.cooldownMs ?? 30_000);
        throw new NotCreated("PROVIDER_FAILED");
      }
      stream.on("error", () => {});
      const s: Session = {
        id: "linux-" + randomUUID(),
        key: request.key,
        stream,
        pending: new Map(),
        last: 0,
        chunks: [],
        bytes: 0,
        started: Promise.withResolvers(),
        ended: Promise.withResolvers(),
        over: false,
      };
      sessions.set(s.id, s);
      void read(s);
      write(s, {
        type: "start",
        browser: request.target.browser ?? "chromium",
        open: target.data,
        deadlineMs: Math.min(maxLeaseMs, request.minutes * 60_000) + marginMs,
      });
      if (!(await within(s.started.promise, options.startMs ?? 60_000))) {
        // The container is throwaway: closing its pipe removes it.
        s.stream.destroy();
        sessions.delete(s.id);
        failedUntil = Date.now() + (options.cooldownMs ?? 30_000);
        throw new NotCreated("PROVIDER_FAILED");
      }
      return s.id;
    },
    async act(id: string, action: Action): Promise<Result> {
      const s = live(id);
      if (action.type === "screen") return { data: s.frame };
      const parsed = input.safeParse(action);
      if (!parsed.success) throw new Fault("UNSUPPORTED_ACTION");
      const a = parsed.data;
      if ("x" in a) {
        const inside = (x: number, y: number) =>
          x < s.size.width && y < s.size.height;
        if (!inside(a.x, a.y) || (a.type === "drag" && !inside(a.endX, a.endY)))
          throw new Fault("INVALID_COORDINATE");
      }
      return { text: await command(s, a) };
    },
    // Only a session of this process can be running: an older one lost its
    // pipe and ended. So an unknown key reads as gone, which release confirms.
    async reconcile(key: string) {
      return (
        [...sessions.values()].find((s) => s.key === key)?.id ?? "gone:" + key
      );
    },
    async release(id: string) {
      const s = sessions.get(id);
      return s ? (s.releasing ??= stop(s)) : true;
    },
    async replay(id: string) {
      const video = videos.get(id);
      videos.delete(id);
      return video;
    },
  };
  return provider;
}

export function linuxFromSocket(path: string, tunnel?: DialerOptions) {
  return linuxBrowser({
    connect: socketWorker(path),
    probe: () => existsSync(path),
    tunnel,
  });
}
