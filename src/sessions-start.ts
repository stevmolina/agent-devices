// device_list, device_route, device_start, device_next and the spending
// approval, as docs/pokebots.md describes them. Everything books through
// Operations, so tasks, leases, budget and cleanup stay the same.
import { includedOwner, includedHint } from "./included.js";
import { z } from "zod";
import { readGoal, type Platform, type Reading, type Stage } from "./goal.js";
import type { Operations } from "./operations.js";
import {
  Fault,
  normalizedModel,
  requireThat,
  targetMatches,
  type Provider,
  type Target,
} from "./provider.js";
import {
  compareOffers,
  opensWith,
  planReason,
  quotePrice,
  type Offer,
} from "./routing.js";
import { schemas, type Inputs, type SessionCommand } from "./schema.js";
import { closed, digest, type Lease, type Task } from "./store.js";

export type StartContext = {
  ops: Operations;
  owner: string;
  member?: { budget?: object };
  // The shared switches allow paid bookings.
  paid: boolean;
  // Only the person's own account may be used, with the reason.
  personalOnly?: string;
  // Health of the person's own connected account.
  connections?: {
    status(subject: string): { connected: boolean; needsKey?: boolean };
  };
  // Where a person connects a provider.
  connectUrl?: string;
};

const defaultMinutes = 5;
const maxAttempts = 3;
const maxFailures = 2;
// Failures before any lease exists that say nothing about other devices.
const elsewhere = new Set([
  "ROUTE_CHANGED",
  "UNSUPPORTED_TARGET",
  "UNKNOWN_PRICE",
  "OFFLINE",
  "PROVIDER_UNAVAILABLE",
]);
// Our own refusals. Another device would only be a way around them.
const refusals = new Set([
  "BOOKINGS_STOPPED",
  "BOOKINGS_DISABLED",
  "LEASE_EXPIRED",
  "SPENDING_LIMIT_REACHED",
  "PLAN_REQUIRED",
  "PLAN_MINUTES_EXHAUSTED",
]);

const providerNames: Record<string, string> = {
  limrun: "Limrun",
  "run-cloud": "Run Cloud",
  "agent-computer": "Agent Computer",
  namespace: "Namespace",
  instabox: "InstaBox",
};
const osNames: Record<Target["os"], string> = {
  linux: "Linux",
  macos: "Mac",
  ios: "iPhone",
  android: "Android",
  windows: "Windows",
};

function deviceId(provider: string, target: Target) {
  if (target.browser) return "linux:" + target.browser;
  // A linked computer names one device "<hostId>:<deviceId>".
  if (target.device)
    return target.device.startsWith("host:")
      ? target.device
      : "host:" + target.device;
  const model = target.model ? "." + target.model : "";
  return `cloud:${provider}:${target.os}.${target.kind}${model}`;
}
function deviceName(target: Target) {
  if (target.browser)
    return target.browser === "chromium"
      ? "Linux browser"
      : `Linux browser (${target.browser})`;
  const model = normalizedModel(target);
  const name =
    model === "ipad"
      ? "iPad"
      : model === "watch"
        ? "Apple Watch"
        : osNames[target.os];
  const what = { simulator: " simulator", emulator: " emulator" }[
    target.kind as "simulator" | "emulator"
  ];
  return name + (what ?? "");
}
function describe(provider: string, target: Target) {
  const host = target.device?.replace(/^host:/, "").split(":");
  return {
    id: deviceId(provider, target),
    name: deviceName(target),
    where: target.browser ? "linux" : target.device ? "host" : "cloud",
    os: target.os,
    kind: target.kind,
    model: target.browser ? null : (normalizedModel(target) ?? null),
    browser: target.browser ?? null,
    provider,
    host: host && host.length > 1 ? host[0] : null,
  };
}

// Never an app on a browser, never a web check without one.
function fits(platform: Platform, t: Target) {
  if (!t.capabilities.includes("screen")) return false;
  if (platform === "web") return t.os === "linux" && t.browser !== undefined;
  if (platform === "linux") return t.os === "linux";
  if (t.browser !== undefined) return false;
  if (platform === "android") return t.os === "android";
  if (platform === "macos") return t.os === "macos";
  const model = { ios: "iphone", ipados: "ipad", watchos: "watch" }[platform];
  return t.os === "ios" && normalizedModel(t) === model;
}

