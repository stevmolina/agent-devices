import { Client, type SimulatorAccessibilityNode } from "@run-cloud/sdk";
import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { download } from "./download.js";
import {
  BookingConflict,
  Fault,
  NotCreated,
  needs,
  targetMatches,
  type Action,
  type Provider,
  type Result,
  type Target,
} from "./provider.js";

// Run Cloud: iPhone simulators and Android emulators, billed by the second.
// It offers no device shell or file access, so those requests go elsewhere.
// It films one video at a time and Shiply uses that one for the replay, so an
// agent cannot start its own recording.
type Platform = "ios" | "android";
const capabilities = [
  "install",
  "screen",
  "inspect",
  "tap",
  "input",
] satisfies Target["capabilities"];
const targets: Record<Platform, Target> = {
  ios: { os: "ios", model: "iphone", kind: "simulator", capabilities },
  android: { os: "android", model: "phone", kind: "emulator", capabilities },
};
// Screenshot pixels per unit. The iPhone is always the same 3x model.
const scale: Record<Platform, number> = { ios: 3, android: 1 };
const maxVideo = 64 * 1024 * 1024;
const maxApp = 150 * 1024 * 1024;
const tag = "shiply-allocation";

const keys: Record<string, string> = {
  up: "arrowUp",
  down: "arrowDown",
  left: "arrowLeft",
  right: "arrowRight",
  return: "enter",
  esc: "escape",
  pageup: "pageUp",
  pagedown: "pageDown",
};

function digestOf(key: string) {
  return createHash("sha256").update(key).digest("hex").slice(0, 32);
}

function parse(lease: string) {
  const match = /^(ios|android):([A-Za-z0-9_-]{1,128}):([a-f0-9]{32})$/.exec(
    lease,
  );
  if (!match) throw new Error("Invalid Run Cloud lease");
  return { platform: match[1] as Platform, id: match[2], digest: match[3] };
}

// Status and code only. SDK errors can carry signed viewer links.
function failure(error: unknown) {
  const { status, code } = Object(error);
  return {
    status: typeof status === "number" ? status : 0,
    code: typeof code === "string" ? code : "",
  };
}

// A refusal that proves nothing was created. Anything else stays uncertain.
function refusal(error: unknown) {
  const { status, code } = failure(error);
  if (status === 401 || status === 403) return "RUN_CLOUD_KEY_REJECTED";
  if (status === 402) return "RUN_CLOUD_BILLING";
  if (status === 503 && code.endsWith("capacity_unavailable"))
    return "RUN_CLOUD_NO_CAPACITY";
  if (status === 429) return "RUN_CLOUD_LIMIT_REACHED";
  if (status === 400 || status === 422) return "RUN_CLOUD_REFUSED";
}

function labels(nodes: SimulatorAccessibilityNode[]) {
  const out: string[] = [];
  const pending = [...nodes].reverse();
  while (pending.length) {
    const node = pending.pop()!;
    for (const value of new Set([node.label, node.value]))
      if (value?.trim()) out.push(value);
    pending.push(...[...node.children].reverse());
  }
  return out.join("\n");
}

function focused(nodes: SimulatorAccessibilityNode[]): boolean {
  return nodes.some(
    ({ states, children }) =>
      (states.editable && states.focused === true) || focused(children),
  );
}

// What the text fields hold now. An iPhone does not say which one has focus.
function fields(nodes: SimulatorAccessibilityNode[]): string[] {
  return nodes.flatMap(({ states, value, children }) => [
    ...(states.editable ? [value ?? ""] : []),
    ...fields(children),
  ]);
}

// The element shape that iPhone automation already reads from Limrun.
function element(node: SimulatorAccessibilityNode): object {
  const { native, bounds } = node;
  return {
    AXLabel: node.label,
    AXValue: node.value,
    AXUniqueId: node.identifier,
    title: native.platform === "ios" ? native.title : null,
    type: native.platform === "ios" ? native.type : native.className,
    frame: bounds ?? { x: 0, y: 0, width: 0, height: 0 },
    children: node.children.map(element),
  };
}

// Only for calls that are safe to send twice.
async function steady<T>(run: () => Promise<T>) {
  for (let left = 3; ; left--)
    try {
      return await run();
    } catch (error) {
      const { status, code } = failure(error);
      if (!left || !(status >= 500 || code === "simulator_not_ready"))
        throw error;
      await wait(700);
    }
}

