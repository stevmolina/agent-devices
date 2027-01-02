import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import {
  BookingConflict,
  needs,
  targetMatches,
  type Model,
  type Provider,
  type Target,
} from "./provider.js";
import { act, startReplay, stopReplay } from "./limrun/actions.js";
import {
  androidActions,
  client,
  object,
  modelOptions,
  runLim,
  type Call,
  type Runner,
} from "./limrun/cli.js";

const defaults = {
  xcode: {
    os: "macos",
    kind: "sandbox",
    capabilities: ["exec", "files", "build-ios"],
  },
  ios: {
    os: "ios",
    model: "iphone",
    kind: "simulator",
    capabilities: [
      "files",
      "install",
      "screen",
      "inspect",
      "tap",
      "input",
      "record",
    ],
  },
  android: {
    os: "android",
    model: "phone",
    kind: "emulator",
    capabilities: ["exec", "files", "install", "screen", "inspect", "tap"],
  },
  macos: {
    os: "macos",
    kind: "vm",
    capabilities: ["exec", "files", "install", "screen", "tap", "input"],
  },
} satisfies Record<string, Target>;
export type Platform = keyof typeof defaults;
const platforms = Object.keys(defaults) as Platform[];
const targets: Record<Platform, Target[]> = {
  xcode: [defaults.xcode],
  macos: [defaults.macos],
  ios: [
    defaults.ios,
    { ...defaults.ios, model: "ipad" },
    { ...defaults.ios, model: "watch", capabilities: ["screen", "tap"] },
  ],
  android: [
    defaults.android,
    { ...defaults.android, model: "tablet" },
    { ...defaults.android, model: "foldable" },
  ],
};

// Old three-part handles always refer to the default target for their platform.
function handle(
  platform: Platform,
  id: string,
  digest: string,
  model?: unknown,
) {
  const variant = targets[platform].find((t) => t.model === model);
  const suffix =
    variant && variant !== defaults[platform] ? ":" + variant.model : "";
  return `${platform}:${id}:${digest}${suffix}`;
}

function digestOf(key: string) {
  return createHash("sha256").update(key).digest("hex").slice(0, 32);
}

function parseLease(lease: string) {
  const parts =
    /^(xcode|ios|android|macos):([a-zA-Z0-9][a-zA-Z0-9_-]{0,127}):([a-f0-9]{32})(?::([a-z]+))?$/.exec(
      lease,
    );
  if (!parts) throw new Error("Invalid Limrun lease");
  const platform = parts[1] as Platform;
  const target: Target | undefined = parts[4]
    ? targets[platform].find((t) => t.model === parts[4])
    : defaults[platform];
  if (!target) throw new Error("Invalid Limrun model");
  return { platform, id: parts[2], digest: parts[3], target };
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
  const model =
    row.spec && typeof row.spec === "object" && "model" in row.spec
      ? row.spec.model
      : undefined;
  return { id, state, model, requested: object(labels).agentdevicesmodel };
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

// Limrun regularly omits spec.model, including on ready non-phone devices.
// Verify the running guest before exposing it. Labels alone only prove intent.
async function verifyModel(call: Call, id: string, model: Model) {
  if (model === "ipad" || model === "watch") {
    const info = object(await call("info", "--id", id));
    return (
      typeof info.model === "string" &&
      (model === "ipad" ? /^iPad\b/ : /^Apple Watch\b/).test(info.model)
    );
  }
  if (model === "tablet" || model === "foldable") {
    const result = object(
      await call(
        "adb-shell",
        "--id",
        id,
        "--",
        "sh",
        "-c",
        "wm size && wm density && cmd device_state print-states",
      ),
    );
    if (
      result.exitCode !== 0 ||
      typeof result.stdout !== "string" ||
      result.truncated ||
      result.incomplete ||
      result.timedOut
    )
      return false;
    const states = Array.from(
      result.stdout.matchAll(/DeviceState\{[^}]*name='([^']+)'/g),
      (m) => m[1],
    );
    if (model === "foldable")
      return (
        (states.includes("CLOSED") || states.includes("FOLDED")) &&
        states.includes("OPENED")
      );
    // Limrun reports "default" for both phone and tablet build traits. Use
    // Android's 600dp smallest-width breakpoint, excluding folding screens.
    const size = /Physical size: (\d+)x(\d+)/.exec(result.stdout);
    const dpi = Number(/Physical density: (\d+)/.exec(result.stdout)?.[1]);
    return (
      states.length === 1 &&
      states[0] === "DEFAULT" &&
      !!size &&
      dpi > 0 &&
      Math.min(Number(size[1]), Number(size[2])) * 160 >= 600 * dpi
    );
  }
  return true;
}