// What one exact device asks the router for. Quotes come from this, so
// device_route, the approval and the booking agree.
function request(target: Target): Target {
  return {
    os: target.os,
    kind: target.kind,
    ...(target.model ? { model: target.model } : {}),
    ...(target.browser ? { browser: target.browser } : {}),
    ...(target.device ? { device: target.device } : {}),
    capabilities: ["screen"],
  };
}

function inventory(ctx: StartContext) {
  return ctx.ops
    .plans(ctx.owner)
    .providers()
    .filter(
      (p) =>
        (!p.allows || p.allows(ctx.owner)) &&
        (p.privateOwner === undefined || p.privateOwner === ctx.owner),
    );
}
const included = (ctx: StartContext) =>
  includedOwner(ctx.owner) ? ctx.ops.store.included : undefined;
const duration = (ctx: StartContext) =>
  included(ctx)?.limits.maxMinutes ?? defaultMinutes;
const stopped = (ctx: StartContext) => !!ctx.ops.policy?.stopped();
const paidOn = (ctx: StartContext) =>
  ctx.paid && !ctx.ops.plans(ctx.owner).bookingsDisabled;

type Candidate = {
  id: string;
  provider: Provider;
  target: Target;
  offer: Offer;
  cost: number;
  free: boolean;
};

// An Android container runs only some apps. The goal never says whether this
// one does, and Shiply does not guess, so it is used only when it is named.
const appNote = "Runs x86_64 apps without Google Play only. Name it to use it.";
const usable = (t: Target, pinned?: string) =>
  !t.limits || pinned !== undefined;

// Whole minutes left in the person's plan, or nothing without a plan.
const planLeft = (ctx: StartContext) =>
  ctx.personalOnly === planReason
    ? (ctx.ops.subscriptions?.minutesLeft(digest(ctx.owner)) ?? 0)
    : undefined;
const byPlan = (ctx: StartContext, provider: string) =>
  opensWith(ctx.personalOnly, provider);

// Every device that can do it, open or not.
function eligible(
  ctx: StartContext,
  wanted: (t: Target) => boolean,
  minutes: number,
  pinned?: string,
): Candidate[] {
  const registry = ctx.ops.plans(ctx.owner);
  const found: Candidate[] = [];
  for (const provider of inventory(ctx)) {
    for (const target of provider.targets) {
      const id = deviceId(provider.id, target);
      if (!wanted(target) || (pinned !== undefined && id !== pinned)) continue;
      if (!usable(target, pinned)) continue;
      // A private runner is only used when it is named.
      if (provider.id === "private" && pinned === undefined) continue;
      const asked = request(target);
      const offer = registry
        .plan(asked, {
          owner: ctx.member ? undefined : ctx.owner,
          actor: ctx.owner,
          minutes,
          expectedProvider: provider.id,
          personalOnly: ctx.personalOnly,
        })
        .find(
          (o) => o.provider === provider.id && targetMatches(asked, o.target),
        );
      if (!offer) continue;
      if (byPlan(ctx, provider.id) && planLeft(ctx)! < minutes) continue;
      const tier = included(ctx);
      if (
        tier &&
        !provider.free &&
        !tier.approved(provider.id, target, minutes, offer.reservationCents)
      )
        continue;
      found.push({
        id,
        provider,
        target: offer.target,
        offer,
        free: !!provider.free,
        cost: provider.free ? 0 : (offer.reservationCents ?? Infinity),
      });
    }
  }
  return found;
}

