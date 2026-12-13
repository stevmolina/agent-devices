import { createHash } from "node:crypto";
import { BookingConflict, type Provider, type Target } from "./provider.js";
import { act } from "./limrun/actions.js";
import {
  client,
  object,
  runLim,
  type Call,
  type Runner,
} from "./limrun/cli.js";

const targets = {
  xcode: {
    os: "macos",
    kind: "sandbox",
    capabilities: ["exec", "files", "build-ios"],
  },
  ios: {
    os: "ios",
    kind: "simulator",
    capabilities: ["files", "install", "screen", "inspect", "tap"],
  },
  android: {
    os: "android",
    kind: "emulator",
    capabilities: ["exec", "files", "install", "screen", "inspect", "tap"],
  },
  macos: {
    os: "macos",
    kind: "vm",
    capabilities: ["exec", "files", "install", "screen", "tap"],
  },
} satisfies Record<string, Target>;
export type Platform = keyof typeof targets;
const platforms = Object.keys(targets) as Platform[];

function digestOf(key: string) {
  return createHash("sha256").update(key).digest("hex").slice(0, 32);
}

function parseLease(lease: string) {
  const parts =
    /^(xcode|ios|android|macos):([a-zA-Z0-9][a-zA-Z0-9_-]{0,127}):([a-f0-9]{32})$/.exec(
      lease,
    );
  if (!parts) throw new Error("Invalid Limrun lease");
  return { platform: parts[1] as Platform, id: parts[2], digest: parts[3] };
}

function resource(value: unknown, digest: string) {
  const row = object(value);
  const { id, labels } = object(row.metadata);
  const state = object(row.status).state;
  if (
    typeof id !== "string" ||
    !id ||
    typeof state !== "string" ||
    object(labels).agentdevices !== digest
  )
    throw new Error("Invalid Limrun resource");
  return { id, state };
}

async function lookup(call: Call, digest: string) {
  // The default list hides creating and terminating machines.
  const rows = await call(
    "list",
    "--all",
    "--label-selector",
    `agentdevices=${digest}`,
  );
  if (!Array.isArray(rows)) throw new Error("Invalid Limrun status");
  return rows.map((row) => resource(row, digest));
}

async function book(
  call: Call,
  platform: Platform,
  digest: string,
  minutes: number,
  dispatch?: () => void,
) {
  let found = await lookup(call, digest);
  if (dispatch && found.length)
    throw new BookingConflict("Unexpected Limrun label");
  if (found.length === 0) {
    const flags = [
      "--hard-timeout",
      `${minutes}m`,
      "--reuse-if-exists",
      "--label",
      `agentdevices=${digest}`,
    ];
    if (platform !== "xcode") flags.push("--no-open");
    if (platform === "ios") flags.push("--model", "iphone");
    if (platform === "android") flags.push("--no-connect");
    dispatch?.();
    try {
      // All four CLI create commands wait for readiness.
      found = [resource(await call("create", ...flags), digest)];
    } catch {
      // A lost response may already have incurred a charge. Only look up the booking.
      found = await lookup(call, digest);
    }
  }
  if (found.length !== 1 || found[0].state !== "ready")
    throw new Error(
      "Limrun allocation unconfirmed. Reconcile before retrying.",
    );
  const lease = `${platform}:${found[0].id}:${digest}`;
  parseLease(lease);
  return lease;
}

export function limrun(apiKey: string, run: Runner = runLim): Provider {
  const isolated = client(apiKey, run);
  const bookings = new Map<
    string,
    { platform: Platform; minutes: number; result: Promise<string> }
  >();
  return {
    id: "limrun",
    accountTag: createHash("sha256").update(apiKey).digest("hex"),
    targets: structuredClone(Object.values(targets)),
    async acquire({ target, key, minutes, dispatch }) {
      const platform = platforms.find(
        (p) => targets[p].os === target.os && targets[p].kind === target.kind,
      );
      if (
        !platform ||
        !target.capabilities.every((c) =>
          (targets[platform] as Target).capabilities.includes(c),
        )
      )
        throw new Error("Unsupported Limrun target");
      if (!key.trim() || !Number.isSafeInteger(minutes) || minutes < 1)
        throw new Error("Invalid Limrun booking");
      const digest = digestOf(key);
      const booking = bookings.get(digest);
      if (booking) {
        if (booking.platform !== platform || booking.minutes !== minutes)
          throw new Error("Limrun booking key conflict");
        return booking.result;
      }
      const result = isolated(platform, undefined, (call) =>
        book(call, platform, digest, minutes, dispatch),
      );
      // Keep ambiguous outcomes fenced. The coordinator persists keys across restarts.
      bookings.set(digest, { platform, minutes, result });
      return result;
    },
    async reconcile(key) {
      const digest = digestOf(key);
      const known = bookings.get(digest);
      const candidates = known ? [known.platform] : platforms;
      const rows = await Promise.all(
        candidates.map(async (platform) => {
          const found = await isolated(platform, undefined, (call) =>
            lookup(call, digest),
          );
          return found.map((row) => `${platform}:${row.id}:${digest}`);
        }),
      );
      const matches = rows.flat();
      if (matches.length > 1) throw new Error("Ambiguous Limrun booking");
      if (matches.length) parseLease(matches[0]);
      return matches[0];
    },
    async act(lease, action) {
      const { platform, id } = parseLease(lease);
      const target: Target = targets[platform];
      const cap =
        action.type === "read" || action.type === "write"
          ? "files"
          : action.type;
      if (!target.capabilities.includes(cap))
        throw new Error("Unsupported Limrun action");
      const result = await isolated(platform, id, (call, cwd) =>
        act(platform, call, cwd, action),
      );
      if (result.text)
        result.text = result.text
          .replaceAll(apiKey, "[redacted]")
          .replace(/(?:https?|wss?):\/\/\S+/gi, "[redacted]");
      return result;
    },
    async release(lease) {
      const { platform, id, digest } = parseLease(lease);
      return isolated(platform, undefined, async (call) => {
        const ack = await call("delete", id)
          .then(object)
          .catch(() => undefined);
        const status = await lookup(call, digest);
        const gone =
          status.length === 0
            ? ack?.ok === true && ack.id === id
            : status.length === 1 &&
              status[0].id === id &&
              status[0].state === "terminated";
        if (gone) bookings.delete(digest);
        return gone;
      }).catch(() => false);
    },
  };
}