async function book(
  call: Call,
  platform: Platform,
  digest: string,
  minutes: number,
  model: Model | undefined,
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
    if (model)
      flags.push("--model", model, "--label", `agentdevicesmodel=${model}`);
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
  const row = found[0];
  const lease = handle(platform, row.id, digest, model);
  parseLease(lease);
  if (
    (row.requested !== undefined && row.requested !== model) ||
    (row.model !== undefined && row.model !== model) ||
    (model &&
      row.model === undefined &&
      !(await verifyModel(call, row.id, model)))
  )
    throw new Error("Limrun model unconfirmed. Reconcile before retrying.");
  return lease;
}

// A lost video must never block a booking or keep a paid device running.
async function within<T>(ms: number, run: Promise<T>) {
  const timer = new AbortController();
  try {
    return await Promise.race([
      run,
      wait(ms, undefined, { signal: timer.signal }),
    ]);
  } catch {
    return undefined;
  } finally {
    timer.abort();
  }
}

export async function installedLimrun(apiKey: string, run: Runner = runLim) {
  const [ios, android, actions] = await Promise.all([
    modelOptions("ios", run),
    modelOptions("android", run),
    androidActions(run),
  ]);
  return limrun(apiKey, run, { ios, android, actions });
}

export function limrun(
  apiKey: string,
  run: Runner = runLim,
  options?: {
    ios: string[];
    android: string[];
    actions?: ("input" | "record")[];
  },
): Provider {
  const offers = platforms.flatMap((platform) =>
    targets[platform]
      .filter(
        (target) =>
          !options ||
          (platform !== "ios" && platform !== "android") ||
          target === defaults[platform] ||
          options[platform].includes(target.model!),
      )
      .map((target) => ({
        platform,
        target:
          platform === "android" && options?.actions
            ? {
                ...target,
                capabilities: [...target.capabilities, ...options.actions],
              }
            : target,
      })),
  );
  const isolated = client(apiKey, run);
  const bookings = new Map<
    string,
    {
      platform: Platform;
      model?: Model;
      minutes: number;
      result: Promise<string>;
    }
  >();
  const videos = new Map<string, Buffer>();
  const records = (target: Target) =>
    !!offers
      .find((entry) => targetMatches(target, entry.target))
      ?.target.capabilities.includes("record");
  return {
    id: "limrun",
    accountTag: createHash("sha256").update(apiKey).digest("hex"),
    targets: structuredClone(offers.map(({ target }) => target)),
    async acquire({ target, key, minutes, dispatch }) {
      const offer = offers.find((entry) => targetMatches(target, entry.target));
      if (
        !offer ||
        !target.capabilities.every((c) => offer.target.capabilities.includes(c))
      )
        throw new Error("Unsupported Limrun target");
      const { platform } = offer;
      if (!key.trim() || !Number.isSafeInteger(minutes) || minutes < 1)
        throw new Error("Invalid Limrun booking");
      const { model } = offer.target;
      const digest = digestOf(key);
      const booking = bookings.get(digest);
      if (booking) {
        if (
          booking.platform !== platform ||
          booking.model !== model ||
          booking.minutes !== minutes
        )
          throw new Error("Limrun booking key conflict");
        return booking.result;
      }
      const result = isolated(platform, undefined, (call) =>
        book(call, platform, digest, minutes, model, dispatch),
      ).then(async (lease) => {
        // The whole session is filmed, so its replay needs no agent action.
        if (records(offer.target))
          await within(
            20_000,
            isolated(platform, parseLease(lease).id, (call) =>
              startReplay(call, digest),
            ),
          );
        return lease;
      });
      // Keep ambiguous outcomes fenced. The coordinator persists keys across restarts.
      bookings.set(digest, { platform, model, minutes, result });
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
          return found.map((row) =>
            handle(
              platform,
              row.id,
              digest,
              row.requested ?? row.model ?? known?.model,
            ),
          );
        }),
      );
      const matches = rows.flat();
      if (matches.length > 1) throw new Error("Ambiguous Limrun booking");
      if (matches.length) parseLease(matches[0]);
      return matches[0];
    },
    async act(lease, action) {
      const parsed = parseLease(lease);
      // Recheck the installed commands even for leases restored after a downgrade.
      const offer = offers.find((entry) =>
        targetMatches(parsed.target, entry.target),
      );
      if (!offer?.target.capabilities.includes(needs(action)))
        throw new Error("Unsupported Limrun action");
      const result = await isolated(parsed.platform, parsed.id, (call, cwd) =>
        act(parsed, call, cwd, action),
      );
      if (result.text)
        result.text = result.text
          .replaceAll(apiKey, "[redacted]")
          .replace(/(?:https?|wss?):\/\/\S+/gi, "[redacted]");
      return result;
    },
    async release(lease) {
      const { platform, id, digest, target } = parseLease(lease);
      // The video lives on the device, so fetch it before the delete.
      if (records(target) && !videos.has(lease)) {
        const data = await within(
          45_000,
          isolated(platform, id, (call, cwd) => stopReplay(call, cwd, digest)),
        );
        if (data) videos.set(lease, data);
      }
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
    replays: records,
    async replay(lease) {
      const data = videos.get(lease);
      videos.delete(lease);
      return data && { data, mime: "video/mp4" };
    },
  };
}
