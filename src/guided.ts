import { z } from "zod";
import {
  androidNeeds,
  Fault,
  kind,
  model,
  os,
  requireThat,
  validTargetModel,
  type Capability,
} from "./provider.js";
import { recoveryFromFailedOver, type FailoverRecovery } from "./recovery.js";
import type { Command } from "./schema.js";

const path = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_-]{0,80}\.(swift|txt|md|js|ts|json)$/);
const coordinate = z.int().min(0).max(16000);
const step = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("write"),
    path,
    text: z.string().min(1).max(8192),
  }),
  z.strictObject({ type: z.literal("read"), path }),
  z.strictObject({
    type: z.literal("checkpoint"),
    include: z.array(path).min(1).max(7),
  }),
  z.strictObject({ type: z.literal("tap"), x: coordinate, y: coordinate }),
  z.strictObject({
    type: z.literal("type"),
    text: z.string().min(1).max(2000),
  }),
  z.strictObject({
    type: z.literal("record"),
    state: z.enum(["start", "stop"]),
  }),
  z.strictObject({ type: z.literal("inspect") }),
  z.strictObject({ type: z.literal("screen") }),
]);

export const guidedSchema = z
  .strictObject({
    goal: z.string().min(1).max(512),
    key: z.string().regex(/^[a-zA-Z0-9_.-]{1,80}$/),
    os,
    kind,
    model: model.optional(),
    android: androidNeeds.optional(),
    expectedSeconds: z.int().min(1).max(900).optional(),
    minutes: z.int().min(1).max(15).default(5),
    maxCents: z.int().nonnegative().optional(),
    allowCharges: z.boolean().default(false),
    steps: z.array(step).min(1).max(8),
  })
  .refine(validTargetModel, { message: "Incompatible model", path: ["model"] })
  .refine(({ os, android }) => !android || os === "android", {
    message: "android needs require os android",
    path: ["android"],
  })
  .refine(
    ({ steps }) => {
      const recordings = steps.filter((s) => s.type === "record");
      if (
        recordings.length &&
        (recordings.length !== 2 ||
          recordings[0].state !== "start" ||
          recordings[1].state !== "stop")
      )
        return false;
      const written = new Set<string>();
      return steps.every((s, i) => {
        if (s.type === "write") written.add(s.path);
        if (s.type === "read") return written.has(s.path);
        if (s.type === "checkpoint")
          return (
            i === steps.length - 1 &&
            s.include.every((name) => written.has(name))
          );
        return true;
      });
    },
    {
      message:
        "Pair record start and stop once. Read only files written here and checkpoint them last",
      path: ["steps"],
    },
  );

type Call = (
  name: Extract<
    Command,
    | "device_plan"
    | "task_create"
    | "task_status"
    | "device_acquire"
    | "device_act"
    | "task_checkpoint"
    | "device_release"
  >,
  body: object,
) => Promise<Record<string, unknown>>;
type Input = z.infer<typeof guidedSchema>;
type Step = Input["steps"][number];
const capability: Record<Step["type"], Capability> = {
  read: "files",
  write: "files",
  checkpoint: "files",
  inspect: "inspect",
  screen: "screen",
  tap: "tap",
  type: "input",
  record: "record",
};

// The booking's own failover record wins. A receipt that only carries
// the decision is rebuilt from it, so neither path invents new detail.
function recoveryOf(
  receipt: Record<string, unknown>,
): FailoverRecovery | undefined {
  if (receipt.state === "unbooked" || receipt.state === "conflict")
    return undefined;
  const stored = receipt.recovery as FailoverRecovery | undefined;
  if (stored?.refused?.length && typeof stored.tookOver === "string")
    return stored;
  const decision = receipt.decision as
    { failedOver?: { provider: string; error: string }[] } | undefined;
  return (
    recoveryFromFailedOver(
      decision?.failedOver,
      receipt.provider,
      receipt.reservationCents,
    ) ?? undefined
  );
}
function recoveryIn(leases: unknown): FailoverRecovery | undefined {
  if (!Array.isArray(leases)) return undefined;
  for (const lease of leases.toReversed())
    if (lease && typeof lease === "object") {
      const recovery = recoveryOf(lease as Record<string, unknown>);
      if (recovery) return recovery;
    }
  return undefined;
}

// One coordinator owns the store. Operations locks individual calls only.
const running = new Set<string>();

