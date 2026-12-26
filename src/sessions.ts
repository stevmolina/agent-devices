// The Session view of a lease, the newest frame and one person's control of
// it. Studio, MCP, the API and linked apps all see the same leases.
import { includedOwner } from "./included.js";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { privileged, type Caller } from "./access.js";
import { imageType, type HostFleet } from "./hosts.js";
import type { Operations } from "./operations.js";
import { normalizedModel, requireThat } from "./provider.js";
import { closed, type Lease, type Task } from "./store.js";

export function safeGoal(goal: string) {
  return /(?:password|token|api[_ -]?key|secret|bearer|https?:\/\/|sk-|gh[pousr]_)/i.test(
    goal,
  )
    ? "Private task"
    : goal;
}
type Device = Pick<Lease, "provider" | "target" | "label">;
export function where(l: Device) {
  if (l.provider === "host") return "host" as const;
  return l.provider === "shiply-linux" &&
    l.target.os === "linux" &&
    l.target.kind === "container"
    ? ("linux" as const)
    : ("cloud" as const);
}
export function deviceName(l: Device) {
  const { os, kind, browser } = l.target;
  if (where(l) === "host")
    return l.label
      ? l.label.name + " on " + l.label.host.name
      : "Device on your computer";
  // A phone-sized window is still a Linux browser, never a phone.
  if (where(l) === "linux")
    return browser && ["iphone", "pixel", "compact"].includes(browser)
      ? "Linux browser, phone size"
      : "Linux browser";
  const model = normalizedModel(l.target);
  if (os === "ios" && kind === "simulator")
    return model === "ipad"
      ? "iPad simulator"
      : model === "watch"
        ? "Apple Watch simulator"
        : "iPhone simulator";
  if (os === "android" && kind === "emulator")
    return model === "tablet"
      ? "Android tablet emulator"
      : model === "foldable"
        ? "Android foldable emulator"
        : "Android emulator";
  if (os === "macos") return "Mac";
  if (os === "linux") return "Linux machine";
  if (os === "windows") return "Windows machine";
  return os + " " + kind;
}
export function deviceOf(l: Device) {
  const { os, kind, device } = l.target;
  const model = normalizedModel(l.target) ?? null;
  const at = where(l);
  const browser = at === "linux" ? (l.target.browser ?? "chromium") : null;
  return {
    id:
      at === "host"
        ? "host:" + device
        : at === "linux"
          ? "linux:" + browser
          : ["cloud:" + l.provider, [os, kind, model].filter(Boolean).join(".")]
              .filter(Boolean)
              .join(":"),
    name: deviceName(l),
    where: at,
    os,
    kind,
    model,
    browser,
    host: l.label?.host ?? null,
  };
}
// A computer that never sends its video stops looking like it is coming.
const replayWaitMs = 5 * 60_000;
function sessionState(l: Lease) {
  if (l.state === "checking" || l.state === "pending") return "starting";
  if (l.state === "ready") return l.until > Date.now() ? "ready" : "stopping";
  if (l.state === "cleanup") return "stopping";
  if (l.state === "released" && l.endReason !== "failed") return "ended";
  return "failed";
}

const pair = { task: z.uuid(), lease: z.uuid(), holder: z.uuid() };
export const controlRequest = z.discriminatedUnion("op", [
  z.strictObject({ ...pair, op: z.enum(["take", "beat", "resume"]) }),
  z.strictObject({ ...pair, op: z.literal("input"), action: z.unknown() }),
]);
const holdMs = 12_000;
const pauseMs = 60_000;
const frameMs = 700;
type Grant = {
  holder: string;
  link: string;
  subject: string;
  session: string;
  epoch: string;
  until: number;
};
type Frame = {
  at: number;
  value?: { data: Buffer; type: string; etag: string };
  pending?: Promise<void>;
};