const json = (value: unknown): Result => ({
  data: Buffer.from(JSON.stringify(value)),
});

type Options = { transport?: typeof fetch; fetchApp?: typeof download };

export function runCloud(
  apiKey: string,
  { transport = fetch, fetchApp = download }: Options = {},
): Provider {
  const cloud = new Client({
    apiKey,
    apiUrl: "https://api.run.cloud",
    fetch: (url, init) =>
      transport(url, {
        ...init,
        // Only a video is served from storage. fetch drops the key on the way.
        redirect: String(url).endsWith("/download") ? "follow" : "error",
        signal: AbortSignal.any([
          AbortSignal.timeout(90_000),
          ...(init?.signal ? [init.signal] : []),
        ]),
      }),
  });
  const bookings = new Map<
    string,
    { platform: Platform; minutes: number; result: Promise<string> }
  >();
  const videos = new Map<string, Buffer>();
  const screens = new Map<string, { width: number; height: number }>();

  async function find(digest: string) {
    const rows = await cloud.simulators.list({
      all: true,
      tags: { [tag]: digest },
    });
    return rows.filter((row) => row.tags?.[tag] === digest);
  }

  async function screenshot(platform: Platform, id: string) {
    const data = Buffer.from(
      await steady(() => cloud[platform].screenshot(id)),
    );
    // Kept fresh, because an app can turn the screen.
    screens.set(id, {
      width: data.readUInt32BE(16) / scale[platform],
      height: data.readUInt32BE(20) / scale[platform],
    });
    return data;
  }
  async function sizeOf(platform: Platform, id: string) {
    if (!screens.has(id)) await screenshot(platform, id);
    return screens.get(id)!;
  }
  // An iPhone app reports an empty, zero-sized tree for its first seconds.
  async function tree(platform: Platform, id: string) {
    const deadline = Date.now() + 12_000;
    for (;;) {
      const { roots, screen } = await steady(() =>
        cloud[platform].accessibilityTree(id),
      );
      if (screen.width > 0 && screen.height > 0) return roots;
      if (Date.now() > deadline) throw new Fault("SCREEN_NOT_READY");
      await wait(700);
    }
  }
  // Shiply uses points on iOS and pixels on Android. Run Cloud takes fractions.
  async function point(platform: Platform, id: string, x: number, y: number) {
    const size = await sizeOf(platform, id);
    if (!(x >= 0 && y >= 0 && x <= size.width && y <= size.height))
      throw new Fault("OUTSIDE_SCREEN");
    return { x: x / size.width, y: y / size.height };
  }

  async function video(platform: Platform, id: string, recording: string) {
    const deadline = Date.now() + 40_000;
    for (;;) {
      const { status, byteSize } = await cloud[platform].getRecording(
        id,
        recording,
      );
      if (status === "ready") {
        if ((byteSize ?? 0) > maxVideo) throw new Error("Recording too large");
        // The SDK rejects anything that is not an MP4.
        return Buffer.from(
          await cloud[platform].downloadRecording(id, recording),
        );
      }
      if (status.startsWith("delet") || status === "failed")
        throw new Error("Recording failed");
      if (Date.now() > deadline) throw new Error("Recording not ready");
      await wait(1000);
    }
  }
  async function film(platform: Platform, id: string, key: string) {
    return cloud[platform].startRecording(id, { idempotencyKey: key });
  }
  // Oldest first.
  async function recordings(platform: Platform, id: string) {
    const rows = await cloud[platform].listRecordings(id);
    return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  const filming = ({ status }: { status: string }) =>
    status === "starting" || status === "recording";
  async function stopAll(platform: Platform, id: string) {
    for (const row of (await recordings(platform, id)).filter(filming))
      await cloud[platform].stopRecording(id, row.id);
  }

  async function install(
    platform: Platform,
    id: string,
    bundle: Buffer,
    appId: string,
  ) {
    if (bundle.subarray(0, 2).toString() !== "PK")
      throw new Fault("INVALID_APP");
    // An IPA is built for a real iPhone and never runs on a simulator.
    const { ok, asset } = await cloud[platform].install(
      id,
      new Blob([new Uint8Array(bundle)], { type: "application/zip" }),
      { filename: platform === "ios" ? "app.app.zip" : "app.apk" },
    );
    if (!ok) throw new Error("Unconfirmed install");
    // The device has its copy. Do not keep a customer's app at the provider.
    await cloud.assets.delete(asset.id).catch(() => undefined);
  }

  // Android key events lose letters before the field is ready, change capitals
  // and reject accents. Pasting into the focused field keeps the exact text.
  async function paste(id: string, text: string) {
    const deadline = Date.now() + 4000;
    while (!focused(await tree("android", id))) {
      if (Date.now() > deadline) throw new Fault("NO_FOCUSED_FIELD");
      await wait(300);
    }
    await cloud.android.setClipboard(id, text);
    await cloud.android.pressKey(id, "v", { modifiers: ["control"] });
  }

  // An iPhone drops text that arrives while the keyboard opens, and typed
  // capitals and accents get lost. Paste, then look for the text in a field.
  async function pasteIphone(id: string, text: string) {
    const held = async () => fields(await tree("ios", id));
    const settle = async (done: (now: string[]) => boolean) => {
      const deadline = Date.now() + 3000;
      for (;;) {
        const now = await held();
        if (done(now)) return now;
        if (Date.now() > deadline) return;
        await wait(300);
      }
    };
    const before = await settle((now) => now.length > 0);
    await cloud.ios.setClipboard(id, text);
    for (let tries = 2; tries; tries--) {
      await cloud.ios.pressKey(id, "v", { modifiers: ["meta"] });
      // A game or a custom view shows no field, so there is nothing to check.
      if (!before) return;
      // The screen has no fields for a moment while the keyboard opens.
      if (await settle((now) => now.length > 0 && now.join() !== before.join()))
        return;
    }
    throw new Fault("TEXT_NOT_ENTERED");
  }

  async function launch(platform: Platform, id: string, appId: string) {
    await steady(() =>
      cloud[platform].launchApp(id, appId, { terminateRunning: true }),
    );
    // The new app may turn the screen.
    screens.delete(id);
  }

  async function act(
    platform: Platform,
    id: string,
    action: Action,
  ): Promise<Result> {
    const device = cloud[platform];
    switch (action.type) {
      case "screen":
        return { data: await screenshot(platform, id) };
      case "inspect":
        return { text: labels(await tree(platform, id)) };
      case "elements":
        return json((await tree(platform, id)).map(element));
      case "info": {
        const size = await sizeOf(platform, id);
        const { deviceName, model } = await device.get(id);
        return json({
          model: deviceName ?? model,
          screenWidth: size.width,
          screenHeight: size.height,
        });
      }
      case "tap":
        await device.tap(id, await point(platform, id, action.x, action.y));
        return {};
      case "drag":
        await device.swipe(
          id,
          await point(platform, id, action.x, action.y),
          await point(platform, id, action.endX, action.endY),
          { durationMs: action.duration },
        );
        return {};
      case "scroll": {
        // A swipe of the same length, so every app reacts to it.
        const from = await point(platform, id, action.x, action.y);
        const size = await sizeOf(platform, id);
        const across =
          action.direction === "left" || action.direction === "right";
        const back =
          action.direction === "down" || action.direction === "right";
        const by =
          (action.amount / (across ? size.width : size.height)) *
          (back ? -1 : 1);
        const clamp = (n: number) => Math.min(0.95, Math.max(0.05, n));
        await device.swipe(
          id,
          from,
          across
            ? { x: clamp(from.x + by), y: from.y }
            : { x: from.x, y: clamp(from.y + by) },
          { durationMs: 400 },
        );
        return {};
      }
      case "type":
        if (platform === "android") await paste(id, action.text);
        else await pasteIphone(id, action.text);
        return {};
      case "press-key": {
        const key = keys[action.key] ?? action.key;
        // Android has these as buttons. The SDK rejects any unknown key.
        if (platform === "android" && (key === "back" || key === "home"))
          await device.pressButton(id, key);
        else
          await device.pressKey(
            id,
            key as Parameters<typeof device.pressKey>[1],
            action.modifier
              ? { modifiers: [action.modifier === "shift" ? "shift" : "meta"] }
              : {},
          );
        return {};
      }
      case "open-url":
        await device.openUrl(id, action.url);
        return {};
      case "launch":
        await launch(platform, id, action.appId);
        return {};
      case "install":
        await install(platform, id, action.bundle, action.appId);
        await launch(platform, id, action.appId);
        return {};
      case "install-url":
        await install(
          platform,
          id,
          await fetchApp(action.url, maxApp),
          action.appId,
        );
        return {};
      default:
        throw new Error("Unsupported Run Cloud action");
    }
  }

  return {
    id: "run-cloud",
    accountTag: createHash("sha256").update(apiKey).digest("hex"),
    targets: structuredClone(Object.values(targets)),
    selfDeletes: true,
    async acquire({ target, key, minutes, dispatch }) {
      const platform = (Object.keys(targets) as Platform[]).find((p) =>
        targetMatches(target, targets[p]),
      );
      if (
        !platform ||
        target.capabilities.some(
          (c) => !targets[platform].capabilities.includes(c),
        )
      )
        throw new Error("Unsupported Run Cloud target");
      if (!key.trim() || !Number.isSafeInteger(minutes) || minutes < 1)
        throw new Error("Invalid Run Cloud booking");
      const digest = digestOf(key);
      const known = bookings.get(digest);
      if (known) {
        if (known.platform !== platform || known.minutes !== minutes)
          throw new Error("Run Cloud booking key conflict");
        return known.result;
      }
      const result = (async () => {
        if ((await find(digest)).length)
          throw new BookingConflict("Unexpected Run Cloud tag");
        const create = () =>
          cloud[platform].create({
            idempotencyKey: "shiply-" + digest,
            tags: { [tag]: digest },
            // Shiply ends idle devices itself. This one works if Shiply stops.
            inactivityTimeout: null,
            hardTimeout: `${minutes}m`,
          });
        dispatch?.();
        let session;
        try {
          session = await create();
        } catch (error) {
          const refused = refusal(error);
          if (refused) throw new NotCreated(refused);
          // Same key: the API returns the first device and never makes two.
          session = await create();
        }
        const lease = `${platform}:${session.id}:${digest}`;
        parse(lease);
        if (session.status !== "active" || session.platform !== platform)
          throw new Error("Run Cloud device not ready");
        // The whole session is filmed, so its replay needs no agent action.
        // A lost video must never block a booking.
        await film(platform, session.id, "replay-" + digest).catch(
          () => undefined,
        );
        return lease;
      })();
      // Keep ambiguous outcomes fenced. The coordinator persists keys across restarts.
      bookings.set(digest, { platform, minutes, result });
      return result;
    },
    async reconcile(key) {
      const digest = digestOf(key);
      const [found, ...others] = await find(digest);
      if (others.length) throw new Error("Ambiguous Run Cloud booking");
      return found && `${found.platform}:${found.id}:${digest}`;
    },
    async act(lease, action) {
      const { platform, id } = parse(lease);
      if (!capabilities.some((c) => c === needs(action)))
        throw new Error("Unsupported Run Cloud action");
      try {
        return await act(platform, id, action);
      } catch (error) {
        if (error instanceof Fault) throw error;
        const { status, code } = failure(error);
        throw new Error(
          `Run Cloud ${action.type} failed (${status} ${code.slice(0, 60)})`,
        );
      }
    },
    async release(lease) {
      const { platform, id, digest } = parse(lease);
      const device = cloud[platform];
      try {
        // Never end a device that Shiply did not book.
        if ((await device.get(id)).tags?.[tag] !== digest) return false;
        // Finish the video while the device still exists.
        await stopAll(platform, id).catch(() => undefined);
        // A lost reply is settled by the read below.
        await device.delete(id).catch(() => undefined);
        const { status } = await device.get(id);
        const gone = status === "released" || status === "failed";
        if (gone) {
          bookings.delete(digest);
          screens.delete(id);
        }
        return gone;
      } catch (error) {
        return failure(error).status === 404;
      }
    },
    // Recordings stay at the provider for a week, also after a restart.
    async replay(lease) {
      const { platform, id } = parse(lease);
      const [first] = await recordings(platform, id);
      if (!first) return;
      return { data: await video(platform, id, first.id), mime: "video/mp4" };
    },
    // List price, whatever credit the account has left.
    async actualCents(lease) {
      try {
        const { platform, id } = parse(lease);
        const { metering } = await cloud[platform].get(id);
        if (!metering?.endedAt || !(metering.billedSeconds >= 0)) return;
        return Math.ceil(Number(metering.totalUsd) * 100 - 1e-9);
      } catch {
        return undefined;
      }
    },
  };
}