async function release(call: Call, task: string, lease: string) {
  try {
    const receipt = await call("device_release", { task, lease });
    if (receipt.lease === lease && receipt.state === "released")
      return {
        lease,
        state: "released" as const,
        releasedAt: receipt.releasedAt,
      };
  } catch {
    // The call may have committed before its response was lost.
    try {
      const status = await call("task_status", { task });
      const receipt =
        status.task === task &&
        Array.isArray(status.leases) &&
        status.leases.find((l) => l.lease === lease);
      if (receipt?.state === "released")
        return {
          lease,
          state: "released" as const,
          releasedAt: receipt.releasedAt,
        };
    } catch {
      // Never report an unverified release.
    }
  }
  return { lease, state: "cleanup_pending" as const };
}

export async function guided(call: Call, input: Input) {
  const { os, kind, model, key, minutes, goal, steps } = input;
  const capabilities = [...new Set(steps.map((s) => capability[s.type]))];
  const target = {
    os,
    kind,
    model,
    capabilities,
    minutes,
    maxCents: input.maxCents,
    ...(input.android ? { android: input.android } : {}),
    ...(input.expectedSeconds
      ? { expectedSeconds: input.expectedSeconds }
      : {}),
  };
  const { offers, decision: planned } = await call("device_plan", target);
  const selected =
    Array.isArray(offers) && offers.find((o) => o.reason === null);
  if (!selected && Array.isArray(offers)) {
    if (offers.some((o) => o.reason === "shared spending limit"))
      throw new Fault("SPENDING_LIMIT_REACHED");
    if (offers.some((o) => o.reason === "reservation exceeds your cost limit"))
      throw new Fault("MAX_COST_EXCEEDED");
  }
  requireThat(
    selected && typeof selected.provider === "string",
    "UNSUPPORTED_TARGET",
  );
  const provider: string = selected.provider;
  requireThat(
    provider === "fixture" ||
      selected.free === true ||
      input.allowCharges === true,
    "CHARGES_NOT_ALLOWED",
  );

  const { task } = await call("task_create", { key, goal });
  requireThat(typeof task === "string", "NO_TASK");
  requireThat(!running.has(task), "BUSY");
  running.add(task);
  try {
    // Re-read under the lock. A concurrent retry can have a stale create response.
    // Every acquisition leaves a durable receipt before any action can start.
    const status = await call("task_status", { task });
    requireThat(
      status.task === task && Array.isArray(status.leases),
      "INVALID_STATUS",
    );
    if (status.leases.length || status.revision !== 0) {
      const recovery = recoveryIn(status.leases);
      return {
        task,
        state: "not_replayed" as const,
        results: [],
        ...(recovery ? { recovery } : {}),
      };
    }

    // With an approved cap the booking may move to another provider if the
    // first one refuses. Without one it stays pinned to the planned offer.
    const pinned = input.maxCents === undefined || !input.allowCharges;
    const booked = await call("device_acquire", {
      ...target,
      task,
      key,
      maxCents: input.maxCents ?? selected.reservationCents,
      ...(pinned
        ? { quoteId: selected.quoteId, expectedProvider: provider }
        : {}),
    });
    const { lease } = booked;
    requireThat(
      booked.state === "ready" && typeof lease === "string",
      "LEASE_NOT_READY",
    );
    const results: Record<string, unknown>[] = [];
    let error: string | undefined;
    try {
      requireThat(!pinned || booked.provider === provider, "ROUTE_CHANGED");
      for (const action of steps) {
        const { type } = action;
        if (type === "checkpoint") {
          const { revision, files } = await call("task_checkpoint", {
            task,
            lease,
            ifRevision: 0,
            include: action.include,
            next: "files",
          });
          requireThat(revision === 1 && files, "CHECKPOINT_FAILED");
          results.push({ type, revision, files });
        } else {
          const { text, base64 } = await call("device_act", {
            task,
            lease,
            action,
          });
          if (
            type === "screen" ||
            type === "read" ||
            (type === "record" && action.state === "stop")
          )
            requireThat(typeof base64 === "string" && base64.length, "NO_DATA");
          results.push({ type, text, base64 });
        }
      }
    } catch (e) {
      error = e instanceof Fault ? e.message : "OPERATION_FAILED";
    }
    const receipt = await release(call, task, lease);
    const recovery = recoveryOf(booked);
    const result = {
      task,
      lease,
      provider:
        typeof booked.provider === "string" ? booked.provider : provider,
      results,
      release: receipt,
      decision: booked.decision ?? planned ?? null,
      ...(recovery ? { recovery } : {}),
    };
    if (receipt.state !== "released")
      return {
        ...result,
        state: "cleanup_pending" as const,
        error: "CLEANUP_PENDING",
        stepError: error,
      };
    if (error !== undefined)
      return { ...result, state: "failed" as const, error };
    return { ...result, state: "completed" as const };
  } finally {
    running.delete(task);
  }
}