// The ranking of device_plan, across kinds of device: free first, then
// expected cost per successful start, then startup.
function rank(list: Candidate[], paid: boolean) {
  return list
    .filter((c) => !c.offer.reason && (c.free || paid))
    .sort(
      (a, b) =>
        compareOffers(a.offer, b.offer) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
}
function entry(c: Candidate) {
  return {
    ...describe(c.provider.id, c.target),
    availability: "available",
    note: null,
    free: c.free,
    estimatedCents: c.offer.estimatedCents,
    maxCents: c.offer.reservationCents,
    capabilities: c.target.capabilities,
    quoteId: c.offer.quoteId,
  };
}
function visible(ctx: StartContext, c: ReturnType<typeof entry>) {
  return ctx.member &&
    !ctx.ops
      .plans(ctx.owner)
      .providers()
      .some((p) => p.id === c.provider && p.personal)
    ? { ...c, capabilities: c.capabilities.filter((x) => x !== "exec") }
    : c;
}

function sentence(ctx: StartContext, c: Candidate, stage: Stage) {
  const name = deviceName(c.target);
  if (byPlan(ctx, c.provider.id)) return `${name} on your plan. ${stage.why}`;
  return c.free
    ? `Free ${name}. ${stage.why}`
    : `${name} from ${providerNames[c.provider.id] ?? c.provider.id}, up to ${c.cost} cents. ${stage.why}`;
}
function approvalFor(c: Candidate, minutes: number) {
  return {
    estimatedCents: c.offer.estimatedCents,
    maxCents: c.offer.reservationCents,
    provider: c.provider.id,
    minutes,
  };
}
const covered = (ctx: StartContext, c: Candidate) =>
  c.free ||
  byPlan(ctx, c.provider.id) ||
  includedOwner(ctx.owner) ||
  !!ctx.ops.policy?.covers(digest(ctx.owner), c.cost);

function whyNot(
  ctx: StartContext,
  stage: Stage,
  all: Candidate[],
  pinned?: string,
): { reason: string; action?: string } {
  if (stopped(ctx)) return { reason: "An admin stopped all new bookings." };
  const left = planLeft(ctx);
  const phone = stage.platform === "ios" || stage.platform === "android";
  if (left !== undefined && phone && !all.some((c) => !c.offer.reason))
    return {
      reason: `Your plan has ${left} phone minutes left. Ask for fewer minutes, or wait until it renews.`,
    };
  if (includedOwner(ctx.owner) && !all.length && !pinned)
    return {
      reason: stage.native
        ? "No included native provider is available for this platform. Try later or link your own compatible device."
        : "No included browser is available. Try later.",
    };
  if (!all.length) {
    if (pinned) return { reason: `That device cannot do this. ${stage.why}` };
    return {
      reason: `No device here can do this. ${stage.why}`,
      ...(stage.platform === "macos" ? { action: "connect" } : {}),
    };
  }
  if (!paidOn(ctx) && all.every((c) => !c.free))
    return {
      reason: "Only a paid device can do this, and paid devices are off.",
    };
  if (all.some((c) => c.offer.reason === "provider is at capacity"))
    return { reason: "Every device that can do this is busy." };
  return { reason: `No device can do this right now. ${stage.why}` };
}

function connections(ctx: StartContext) {
  if (includedOwner(ctx.owner)) return [];
  const registry = ctx.ops.plans(ctx.owner);
  const known = new Map(registry.providers().map((p) => [p.id, p]));
  const off = !paidOn(ctx);
  return Object.entries(providerNames).map(([provider, name]) => {
    let state: "connected" | "missing" | "expired" | "off" | "unreachable";
    const own = provider === "namespace";
    const seen = ctx.ops.health.state(
      ctx.ops.healthScope(ctx.owner, { id: provider, personal: own }),
    );
    if (own) {
      const status = ctx.connections?.status(ctx.owner);
      state = !status
        ? "off"
        : status.needsKey
          ? "expired"
          : !status.connected
            ? "missing"
            : (seen ?? (registry.bookingsDisabled ? "off" : "connected"));
    } else
      state = !known.has(provider)
        ? "missing"
        : off
          ? "off"
          : (seen ?? "connected");
    const connect = own && (state === "missing" || state === "expired");
    const message = {
      connected: "Ready to use.",
      missing: own
        ? "Connect your own Namespace account."
        : "Not set up on this server.",
      expired: "The key was refused. Make a new one.",
      off: "Switched off on this server.",
      unreachable: "It did not answer the last time.",
    }[state];
    return {
      provider,
      name,
      state,
      message,
      action: connect ? "connect" : null,
      url: connect ? (ctx.connectUrl ?? null) : null,
    };
  });
}

function policyView(ctx: StartContext) {
  const account = digest(ctx.owner);
  return {
    stopped: stopped(ctx),
    paid: paidOn(ctx),
    ...(ctx.ops.policy?.limits(account) ?? {
      dailyLimitCents: 0,
      monthlyLimitCents: 0,
    }),
    ...(ctx.ops.policy?.spent(account) ?? {
      spentTodayCents: 0,
      spentMonthCents: 0,
    }),
  };
}

// The free capacity checks planning always runs first.
const refresh = (ctx: StartContext) => ctx.ops.capacity(ctx.owner, true);

function readRequest(
  ctx: StartContext,
  input: { goal: string; platform?: Platform },
) {
  // The included Linux worker only offers browsers. Never silently run a
  // native desktop task in one, even when the caller pinned a Linux profile.
  if (
    includedOwner(ctx.owner) &&
    (!input.platform || input.platform === "linux" || input.platform === "web")
  ) {
    const nativeLinux =
      /\b(?:native linux|linux native|linux (?:app|desktop|binary)|(?:app|aplicación) nativa (?:de |para )?linux)\b/i.test(
        input.goal,
      );
    requireThat(
      !nativeLinux &&
        !(input.platform === "linux" && readGoal(input.goal).needs.native),
      "INCLUDED_UNSUPPORTED",
    );
  }
  const read = readGoal(input.goal, input.platform);
  if (includedOwner(ctx.owner) && read.needs.native && !input.platform) {
    // A URL in a native goal is often an app link, not a web task.
    read.stages = read.stages.filter((s) => s.native);
    read.needs.platforms = read.stages.map((s) => s.platform);
    read.needs.why = read.stages.map((s) => s.why).join(" ");
  }
  return read;
}

export async function deviceList(ctx: StartContext) {
  await refresh(ctx);
  const devices = new Map<string, Record<string, unknown>>();
  const paid = paidOn(ctx);
  for (const p of inventory(ctx)) {
    for (const target of p.targets) {
      if (!target.capabilities.includes("screen")) continue;
      const price = quotePrice(p, target, duration(ctx));
      const capacity = p.availability?.(target);
      let availability = "available",
        note: string | null = null;
      const off = (why: string) => {
        availability = "off";
        note = why;
      };
      const tier = included(ctx);
      if (tier) {
        try {
          tier.check(ctx.owner, price.reservationCents ?? 0);
          if (
            !p.free &&
            !tier.approved(p.id, target, duration(ctx), price.reservationCents)
          )
            off("No confirmed provider price.");
        } catch (e) {
          off(
            e instanceof Fault
              ? includedHint(e.message)
              : "Cannot check device limits.",
          );
        }
      }
      if (stopped(ctx)) off("New bookings are stopped.");
      else if (!p.free && !paid) off("Paid devices are off on this server.");
      else if (byPlan(ctx, p.id)) {
        if (planLeft(ctx)! < 1) off("No minutes left in your plan.");
      } else if (!p.free && !p.personal && ctx.personalOnly)
        off("Shared devices are not open to you.");
      else if (price.reservationCents === null) off("No current price.");
      else if (capacity === "saturated") {
        availability = "busy";
        note = "In use.";
      } else if (capacity === "unavailable" || capacity === "unknown") {
        availability = "offline";
        note = "Not answering.";
      } else if (target.limits && !note) note = appNote;
      const { provider, ...device } = describe(p.id, target);
      if (devices.has(device.id)) continue;
      devices.set(device.id, {
        ...device,
        provider,
        availability,
        note,
        free: !!p.free,
        estimatedCents: price.estimatedCents,
        maxCents: price.reservationCents,
        capabilities:
          ctx.member && !p.personal
            ? target.capabilities.filter((c) => c !== "exec")
            : target.capabilities,
      });
    }
  }
  return {
    devices: [...devices.values()].sort(
      (a, b) => Number(b.free) - Number(a.free),
    ),
    connections: connections(ctx),
    policy: policyView(ctx),
    ...(planLeft(ctx) === undefined
      ? {}
      : { plan: ctx.ops.subscriptions!.status(digest(ctx.owner)) }),
  };
}

export async function deviceRoute(
  ctx: StartContext,
  input: Inputs["device_route"],
) {
  await refresh(ctx);
  const read = readRequest(ctx, input);
  const minutes = input.minutes ?? duration(ctx);
  // A named device is shown for the first stage it can do.
  const stage =
    (input.device &&
      read.stages.find(
        (s) =>
          eligible(ctx, (t) => fits(s.platform, t), minutes, input.device)
            .length,
      )) ||
    read.stages[0];
  const all = eligible(
    ctx,
    (t) => fits(stage.platform, t),
    minutes,
    input.device,
  );
  const tier = included(ctx);
  if (tier) requireThat(minutes <= tier.limits.maxMinutes, "INCLUDED_DURATION");
  const [first, ...rest] = stopped(ctx) ? [] : rank(all, paidOn(ctx));
  if (tier && first) tier.check(ctx.owner, first.cost);
  return {
    needs: read.needs,
    stages: read.stages,
    choice: first ? visible(ctx, entry(first)) : null,
    alternatives: rest.slice(0, 4).map((c) => visible(ctx, entry(c))),
    reason: first
      ? sentence(ctx, first, stage)
      : whyNot(ctx, stage, all, input.device).reason,
    approval:
      first && !covered(ctx, first) ? approvalFor(first, minutes) : null,
  };
}

function sessionState(l: Lease) {
  if (l.state === "ready") return "ready";
  if (l.state === "cleanup") return "stopping";
  if (l.state === "released") return "ended";
  return closed(l) ? "failed" : "starting";
}
export function session(task: Task, l: Lease) {
  const { provider: _, ...device } = describe(l.provider, l.target);
  return {
    task: task.id,
    lease: l.id,
    goal: task.goal,
    device,
    state: sessionState(l),
    reason: l.reason ?? "",
    startedAt: l.startedAt ?? 0,
    until: l.until,
    endedAt: l.releasedAt ?? null,
    free: !!l.free,
    estimatedCents: l.estimatedCents ?? 0,
    maxCents: l.reservationCents ?? 0,
    actualCents: l.actualCents ?? 0,
    capabilities: l.target.capabilities,
    control: "agent",
    replay: { state: l.replay ?? "none", id: null, mime: null },
    endReason: l.endReason ?? null,
  };
}

type Attempt = { device: string; outcome: string };
type Answer = {
  state: "ready" | "approval_required" | "unavailable" | "done";
  task: string;
  reason: string;
  session?: ReturnType<typeof session>;
  attempts?: Attempt[];
  approval?: ReturnType<typeof approvalFor>;
  choice?: ReturnType<typeof entry>;
  action?: string;
};

function load(ctx: StartContext, id: string) {
  const task = ctx.ops.db.get(ctx.owner, id);
  requireThat(task.start, "TASK_NOT_STARTED");
  return task as Task & { start: NonNullable<Task["start"]> };
}
function change(
  ctx: StartContext,
  id: string,
  edit: (start: NonNullable<Task["start"]>) => void,
) {
  const task = load(ctx, id);
  edit(task.start);
  ctx.ops.db.save(task);
}
const stageLeases = (task: ReturnType<typeof load>) =>
  task.leases.filter((l) =>
    l.key.startsWith(`${task.start.prefix}.${task.start.stage}.`),
  );

async function open(
  ctx: StartContext,
  task: ReturnType<typeof load>,
  l: Lease,
) {
  const wanted =
    task.start.open ??
    (l.target.browser ? { app: "huerta" as const } : undefined);
  if (!wanted || !l.target.capabilities.includes("input")) return true;
  try {
    await ctx.ops.call(
      ctx.owner,
      "device_act",
      {
        task: task.id,
        lease: l.id,
        action: wanted.url
          ? { type: "open-url", url: wanted.url }
          : { type: "launch", appId: wanted.app! },
      },
      ctx.member,
    );
    return true;
  } catch {
    // The device is up. What failed is the page or app: book nothing else.
    // The test app is already open on a new Linux browser.
    return !wanted.url;
  }
}

// Books the current stage of a started task, at most three tries.
async function bookStage(
  ctx: StartContext,
  id: string,
  { approval, ceiling }: { approval?: string; ceiling?: number | "free" },
): Promise<Answer> {
  await refresh(ctx);
  let task = load(ctx, id);
  const s = task.start;
  const stage = s.stages[s.stage] as Stage;
  const pin =
    s.device &&
    !s.failed.length &&
    eligible(ctx, (t) => fits(stage.platform, t), s.minutes, s.device).length
      ? s.device
      : undefined;
  if (s.device && !pin && !s.failed.length) {
    // The named device belongs to another stage, or cannot do the goal.
    const somewhere = s.stages.some(
      (other) =>
        eligible(
          ctx,
          (t) => fits(other.platform as Platform, t),
          s.minutes,
          s.device,
        ).length,
    );
    if (!somewhere)
      return {
        state: "unavailable",
        task: id,
        ...(includedOwner(ctx.owner) && { code: "INCLUDED_UNSUPPORTED" }),
        reason: `That device cannot do this. ${stage.why}`,
        attempts: [],
      };
  }
  const wanted = (t: Target) =>
    fits(stage.platform, t) &&
    (stage.platform !== "web" || !s.browser || t.browser === s.browser);
  const all = eligible(ctx, wanted, s.minutes, pin);

  // A ready free lease of this task that can do the stage comes first.
  const held = task.leases.at(-1);
  if (
    held?.state === "ready" &&
    held.free &&
    !held.recording &&
    !held.humanPaused &&
    held.until > Date.now() &&
    all.some(
      (c) =>
        c.provider.id === held.provider && targetMatches(c.target, held.target),
    )
  )
    return {
      state: "ready",
      task: id,
      reason: "Reusing the free device this task already holds.",
      session: session(task, held),
      attempts: [],
    };

  requireThat(!stopped(ctx), "BOOKINGS_STOPPED");
  let list = rank(all, paidOn(ctx)).filter((c) => !s.failed.includes(c.id));
  let approved: Candidate | undefined;
  if (approval !== undefined && paidOn(ctx) && !includedOwner(ctx.owner)) {
    requireThat(ctx.ops.policy, "APPROVAL_INVALID");
    const { binding } = ctx.ops.policy.peek(digest(ctx.owner), approval);
    approved = list.find((c) => c.offer.quoteId === binding.quoteId);
    if (approved) list = [approved, ...list.filter((c) => c !== approved)];
    else
      requireThat(
        s.stages
          .slice(s.stage + 1)
          .some((later) => fits(later.platform as Platform, binding.target)),
        "APPROVAL_MISMATCH",
      );
  }
  // Never a dearer class than what was chosen or approved.
  const limit = approved
    ? approved.free
      ? "free"
      : approved.cost
    : (ceiling ?? (list[0]?.free ? "free" : list[0]?.cost));
  list = list.filter(
    (c) => c === approved || c.free || (limit !== "free" && c.cost <= limit!),
  );
  const first = list[0];
  if (!first)
    return {
      state: "unavailable",
      task: id,
      ...(includedOwner(ctx.owner) && {
        code:
          pin && !all.length ? "INCLUDED_UNSUPPORTED" : "INCLUDED_UNAVAILABLE",
      }),
      ...whyNot(ctx, stage, all, pin),
      attempts: [],
    };
  if (first !== approved && !covered(ctx, first))
    return {
      state: "approval_required",
      task: id,
      approval: approvalFor(first, s.minutes),
      choice: visible(ctx, entry(first)),
      reason: sentence(ctx, first, stage),
    };

  const attempts: Attempt[] = [];
  for (const c of list) {
    if (attempts.length >= maxAttempts) break;
    if (c !== approved && !covered(ctx, c)) continue;
    task = load(ctx, id);
    const key = `${s.prefix}.${s.stage}.${stageLeases(task).length}`;
    const reason = sentence(ctx, c, stage);
    try {
      await ctx.ops.call(
        ctx.owner,
        "device_acquire",
        {
          task: id,
          key,
          minutes: s.minutes,
          expectedProvider: c.provider.id,
          ...(c.provider.id === "shiply-linux" && s.open
            ? { open: s.open }
            : {}),
          ...request(c.target),
          quoteId: c.offer.quoteId,
          ...(c.free ? {} : { maxCents: c.offer.reservationCents! }),
        },
        ctx.member,
        false,
        false,
        ctx.personalOnly,
        {
          reason,
          strict: true,
          paidOff: !paidOn(ctx),
          ...(c === approved ? { approval } : {}),
        },
      );
    } catch (e) {
      const code = e instanceof Fault ? e.message : "PROVIDER_FAILED";
      const lease = load(ctx, id).leases.find((l) => l.key === key);
      attempts.push({ device: c.id, outcome: code });
      if (!lease) {
        if (elsewhere.has(code)) continue;
        throw e;
      }
      // Only proof that nothing exists allows another device.
      if (lease.state === "unbooked") {
        if (refusals.has(code)) throw e;
        continue;
      }
      const halted =
        "The device may have started. Shiply is cleaning it up and books no other.";
      change(ctx, id, (start) => {
        start.halted = halted;
      });
      return { state: "unavailable", task: id, reason: halted, attempts };
    }
    task = load(ctx, id);
    const lease = task.leases.find((l) => l.key === key)!;
    attempts.push({ device: c.id, outcome: "ready" });
    const opened =
      lease.provider === "shiply-linux" || (await open(ctx, task, lease));
    task = load(ctx, id);
    return {
      state: "ready",
      task: id,
      reason: opened ? reason : reason + " The page did not open.",
      session: session(
        task,
        task.leases.find((l) => l.id === lease.id)!,
      ),
      attempts,
    };
  }
  return {
    state: "unavailable",
    task: id,
    ...(includedOwner(ctx.owner) && { code: "INCLUDED_UNAVAILABLE" }),
    reason: includedOwner(ctx.owner)
      ? "The included provider could not start this device. Try later or link your own compatible device."
      : `No device started. ${stage.why}`,
    attempts,
  };
}

// One run per key at a time, so two calls with one key never book twice.
const flights = new WeakMap<
  object,
  Map<string, { request: string; answer: Promise<Answer> }>
>();
function once(
  ctx: StartContext,
  name: string,
  fingerprint: string,
  run: () => Promise<Answer>,
) {
  let map = flights.get(ctx.ops.db);
  if (!map) flights.set(ctx.ops.db, (map = new Map()));
  const id = ctx.owner + "\n" + name;
  const running = map.get(id);
  if (running) {
    requireThat(running.request === fingerprint, "KEY_CONFLICT");
    return running.answer;
  }
  const answer = run().finally(() => map.delete(id));
  map.set(id, { request: fingerprint, answer });
  return answer;
}

export function deviceStart(ctx: StartContext, input: Inputs["device_start"]) {
  const { approval, key, ...wanted } = input;
  if (included(ctx))
    requireThat(
      (input.minutes ?? duration(ctx)) <= duration(ctx),
      "INCLUDED_DURATION",
    );
  const fingerprint = digest(JSON.stringify(wanted));
  return once(ctx, "start\n" + key, fingerprint, async () => {
    const known = ctx.ops.db.find(ctx.owner, key);
    if (known?.start) {
      requireThat(known.start.request === fingerprint, "KEY_CONFLICT");
      const task = load(ctx, known.id);
      const last = stageLeases(task).at(-1);
      const done = task.start.halted;
      // A device that was ready, or may exist, is never booked again.
      if (last && (last.lastActivityAt !== undefined || !closed(last)))
        return last.lastActivityAt !== undefined
          ? {
              state: "ready" as const,
              task: task.id,
              reason: last.reason ?? "",
              session: session(task, last),
              attempts: [],
            }
          : {
              state: "unavailable" as const,
              task: task.id,
              reason:
                done ?? "The last try is still being cleaned up. Try later.",
              attempts: [],
            };
      if (done)
        return {
          state: "unavailable" as const,
          task: task.id,
          reason: done,
          attempts: [],
        };
      return bookStage(ctx, task.id, { approval });
    }
    requireThat(!stopped(ctx), "BOOKINGS_STOPPED");
    const read = readRequest(ctx, input);
    const created = await ctx.ops.call(ctx.owner, "task_create", {
      goal: input.goal,
      key,
    });
    const id = (created as { task: string }).task;
    const task = ctx.ops.db.get(ctx.owner, id);
    requireThat(!task.leases.length, "KEY_CONFLICT");
    task.start = {
      request: fingerprint,
      prefix: "s." + digest(key).slice(0, 24),
      stages: read.stages,
      stage: 0,
      device: input.device,
      browser: input.browser,
      minutes: input.minutes ?? duration(ctx),
      open: input.open,
      failures: 0,
      failed: [],
      next: {},
    };
    ctx.ops.db.save(task);
    return bookStage(ctx, id, { approval });
  });
}

// Releases the current device. False when cleanup is not confirmed yet.
async function release(ctx: StartContext, task: Task) {
  for (const l of task.leases.filter((l) => !closed(l))) {
    const receipt = await ctx.ops.call(
      ctx.owner,
      "device_release",
      { task: task.id, lease: l.id },
      ctx.member,
    );
    if ((receipt as { state: string }).state !== "released") return false;
  }
  return true;
}

export function deviceNext(ctx: StartContext, input: Inputs["device_next"]) {
  const { task: id, key, outcome, approval } = input;
  return once(ctx, "next\n" + id, key + "\n" + outcome, async () => {
    let task = load(ctx, id);
    const seen = task.start.next[key];
    if (seen) requireThat(seen.outcome === outcome, "KEY_CONFLICT");
    if (seen?.answer) {
      const answer = seen.answer as Answer & { lease?: string };
      const l = task.leases.find((l) => l.id === answer.lease);
      const { lease: _, ...rest } = answer;
      return { ...rest, ...(l ? { session: session(task, l) } : {}) };
    }
    const keep = (answer: Answer) => {
      // An approval can still follow with the same key.
      if (answer.state === "approval_required") return answer;
      const { session: s, ...rest } = answer;
      change(ctx, id, (start) => {
        start.next[key] = {
          outcome,
          answer: { ...rest, ...(s ? { lease: s.lease } : {}) },
        };
      });
      return answer;
    };
    const say = (state: "done" | "unavailable", reason: string): Answer => ({
      state,
      task: id,
      reason,
      attempts: [],
    });
    let ceiling: number | "free" | undefined;
    if (!seen) {
      if (task.start.halted) return keep(say("unavailable", task.start.halted));
      const current = stageLeases(task).at(-1);
      requireThat(
        current && current.lastActivityAt !== undefined,
        "STAGE_NOT_STARTED",
      );
      const released = await release(ctx, task);
      const device = deviceId(current.provider, current.target);
      let halted: string | undefined;
      change(ctx, id, (start) => {
        if (outcome === "app_defect")
          halted = start.halted =
            "The app has a defect. No other device is booked.";
        else if (outcome === "passed") {
          if (start.stage + 1 >= start.stages.length)
            halted = start.halted = "All stages passed.";
          else {
            start.stage++;
            start.failures = 0;
            start.failed = [];
          }
        } else if (++start.failures > maxFailures)
          halted = start.halted =
            "Two other devices were already tried. Nothing more is booked.";
        else start.failed.push(device);
        start.next[key] = { outcome, answer: undefined };
      });
      if (halted)
        return keep(say(outcome === "passed" ? "done" : "unavailable", halted));
      if (!released)
        return say(
          "unavailable",
          "The last device is still being cleaned up. Call again with the same key.",
        );
    } else requireThat(await release(ctx, task), "CLEANUP_PENDING");
    task = load(ctx, id);
    if (outcome === "infrastructure") {
      const failed = stageLeases(task).at(-1);
      ceiling = !failed || failed.free ? "free" : failed.reservationCents!;
    }
    return keep(await bookStage(ctx, id, { approval, ceiling }));
  });
}

export async function sessionCall(
  ctx: StartContext,
  name: SessionCommand,
  raw: unknown,
): Promise<Record<string, unknown>> {
  const parsed = schemas[name].safeParse(raw);
  requireThat(parsed.success, "INVALID_INPUT");
  if (name === "device_list") return deviceList(ctx);
  if (name === "device_route")
    return deviceRoute(ctx, parsed.data as Inputs["device_route"]);
  return name === "device_start"
    ? deviceStart(ctx, parsed.data as Inputs["device_start"])
    : deviceNext(ctx, parsed.data as Inputs["device_next"]);
}

export const approvalRequest = z.strictObject({
  goal: z.string().min(1).max(512),
  device: z.string().min(1).max(200),
  minutes: z.int().min(1).max(15),
  quoteId: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/),
  maxCents: z.int().min(0).max(100_000),
});

// One person's yes to one booking. The caller checks who may give it.
export function approve(ctx: StartContext, raw: unknown) {
  const parsed = approvalRequest.safeParse(raw);
  requireThat(parsed.success, "INVALID_INPUT");
  const { device, minutes, quoteId, maxCents } = parsed.data;
  requireThat(ctx.ops.policy, "APPROVAL_INVALID");
  requireThat(!stopped(ctx), "BOOKINGS_STOPPED");
  requireThat(paidOn(ctx), "BOOKINGS_DISABLED");
  const match = eligible(ctx, () => true, minutes, device).find(
    (c) => c.offer.quoteId === quoteId && !c.offer.reason,
  );
  requireThat(match, "ROUTE_CHANGED");
  requireThat(!match.free, "APPROVAL_NOT_NEEDED");
  requireThat(match.cost <= maxCents, "MAX_COST_EXCEEDED");
  return ctx.ops.policy.approve(
    digest(ctx.owner),
    {
      quoteId,
      provider: match.provider.id,
      target: match.target,
      minutes,
    },
    maxCents,
  );
}