export class Sessions {
  private grants = new Map<string, Grant>();
  private frames = new Map<string, Frame>();
  constructor(
    private ops: Operations,
    private hosts?: HostFleet,
    private taskUrl?: (task: string) => string,
  ) {}
  private find(subject: string, task: string, lease: string) {
    const t = this.ops.store.get(subject, task);
    const l = t.leases.find((l) => l.id === lease);
    requireThat(l, "NOT_FOUND");
    return { t, l };
  }
  // Watching and driving. A device that is free or on their own account is
  // always theirs. A shared one needs the same right as acting on it, so
  // someone whose access was lowered keeps no way in.
  private reach(caller: Caller, l: Lease) {
    requireThat(
      l.free || l.personal || privileged(caller) || caller.role === "member",
      "DENIED",
    );
  }
  private control(caller: Caller, l: Lease) {
    if (closed(l)) return "agent";
    const grant = this.grants.get(l.id);
    const held = this.ops.controlled(l.id);
    if (held && grant && grant.until > Date.now())
      return grant.subject === caller.subject && grant.link === caller.link?.id
        ? "you"
        : "person";
    return held || l.humanPaused ? "person" : "agent";
  }
  private view(caller: Caller, t: Task, l: Lease) {
    const device = deviceOf(l);
    const away =
      device.where === "host" && !closed(l) && this.hosts?.away(t.owner, l);
    const saved = l.replayId ? this.ops.store.replay(t.owner, l.replayId) : 0;
    let replay = l.replay ?? "none";
    if (
      replay === "saving" &&
      Date.now() - (l.releasedAt ?? l.endedAt ?? 0) > replayWaitMs
    )
      replay = "none";
    return {
      task: t.id,
      lease: l.id,
      goal: safeGoal(t.goal),
      device,
      state: sessionState(l),
      reason: away
        ? "Its computer is offline."
        : (l.reason ??
          (device.where === "linux"
            ? "Free Linux browser."
            : device.where === "host"
              ? "Free device on your computer."
              : "Cloud device.")),
      startedAt: l.startedAt ?? null,
      until: l.until,
      endedAt: closed(l) ? (l.releasedAt ?? l.endedAt ?? null) : null,
      free: !!l.free,
      estimatedCents: l.estimatedCents ?? 0,
      maxCents: l.reservationCents ?? 0,
      actualCents: l.actualCents ?? (l.free ? 0 : null),
      capabilities: l.target.capabilities,
      control: this.control(caller, l),
      replay: {
        state: replay,
        id: saved ? l.replayId! : null,
        mime: saved ? saved.mime : null,
      },
      endReason: l.endReason ?? null,
      viewerUrl: includedOwner(caller.subject)
        ? null
        : (this.taskUrl?.(t.id) ?? null),
    };
  }
  list(caller: Caller, limit = 50) {
    return {
      sessions: this.ops.store
        .owned(caller.subject)
        .flatMap((t) => t.leases.map((l) => ({ t, l })))
        .sort(
          (a, b) =>
            Number(closed(a.l)) - Number(closed(b.l)) ||
            (b.l.startedAt ?? b.l.until) - (a.l.startedAt ?? a.l.until),
        )
        .slice(0, limit)
        .map(({ t, l }) => this.view(caller, t, l)),
    };
  }
  get(caller: Caller, task: string, lease: string) {
    const { t, l } = this.find(caller.subject, task, lease);
    return this.view(caller, t, l);
  }
  // Viewers share one capture. Looking never counts as activity and never
  // wakes a device that is not running.
  async frame(caller: Caller, task: string, lease: string) {
    const { subject } = caller;
    const { l } = this.find(subject, task, lease);
    this.reach(caller, l);
    for (const [id, f] of this.frames)
      if (!f.pending && f.at < Date.now() - 60_000) this.frames.delete(id);
    if (
      l.state !== "ready" ||
      l.until <= Date.now() ||
      l.privateOwner !== undefined ||
      !l.target.capabilities.includes("screen")
    ) {
      this.frames.delete(lease);
      return;
    }
    let frame = this.frames.get(lease);
    if (!frame) this.frames.set(lease, (frame = { at: 0 }));
    const entry = frame;
    if (!entry.pending && Date.now() - entry.at >= frameMs)
      entry.pending = this.ops
        .peek(subject, task, lease)
        .then((data) => {
          const type = data && imageType(data);
          if (data && type)
            entry.value = {
              data,
              type,
              etag:
                '"' +
                createHash("sha256").update(data).digest("base64url") +
                '"',
            };
        })
        // Keep the last frame. The next poll tries again.
        .catch(() => {})
        .finally(() => {
          entry.at = Date.now();
          delete entry.pending;
        });
    await entry.pending;
    return entry.value;
  }
  // The grants of Operations.view are the only control there is, so Studio
  // and an app exclude each other.
  async input(caller: Caller, raw: unknown) {
    const q = controlRequest.parse(raw);
    const { subject } = caller;
    const { l } = this.find(subject, q.task, q.lease);
    this.reach(caller, l);
    const at = { task: q.task, lease: q.lease };
    const view = (body: object): Promise<any> =>
      this.ops.view(subject, true, { ...at, ...body });
    const grant = this.grants.get(q.lease);
    const mine =
      grant?.holder === q.holder &&
      grant.subject === subject &&
      grant.link === caller.link?.id
        ? grant
        : undefined;
    const live = mine && mine.until > Date.now() ? mine : undefined;
    const held = () => {
      const until = Math.min(l.until, Date.now() + holdMs);
      this.ops.pauseUntil(subject, q.task, q.lease, until + pauseMs);
      return until;
    };
    if (q.op === "resume") {
      if (live) {
        await view({ op: "resume", session: live.session, epoch: live.epoch });
        await view({ op: "close", session: live.session });
      } else this.ops.unpause(subject, q.task, q.lease);
      if (mine) this.grants.delete(q.lease);
      return { control: "agent" };
    }
    if (q.op === "take") {
      if (live && this.ops.controlled(q.lease))
        return { control: "you", until: live.until };
      requireThat(!l.privateOwner, "DENIED");
      const { session, control } = await view({ op: "open", role: "control" });
      let epoch: string;
      try {
        requireThat(control, "DENIED");
        ({ epoch } = await view({ op: "take", session }));
      } catch (e) {
        await view({ op: "close", session });
        throw e;
      }
      const until = held();
      this.grants.set(q.lease, {
        holder: q.holder,
        link: caller.link!.id,
        subject,
        session,
        epoch,
        until,
      });
      return { control: "you", until };
    }
    requireThat(live, "DENIED");
    if (q.op === "beat") {
      const beat = await view({ op: "beat", session: live.session });
      requireThat(beat.mine, "DENIED");
      live.until = held();
      return { control: "you", until: live.until };
    }
    await view({
      op: "input",
      session: live.session,
      epoch: live.epoch,
      ticket: randomUUID(),
      action: "action" in q ? q.action : undefined,
    });
    return { control: "you", until: live.until };
  }
}
