import { BookingConflict, type Provider } from "./provider.js";

import { createHash } from "node:crypto";
const root = "https://computer.mcpbox.dev/api/v1/machines";
const cwd = "/home/user";
const maxBytes = 80 * 1024; // Leave room under Linux's 128 KiB per-argument limit.
type Computer = Provider & {
  reconcile(key: string): Promise<string | undefined>;
};

function contextFor(key: string) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(key))
    throw new Error("Expected a UUID allocation key");
  return key.toLowerCase().replaceAll("-", "");
}

function machineId(id: unknown): string {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id))
    throw new Error("Invalid Agent Computer machine ID");
  return id;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid Agent Computer response");
  return value as Record<string, unknown>;
}

// The raw download endpoint follows links. Open once, validate the descriptor
// before truncating, and never interpret a filename or file contents as shell code.
function fileCommand(path: string, data?: Buffer) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(path))
    throw new Error("Expected a simple filename");
  if (data && data.length > maxBytes) throw new Error("File too large");
  const mode = data ? "os.O_WRONLY | os.O_CREAT" : "os.O_RDONLY";
  const operation = data
    ? `os.ftruncate(fd, 0)
with os.fdopen(fd, "wb") as f:
    f.write(base64.b64decode("${data.toString("base64")}"))`
    : `with os.fdopen(fd, "rb") as f:
    b = f.read(${maxBytes + 1})
    if len(b) > ${maxBytes}: sys.exit(1)
    print(base64.b64encode(b).decode() + "!")`;
  return `/usr/bin/python3 -IS -c 'import os, stat, base64, sys
if os.getcwd() != "${cwd}": sys.exit(1)
fd = os.open("${path}", os.O_NOFOLLOW | os.O_NONBLOCK | ${mode}, 0o600)
s = os.fstat(fd)
if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1: sys.exit(1)
${operation}'`;
}

export function computer(apiKey: string): Computer {
  if (!apiKey.trim()) throw new Error("Missing Agent Computer key");
  // Manual API keys don't get server-side idempotency. Keep uncertain
  // attempts blocked until the durable coordinator reconciles them.
  const attempted = new Set<string>();
  const conflicts = new Set<string>();

  async function request(path = "", body?: object, key?: string) {
    try {
      const response = await fetch(root + path, {
        method: body ? "POST" : "GET",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          ...(key ? { "Idempotency-Key": key } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(key ? 300_000 : body ? 135_000 : 30_000),
      });
      if (response.ok) return record(await response.json());
      await response.body?.cancel();
    } catch {
      // Transport errors, error bodies and live-view URLs can contain credentials.
    }
    throw new Error("Agent Computer request failed");
  }

  async function list() {
    const { machines } = await request();
    if (!Array.isArray(machines)) throw new Error("Invalid machine list");
    return machines.map((value) => {
      const { id, context } = record(value);
      if (typeof context !== "string")
        throw new Error("Invalid machine context");
      return { id: machineId(id), context };
    });
  }

  return {
    id: "agent-computer",
    accountTag: createHash("sha256").update(apiKey).digest("hex"),
    targets: [
      { os: "linux", kind: "vm", capabilities: ["exec", "files", "screen"] },
    ],
    async acquire({ target, key, minutes, dispatch }) {
      if (
        target.os !== "linux" ||
        target.kind !== "vm" ||
        target.capabilities.some(
          (c) => c !== "exec" && c !== "files" && c !== "screen",
        ) ||
        !Number.isFinite(minutes) ||
        minutes <= 0
      )
        throw new Error("Unsupported Agent Computer request");
      const context = contextFor(key);
      if (attempted.has(context))
        throw new Error("Reconcile the prior allocation first");
      attempted.add(context);
      const before = await list();
      if (before.some((m) => m.context === context)) {
        conflicts.add(context);
        throw new BookingConflict("Agent Computer context already exists");
      }
      // The service reserves and bills standard time. It accepts no minutes
      // override. The coordinator must destroy at expiry, even after a timeout.
      dispatch?.();
      const started = await request(
        "/start",
        { context, size: "standard" },
        key,
      );
      if (
        started.existing === true ||
        started.resumed === true ||
        before.some((m) => m.id === started.id)
      ) {
        conflicts.add(context);
        throw new BookingConflict(
          "Refusing an existing Agent Computer machine",
        );
      }
      if (
        started.context !== context ||
        started.existing !== false ||
        started.resumed !== false
      )
        throw new Error("Unconfirmed Agent Computer allocation");
      return machineId(started.id);
    },

    // A missing row may still be provisioning. Never retry start here.
    async reconcile(key) {
      const context = contextFor(key);
      if (conflicts.has(context))
        throw new Error("Agent Computer context conflict");
      const matches = (await list()).filter((m) => m.context === context);
      if (matches.length > 1)
        throw new Error("Ambiguous Agent Computer context");
      return matches[0]?.id;
    },

    async act(id, action) {
      if (action.type === "screen") {
        const res = await fetch(root + "/" + machineId(id) + "/screenshot", {
          method: "POST",
          headers: {
            Authorization: "Bearer " + apiKey,
            "Content-Type": "application/json",
          },
          body: "{}",
          redirect: "error",
          signal: AbortSignal.timeout(30000),
        });
        if (
          !res.ok ||
          !res.headers.get("content-type")?.startsWith("image/png")
        )
          throw Error("Agent Computer screenshot failed");
        const data = Buffer.from(await res.arrayBuffer());
        if (
          !data
            .subarray(0, 8)
            .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        )
          throw Error("Invalid screenshot");
        return { data };
      }
      if (
        action.type !== "exec" &&
        action.type !== "read" &&
        action.type !== "write"
      )
        throw new Error("Unsupported Agent Computer action");
      const cmd =
        action.type === "exec"
          ? action.cmd
          : fileCommand(
              action.path,
              action.type === "write" ? action.data : undefined,
            );
      const { stdout, stderr, exit_code, timed_out } = await request(
        `/${machineId(id)}/bash`,
        {
          cmd,
          cwd,
          timeout_s: 120,
        },
      );
      if (
        timed_out !== false ||
        typeof stdout !== "string" ||
        typeof stderr !== "string" ||
        typeof exit_code !== "number" ||
        !Number.isInteger(exit_code)
      )
        throw new Error(
          "Agent Computer command timed out or returned invalid output",
        );
      if (action.type === "exec")
        return {
          text: (stdout + stderr).replaceAll(apiKey, "[redacted]"),
          exitCode: exit_code,
        };
      if (exit_code !== 0)
        throw new Error("Agent Computer file operation failed");
      if (action.type === "write") return {};
      const encoded = stdout.trimEnd();
      const data = Buffer.from(encoded.slice(0, -1), "base64");
      if (data.length > maxBytes || data.toString("base64") + "!" !== encoded)
        throw new Error("Invalid Agent Computer file content");
      return { data };
    },

    async release(id) {
      try {
        const path = `/${machineId(id)}/destroy`;
        // Destroy ends billing before removing the row. A lost reply can
        // still be verified, including when cleanup is retried after restart.
        await request(path, { confirm: true }).catch(() => undefined);
        return !(await list()).some((m) => m.id === id);
      } catch {
        return false;
      }
    },
  };
}
