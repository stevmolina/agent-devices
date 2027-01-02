import { includedOwner } from "./included.js";
import { z } from "zod";
import { billedTo } from "./spending.js";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { studio, studioFiles, readStudio, studioId } from "./studio.js";
import { appId, marker, readMarker } from "./marker.js";
import {
  Fault,
  BookingConflict,
  KeyRejected,
  NotCreated,
  Registry,
  needs,
  requireThat,
  type Target,
  type Action,
  type Provider,
} from "./provider.js";
import type { Plans } from "./plan.js";
import type { Policy } from "./policy.js";
import { ProviderHealth } from "./health.js";
import {
  decide,
  defaultRate,
  listedRate,
  masked,
  measuredPrice,
  opensWith,
  preflightSummary,
  type Decision,
  type Offer,
  type RoutingOptions,
} from "./routing.js";
import {
  buildFailoverRecovery,
  recoveryFromFailedOver,
  sanitizeRefusalError,
  type FailoverRecovery,
  type RefusalInput,
} from "./recovery.js";
import {
  isSessionCommand,
  schemas,
  type Command,
  type Inputs,
} from "./schema.js";
import {
  accountHash,
  closed,
  Store,
  digest,
  type Lease,
  type LeaseAlias,
  type Task,
} from "./store.js";

const base = { task: z.uuid(), lease: z.uuid() };
const linked = { ...base, session: z.uuid() };
const viewRequest = z.discriminatedUnion("op", [
  z.strictObject({
    ...base,
    op: z.literal("open"),
    role: z.enum(["watch", "control"]),
  }),
  z.strictObject({ ...linked, op: z.enum(["beat", "frame", "close", "take"]) }),
  z.strictObject({
    ...linked,
    op: z.literal("offer"),
    sdp: z.string().max(32000),
  }),
  z.strictObject({ ...linked, op: z.literal("resume"), epoch: z.uuid() }),
  z.strictObject({
    ...linked,
    op: z.literal("input"),
    epoch: z.uuid(),
    ticket: z.uuid(),
    action: z.unknown(),
  }),
]);

// What a booking carries beyond its public input.
export type Booking = {
  // One sentence for a person: why this device.
  reason?: string;
  approval?: string;
  // Paid devices need an approval or the person's own limit.
  strict?: boolean;
  // The shared switches are off, so nothing paid, not even an own account.
  paidOff?: boolean;
};
const freeLeases = 3;

// How long past its booking an own Mac is still looked for.
const unverifiedMs = 30 * 60_000;
// PNG from a cloud Mac. A linked computer may also send JPEG.
function imageSize(data?: Buffer) {
  if (!data || data.length < 24) return {};
  if (data.readUInt16BE(0) !== 0xffd8)
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  for (let i = 2; i + 9 < data.length && data[i] === 0xff;) {
    const marker = data[i + 1];
    if (marker >= 0xc0 && marker <= 0xc3)
      return {
        width: data.readUInt16BE(i + 7),
        height: data.readUInt16BE(i + 5),
      };
    i += 2 + data.readUInt16BE(i + 2);
  }
  return {};
}
// The failover record booked with the lease, rebuilt from its decision
// when only that survived. Nothing here adds provider detail.
function recoveryOf(l: Lease): { recovery: FailoverRecovery } | {} {
  // A refused lease took nothing over, whatever its decision recorded.
  if (l.state === "unbooked" || l.state === "conflict") return {};
  const stored = l.recovery;
  const recovery =
    stored ??
    recoveryFromFailedOver(
      l.decision?.failedOver,
      l.provider,
      l.reservationCents,
    );
  return recovery ? { recovery } : {};
}
function receipt(l: Lease, alias?: LeaseAlias) {
  const { id, provider, target, state, until, releasedAt } = l;
  return {
    // Lets a caller who lost the reply to exec-start poll its command.
    ...(l.command ? { job: l.command.job } : {}),
    lease: id,
    key: alias?.key ?? l.key,
    provider,
    target,
    state,
    until,
    releasedAt,
    quoteId: alias?.quoteId ?? l.quoteId,
    requestedQuoteId: alias ? alias.requestedQuoteId : l.requestedQuoteId,
    estimatedCents: alias ? 0 : l.estimatedCents,
    reservationCents: alias ? 0 : l.reservationCents,
    actualCents: alias ? undefined : l.actualCents,
    ...(alias ? { reused: true } : {}),
    ...(l.personal ? { personal: true } : {}),
    ...(l.releaseNote ? { releaseNote: l.releaseNote } : {}),
    ...(!alias && l.usedSeconds !== undefined
      ? { usedSeconds: l.usedSeconds }
      : {}),
    ...(!alias && l.measuredCents !== undefined
      ? { measuredCents: l.measuredCents }
      : {}),
    ...decisionOf(alias ?? l),
    ...(!alias && recoveryOf(l)),
  };
}
function decisionOf({ decision }: { decision?: Decision }) {
  return decision ? { decision } : {};
}
// The decision for a choice, compared with what could also have run the task
// had no provider or quote been named. It never changes a plan or a booking.
function explainChoice(
  plan: (options: RoutingOptions) => Offer[],
  offers: Offer[] | undefined,
  selected: Offer | undefined,
  options: RoutingOptions,
  member: boolean,
) {
  if (!selected) return null;
  try {
    const compared =
      offers && !options.quoteId && !options.expectedProvider
        ? offers
        : plan({
            ...options,
            quoteId: undefined,
            expectedProvider: undefined,
            allocation: undefined,
          });
    return decide(
      member ? compared.map(masked) : compared,
      member ? masked(selected) : selected,
      options,
    );
  } catch {
    return null;
  }
}
function status(t: Task) {
  return {
    task: t.id,
    goal: t.goal,
    revision: t.revision,
    next: t.next,
    files: t.files,
    observed: t.observed,
    leases: t.leases.map((l) => receipt(l)),
    inboxCalls: t.inbox.calls,
  };
}
function ready(l: Lease) {
  requireThat(l.state === "ready" && l.remote, "LEASE_NOT_READY");
  requireThat(Date.now() < l.until, "LEASE_EXPIRED");
  return l.remote;
}
function current(t: Task, id: string) {
  const l = t.leases.at(-1);
  requireThat(l && l.id === id, "STALE_LEASE");
  ready(l);
  return l;
}
function validateSource(name: string, data: Buffer | undefined) {
  requireThat(
    data && data.length > 0 && data.length <= 80 * 1024,
    "INVALID_FILE",
  );
  const text = data.toString();
  requireThat(
    Buffer.from(text).equals(data) &&
      !text.includes("\0") &&
      !/PRIVATE KEY|(?:api[_-]?key|password|secret|authorization|token)\s*["']?\s*[:=]|bearer\s+|gh[pousr]_|sk-(?:live|proj)|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.eyJ/i.test(
        text,
      ),
    "UNSAFE_FILE",
  );

  return data;
}
export class Operations {
  // Personal limits and the emergency stop. Set once at start.
  policy?: Policy;
  // Paid plans. Only with billing switched on.
  subscriptions?: Plans;
  health = new ProviderHealth();
  private viewers = new Map<
    string,
    {
      owner: string;
      allocation: string;
      lease: string;
      expires: number;
      control: boolean;
      epoch?: string;
    }
  >();
  private prune() {
    for (const [id, s] of this.viewers)
      if (s.expires <= Date.now()) this.viewers.delete(id);
  }
  private controller(lease: string) {
    this.prune();
    return [...this.viewers.values()].find((s) => s.lease === lease && s.epoch);
  }
  activePeers() {
    this.prune();
    return new Map([...this.viewers].map(([id, s]) => [id, s.allocation]));
  }
  get store() {
    return this.db;
  }
  controlled(lease: string) {
    return !!this.controller(lease);
  }
  // A frame for a viewer. It never counts as activity and takes no turn.
  async peek(owner: string, task: string, lease: string) {
    const t = this.db.get(owner, task);
    const l = current(t, lease);
    return (await this.act(t, l, { type: "screen" })).data;
  }
  // The pause of an app controller ends by itself at this time.
  pauseUntil(owner: string, task: string, lease: string, at: number) {
    const t = this.db.get(owner, task);
    const l = current(t, lease);
    l.resumeAt = at;
    this.db.save(t);
  }
  // The agent goes on after an app controller's control ran out.
  unpause(owner: string, task: string, lease: string) {
    const t = this.db.get(owner, task);
    const l = current(t, lease);
    requireThat(!this.controller(l.id), "BUSY");
    if (!l.humanPaused) return;
    requireThat(l.resumeAt, "DENIED");
    this.resume(l);
    this.db.save(t);
  }
  private resume(l: Lease) {
    delete l.humanPaused;
    delete l.resumeAt;
    // The agent gets the whole idle time again.
    if (l.free) l.lastActivityAt = Date.now();
  }
  private lapse(t: Task) {
    for (const l of t.leases)
      if (
        l.resumeAt &&
        l.resumeAt <= Date.now() &&
        !closed(l) &&
        !this.controller(l.id)
      ) {
        this.resume(l);
        this.db.save(t);
      }
  }
  // One video per lease, sent by the computer that ran it.
  async attachReplay(owner: string, task: string, lease: string, data: Buffer) {
    const deadline = Date.now() + this.turnMs;
    while (this.db.busy.has(task) && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 50));
    const t = this.db.get(owner, task);
    return this.lock(t, async () => {
      const l = t.leases.find((l) => l.id === lease);
      requireThat(l, "NOT_FOUND");
      requireThat(!l.replayId, "REPLAY_EXISTS");
      const id = this.db.saveReplay(owner, task, lease, data, "video/mp4");
      requireThat(id, "REPLAY_LIMIT");
      l.replayId = id;
      l.replay = "ready";
      this.db.save(t);
      return id;
    });
  }
  async view(owner: string, canControl: boolean, raw: unknown) {
    const q = viewRequest.parse(raw);
    const t = this.db.get(owner, q.task);
    const l = current(t, q.lease);
    const p = this.boundProvider(t, l);
    requireThat(
      ["macos", "android", "ios", "linux", "windows"].includes(l.target.os) &&
        l.target.capabilities.includes("screen"),
      "NO_SCREEN",
    );
    this.prune();
    if (q.op === "open") {
      requireThat(this.viewers.size < 64, "BUSY");
      const session = randomUUID();
      const control =
        canControl &&
        q.role === "control" &&
        l.target.capabilities.includes("tap");
      this.viewers.set(session, {
        owner,
        allocation: l.allocation,
        lease: l.id,
        expires: Math.min(Date.now() + 12000, l.until),
        control,
      });
      return {
        session,
        control,
        until: l.until,
        target: l.target,
        provider: p.id,
        rtc: !!p.connect,
        paused: !!l.humanPaused,
      };
    }
    const s = this.viewers.get(q.session);
    requireThat(
      s && s.owner === owner && s.lease === l.id && (!s.control || canControl),
      "DENIED",
    );
    if (q.op === "close") {
      this.viewers.delete(q.session);
      return {};
    }
    if (q.op === "beat") {
      s.expires = Math.min(l.until, Date.now() + 12000);
      return {
        held: !!this.controller(l.id),
        mine: !!s.epoch,
        paused: !!l.humanPaused,
      };
    }
    if (q.op === "offer") {
      requireThat(p.connect, "UNSUPPORTED_TARGET");
      const answer = await p.connect(ready(l), q.session, q.sdp);
      ready(current(this.db.get(owner, t.id), l.id));
      requireThat(this.activePeers().has(q.session), "DENIED");
      return { answer };
    }
    if (q.op === "frame") {
      requireThat(!p.connect, "UNSUPPORTED_TARGET");
      const { data } = await this.act(t, l, { type: "screen" });
      current(this.db.get(owner, t.id), l.id);
      requireThat(data && this.activePeers().has(q.session), "DENIED");
      return { image: data.toString("base64") };
    }
    requireThat(s.control, "DENIED");
    return this.lock(t, async () => {
      if (q.op === "take") {
        requireThat(!this.controller(l.id), "BUSY");
        l.humanPaused = true;
        delete l.resumeAt;
        this.db.save(t);
        s.epoch = randomUUID();
        return { epoch: s.epoch };
      }
      requireThat("epoch" in q && q.epoch === s.epoch && s.epoch, "DENIED");
      if (q.op === "resume") {
        this.resume(l);
        this.db.save(t);
        delete s.epoch;
        return {};
      }
      requireThat(q.op === "input", "DENIED");
      const { action } = schemas.device_act.parse({
        task: t.id,
        lease: l.id,
        action: q.action,
      });
      requireThat(
        action.type === "tap" ||
          action.type === "drag" ||
          action.type === "scroll" ||
          action.type === "type" ||
          action.type === "press-key",
        "DENIED",
      );
      if (p.interact) await p.interact(ready(l), q.session, q.ticket, action);
      else await this.act(t, l, action);
      return {};
    });
  }
  // Keeps the video of a released lease. Answers whether it was saved.
  onReplay?: (
    task: Task,
    lease: Lease,
    video: { data: Buffer; mime: "video/webm" | "video/mp4" },
  ) => unknown;
  constructor(
    readonly db: Store,
    private registry: (owner: string) => Registry,
    private catalog?:
      | Pick<Registry, "plan" | "providers" | "bookingsDisabled">
      | ((
          owner: string,
        ) => Pick<Registry, "plan" | "providers" | "bookingsDisabled">),
    private idleTimeoutMs = 180_000,
    private turnMs = 20_000,
  ) {}
  // A person with no registry (a revoked grant) has no free device either.
  hasFree(owner: string) {
    try {
      return this.registry(owner).hasFree(owner);
    } catch {
      return false;
    }
  }
  // The registry used to plan and list devices for this person.
  plans(
    owner: string,
  ): Pick<Registry, "plan" | "providers" | "bookingsDisabled"> &
    Partial<Pick<Registry, "typicalSeconds" | "refresh">> {
    return typeof this.catalog === "function"
      ? this.catalog(owner)
      : (this.catalog ?? this.registry(owner));
  }
  // Read-only recovery must work even when new bookings are disabled or
  // the last reservation exhausted the budget. Do not adopt a manual lease.
  priorRun(owner: string, input: Inputs["task_run"]) {
    const task = this.db.find(owner, input.key);
    if (!task) return;
    requireThat(task.goal === input.goal, "KEY_CONFLICT");
    if (!task.leases.length && !task.revision) return;
    // After a failover the last lease with the key is the one that counts.
    const lease = task.leases.findLast((l) => l.key === input.key);
    return {
      task: task.id,
      state: "not_replayed",
      results: [],
      priorLease: lease && receipt(lease),
      nextStep:
        "Check task_status for current leases and saved artifacts. Use device_release for a lease still awaiting cleanup.",
    };
  }
  async call<K extends Command>(
    owner: string,
    name: K,
    raw: unknown,
    member?: { budget?: object },
    freshOnly = false,
    studioView = false,
    personalOnly?: string,
    booking?: Booking,
  ) {
    requireThat(Object.hasOwn(schemas, name), "UNKNOWN_OPERATION");
    const input = schemas[name].safeParse(raw);
    requireThat(input.success, "INVALID_INPUT");
    const args = { ...input.data, operation: name } as {
      [K in Command]: Inputs[K] & { operation: K };
    }[Command];
    requireThat(
      args.operation !== "task_run" &&
        !isSessionCommand(args) &&
        args.operation !== "session_list" &&
        args.operation !== "session_get",
      "INVALID_OPERATION",
    );
    if ("goal" in args) {
      const previous = this.db.find(owner, args.key);
      if (previous) {
        requireThat(previous.goal === args.goal, "KEY_CONFLICT");
        return status(previous);
      }
      const task: Task = {
        id: randomUUID(),
        created: Date.now(),
        key: args.key,
        owner,
        goal: args.goal,
        revision: 0,
        files: {},
        next: "files",
        leases: [],
        inbox: { allowed: false, calls: 0, message: "A" },
      };
      this.db.save(task);
      return status(task);
    }
    if (
      args.operation === "device_plan" ||
      args.operation === "device_acquire" ||
      args.operation === "task_resume"
    ) {
      // Before the task is read and locked, so neither gains a wait.
      const checks = this.capacity(owner, args.operation === "device_plan");
      if (checks) await checks;
    }
    if (args.operation === "device_plan") {
      const { task, ...options } = args;
      const t = task ? this.db.get(owner, task) : undefined;
      const busy = t && this.db.busy.has(t.id);
      const outstanding = t?.leases.some((l) => !closed(l));
      const catalog = this.plans(owner);
      // A member may run commands only on their own Mac.
      const closedTo =
        personalOnly ??
        (member && args.capabilities.includes("exec") && this.hasPersonal(owner)
          ? "member action restricted"
          : undefined);
      const routing = {
        ...options,
        owner: member ? undefined : owner,
        actor: owner,
        reuse: t && !busy ? this.reusable(t, args.minutes ?? 5) : undefined,
        personalOnly: closedTo,
        typicalSeconds: catalog.typicalSeconds?.(args),
      };
      const planned = catalog.plan(args, routing);
      const offers = planned.map((offer) =>
        !offer.reason && (busy || (outstanding && !offer.reuseLease))
          ? {
              ...offer,
              reason: busy ? "task busy" : "lease outstanding",
              explanation: busy
                ? "The task is running an operation."
                : "Release the existing lease before booking a new device.",
            }
          : offer,
      );
      const selected = offers.find((offer) => !offer.reason) ?? null;
      // A reused device is compared with what a new booking would cost.
      const decision = explainChoice(
        (changed) => catalog.plan(args, changed),
        selected?.reuseLease ? planned : offers,
        selected ?? undefined,
        routing,
        !!member,
      );
      const shownOffers = member ? offers.map(masked) : offers;
      const shownSelected = selected && member ? masked(selected) : selected;
      return {
        offers,
        selected,
        decision,
        summary: preflightSummary(
          shownOffers,
          shownSelected,
          routing,
          decision,
        ),
      };
    }
    if (
      (args.operation === "device_act" ||
        args.operation === "device_release") &&
      this.db.get(owner, args.task).leases.at(-1)?.personal
    )
      await this.turn(args.task);
    const t = this.db.get(owner, args.task);
    if (args.operation === "task_status") return status(t);
    if ("revision" in args) {
      const data = this.db.read(t, args.revision, args.name);
      return { base64: data.toString("base64"), sha256: digest(data) };
    }
    return this.lock(t, async () => {
      // A manual booking can race the runner's status read. Never adopt, act
      // on or release that lease, including via the router's reuse path.
      if (freshOnly)
        requireThat(
          !t.leases.length && t.revision === 0,
          "TASK_ALREADY_STARTED",
        );
      if (
        args.operation === "device_acquire" ||
        args.operation === "task_resume"
      )
        return this.book(t, args, member, personalOnly, booking);
      requireThat("lease" in args, "INVALID_INPUT");
      if (args.operation === "device_release") {
        const l = t.leases.find((l) => l.id === args.lease);
        requireThat(l, "NOT_FOUND");
        return this.release(
          t,
          l,
          l.state === "checking" || l.state === "pending"
            ? "cancelled"
            : "released",
        );
      }
      this.lapse(t);
      const l = current(t, args.lease);
      requireThat(
        !l.humanPaused ||
          (studioView && "action" in args && args.action.type === "screen"),
        "HUMAN_CONTROL",
      );
      if (member)
        requireThat(
          !l.privateOwner && !this.boundProvider(t, l).privateOwner,
          "MEMBER_ACTION_RESTRICTED",
        );
      if ("action" in args) {
        const a = args.action;
        const own = this.ownMac(t, l);
        // Moving files by path and background commands are only for a Mac on
        // the person's own account.
        if (
          a.type === "upload" ||
          a.type === "download" ||
          a.type === "exec-start" ||
          a.type === "exec-status"
        )
          requireThat(own, "UNSUPPORTED_ACTION");
        if (member && !own) {
          requireThat(
            a.type !== "exec" && (a.type !== "install-url" || l.plan === true),
            "MEMBER_ACTION_RESTRICTED",
          );
          if (a.type === "write") validateSource(a.path, Buffer.from(a.text));
        }
        // Passive dashboard polling must never reset idle cleanup.
        if (studioView && a.type === "screen") {
          const result = await this.act(t, l, a);
          return { base64: result.data?.toString("base64") };
        }
        return this.withActivity(t, l, async () => {
          if (a.type === "poster-png") {
            requireThat(
              t.next === "done" &&
                l.target.os === "ios" &&
                l.target.kind === "simulator" &&
                l.id === t.verifiedStudioLease,
              "NO_STUDIO",
            );
          }
          if (a.type === "studio") {
            for (const [path, data] of studio(a.word))
              await this.act(t, l, { type: "write", path, data });
            return { text: studioFiles.join(", ") };
          }
          if (a.type === "record") {
            requireThat(
              l.target.capabilities.includes("record"),
              "UNSUPPORTED_ACTION",
            );
            if (l.target.os === "android") {
              // Android IDs cannot be reused. Persist the attempt first.
              // Only a confirmed start suppresses idle cleanup, even if the
              // start or stop reply is lost.
              if (a.state === "start")
                requireThat(
                  l.recording === undefined,
                  "RECORDING_ALREADY_ATTEMPTED",
                );
              else requireThat(l.recording !== undefined, "NO_RECORDING");
              l.recording = false;
              this.db.save(t);
            } else if (a.state === "start") {
              l.recording = true;
              this.db.save(t);
            }
          }
          // One at a time, or the sweeper would lose track of the first.
          if (a.type === "exec-start" && l.command)
            requireThat(!(await this.commandRunning(t, l)), "COMMAND_RUNNING");
          let started: string | undefined;
          if (a.type === "exec-start") {
            // Saved before it is sent. A lost reply or a restart must not
            // leave a running command that the sweeper does not know about.
            // A minute more, for the Mac to stop it and write its exit code.
            started = randomUUID();
            const until = Date.now() + ((a.minutes ?? 3) + 1) * 60_000;
            l.command = { job: started, until };
            this.db.save(t);
          }
          const result = await this.act(
            t,
            l,
            a.type === "marker"
              ? { type: "write", path: "main.swift", data: marker(a.word) }
              : a.type === "write"
                ? { type: "write", path: a.path, data: Buffer.from(a.text) }
                : a.type === "upload"
                  ? {
                      type: "upload",
                      path: a.path,
                      data: Buffer.from(a.base64, "base64"),
                      append: a.append,
                    }
                  : a.type === "exec-start"
                    ? { ...a, job: started! }
                    : a,
          );
          if (
            a.type === "exec-status" &&
            result.exitCode !== undefined &&
            l.command?.job === a.job
          ) {
            delete l.command;
            this.db.save(t);
          }
          if (
            a.type === "record" &&
            (a.state === "stop" || l.target.os === "android")
          ) {
            l.recording = a.state === "start";
            this.db.save(t);
          }
          return {
            text: result.text,
            exitCode: result.exitCode,
            job: result.job,
            base64: result.data?.toString("base64"),
            // A tap on their own Mac uses these pixels.
            ...(own && a.type === "screen" ? imageSize(result.data) : {}),
          };
        });
      }
      if ("include" in args) {
        return this.withActivity(t, l, async () => {
          requireThat(args.ifRevision === t.revision, "STALE_REVISION");
          requireThat(
            args.next === "files" ||
              (args.include.length === 1 && args.include[0] === "main.swift") ||
              (args.include.length === studioFiles.length &&
                studioFiles.every((name) => args.include.includes(name))),
            "INVALID_RECIPE",
          );
          const files = new Map<string, Buffer>();
          for (const path of new Set(args.include)) {
            const { data } = await this.act(t, l, { type: "read", path });
            files.set(path, validateSource(path, data));
          }
          t.word =
            args.next === "build-ios"
              ? files.has("main.swift")
                ? readMarker(files.get("main.swift")!)
                : readStudio(files)
              : undefined;
          t.next = args.next;
          t.observed = undefined;
          this.db.save(t, files);
          return status(t);
        });
      }
      requireThat(!member && name === "inbox_read", "INVALID_INPUT");
      if (!t.inbox.allowed) return { decision: "DENIED", calls: t.inbox.calls };
      t.inbox.calls++;
      this.db.save(t);
      return { decision: "OK", calls: t.inbox.calls, message: t.inbox.message };
    });
  }
  // Harness-only owner control. Never registered as an agent operation.
  syntheticInbox(
    owner: string,
    task: string,
    allowed: boolean,
    message: "A" | "B",
  ) {
    const t = this.db.get(owner, task);
    requireThat(!this.db.busy.has(task), "BUSY");
    t.inbox = { ...t.inbox, allowed, message };
    this.db.save(t);
  }
  // On a person's own Mac the live view and the agent take turns for a while
  // instead of refusing each other. Read the task after this, never before.
  private async turn(task: string) {
    const line = this.db.turns.get(task) ?? [];
    requireThat(line.length < 8, "BUSY");
    this.db.turns.set(task, line);
    const me = Symbol();
    line.push(me);
    const deadline = Date.now() + this.turnMs;
    try {
      while (
        (line[0] !== me || this.db.busy.has(task)) &&
        Date.now() < deadline
      )
        await new Promise((r) => setTimeout(r, 50));
    } finally {
      line.splice(line.indexOf(me), 1);
      if (!line.length) this.db.turns.delete(task);
    }
  }
  capacity(owner: string, planning: boolean) {
    try {
      const source = planning ? this.plans(owner) : this.registry(owner);
      return source.refresh?.();
    } catch {
      // Whoever has no registry is refused where the registry is used.
      return undefined;
    }
  }
  private async lock<R>(t: Task, run: () => Promise<R>) {
    requireThat(!this.db.busy.has(t.id), "BUSY");
    this.db.busy.add(t.id);
    try {
      return await run();
    } finally {
      this.db.busy.delete(t.id);
    }
  }
  private boundProvider(t: Task, l: Lease, cleanup = false) {
    const provider = this.registry(t.owner).get(l.provider);
    requireThat(
      cleanup || !provider.allows || provider.allows(t.owner),
      "PROVIDER_UNAVAILABLE",
    );
    requireThat(l.accountTag === provider.accountTag, "ACCOUNT_CHANGED");
    requireThat(!!l.personal === !!provider.personal, "ACCOUNT_CHANGED");
    if (!cleanup)
      requireThat(
        (provider.privateOwner === undefined ||
          provider.privateOwner === t.owner) &&
          (l.privateOwner === undefined ||
            l.privateOwner === provider.privateOwner),
        "ACCOUNT_CHANGED",
      );
    return provider;
  }
  // The person's own connected Mac. Both the lease and the provider that
  // serves it must say so, so a shared lease can never pass.
  private ownMac(t: Task, l: Lease) {
    return l.personal === true && this.boundProvider(t, l).personal === true;
  }
  private hasProvider(t: Task, l: Lease) {
    try {
      return !!this.registry(t.owner).get(l.provider);
    } catch {
      return false;
    }
  }
  // A registry that cannot be built (a revoked grant) has no own Mac either.
  private hasPersonal(owner: string) {
    try {
      return this.registry(owner).hasPersonal;
    } catch {
      return false;
    }
  }
  private async act(t: Task, l: Lease, a: Action) {
    requireThat(l.target.capabilities.includes(needs(a)), "UNSUPPORTED_ACTION");
    const result = await this.boundProvider(t, l).act(ready(l), a);
    ready(l);
    return result;
  }
  private touch(t: Task, l: Lease) {
    const saved = this.db.get(t.owner, t.id);
    const currentLease = saved.leases.at(-1);
    if (currentLease?.id === l.id && currentLease.state === "ready") {
      currentLease.lastActivityAt = Date.now();
      this.db.save(saved);
    }
  }
  private async withActivity<R>(t: Task, l: Lease, run: () => Promise<R>) {
    const result = await run().catch((e) => {
      // A slow transfer is not idle time. Keep the Mac for the retry in parts.
      if (e instanceof Fault && e.message === "TRANSFER_TIMEOUT")
        this.touch(t, l);
      throw e;
    });
    this.touch(t, l);
    return result;
  }
  private reusable(t: Task, minutes: number) {
    const l = t.leases.at(-1);
    if (
      l?.state === "ready" &&
      l.remote &&
      !l.recording &&
      !("humanPaused" in l && l.humanPaused) &&
      !this.hasViewer(l) &&
      l.until - Date.now() >= minutes * 60_000
    )
      return {
        provider: l.provider,
        target: l.target,
        accountTag: l.accountTag,
        privateOwner: l.privateOwner,
        lease: l.id,
      };
  }
  private async book(
    t: Task,
    input: Inputs["device_acquire"] | Inputs["task_resume"],
    member?: { budget?: object },
    personalOnly?: string,
    booking: Booking = {},
  ) {
    // A member may run commands only on their own Mac, so such a request
    // closes every shared offer instead of failing outright.
    if (
      member &&
      "capabilities" in input &&
      input.capabilities.includes("exec")
    ) {
      requireThat(this.hasPersonal(t.owner), "MEMBER_ACTION_RESTRICTED");
      personalOnly ??= "member action restricted";
    }
    const fingerprint = digest(JSON.stringify(input));
    // Newest first: after a failover several leases share the key.
    for (const l of t.leases.toReversed()) {
      if (l.key === input.key) {
        requireThat(l.fingerprint === fingerprint, "KEY_CONFLICT");
        return receipt(l);
      }
      const alias = l.aliases?.find((alias) => alias.key === input.key);
      if (alias) {
        requireThat(alias.fingerprint === fingerprint, "KEY_CONFLICT");
        return receipt(l, alias);
      }
    }
    // Retries above still answer. Nothing new is booked while stopped.
    requireThat(!this.policy?.stopped(), "BOOKINGS_STOPPED");
    const reuse =
      "ifRevision" in input ? undefined : this.reusable(t, input.minutes);
    const outstanding = t.leases.some((l) => !closed(l));
    requireThat(!outstanding || reuse, "LEASE_OUTSTANDING");
    let request: Target;
    const files = new Map<string, Buffer>();
    if ("ifRevision" in input) {
      requireThat(t.revision === input.ifRevision, "STALE_REVISION");
      requireThat(t.next !== "done", "ALREADY_COMPLETE");
      for (const path of Object.keys(t.files))
        files.set(path, this.db.read(t, t.revision, path));
      if (t.next === "files") {
        requireThat(input.destination, "DESTINATION_REQUIRED");
        request = { ...input.destination, capabilities: ["files"] };
      } else if (t.next === "build-ios") {
        requireThat(!input.destination, "FIXED_RECIPE_TARGET");
        request = { os: "macos", kind: "sandbox", capabilities: ["build-ios"] };
      } else {
        const destination = input.destination;
        requireThat(
          !destination ||
            (destination.os === "ios" &&
              destination.kind === "simulator" &&
              (destination.model === undefined ||
                destination.model === "iphone" ||
                destination.model === "ipad")),
          "FIXED_RECIPE_TARGET",
        );
        request = {
          os: "ios",
          kind: "simulator",
          model: destination?.model,
          capabilities: ["install", "inspect", "screen"],
        };
      }
    } else request = input;
    const registry = this.registry(t.owner);
    if (registry.bookingsDisabled) {
      // Shared bookings are off, but the person's own account still works.
      requireThat(
        registry.hasPersonal || registry.hasFree(t.owner),
        "BOOKINGS_DISABLED",
      );
      personalOnly ??= "shared bookings are disabled";
    }
    const failed: NonNullable<Decision["failedOver"]> = [];
    const refused: RefusalInput[] = [];
    // Another provider is tried only when the caller named none.
    const movable =
      !input.expectedProvider && !input.quoteId && !registry.routeFor(request);
    let cap = input.maxCents;
    let first: { error: unknown; adapter: Provider } | undefined;
    for (;;) {
      const allocation = randomUUID();
      const options = {
        owner: member ? undefined : t.owner,
        actor: t.owner,
        minutes: input.minutes,
        strategy: input.strategy,
        expectedProvider: input.expectedProvider,
        maxCents: cap,
        idleSeconds: input.idleSeconds,
        quoteId: input.quoteId,
        expectedSeconds: input.expectedSeconds,
        typicalSeconds: registry.typicalSeconds(request),
        exclude: failed.map((f) => f.provider),
        reuse,
        allocation: outstanding ? undefined : allocation,
        personalOnly,
      };
      let selected: Offer;
      let adapter: Provider;
      try {
        selected = registry.select(request, options);
        if (!selected.reuseLease) {
          requireThat(!outstanding, "LEASE_OUTSTANDING");
          adapter = registry.get(selected.provider);
          // Whoever pays for the first choice pays for the next one, and a
          // free device never moves on to a paid one.
          requireThat(
            !first ||
              (!!adapter.personal === !!first.adapter.personal &&
                !!adapter.free === !!first.adapter.free &&
                adapter.privateOwner === first.adapter.privateOwner),
            "ROUTE_CHANGED",
          );
          requireThat(
            adapter.free ||
              (!booking.paidOff &&
                !(booking.strict && registry.bookingsDisabled)),
            "BOOKINGS_DISABLED",
          );
          if (includedOwner(t.owner)) {
            const tier = this.db.included;
            requireThat(tier && !tier.limits.stopped, "INCLUDED_DISABLED");
            requireThat(
              input.minutes <= tier.limits.maxMinutes,
              "INCLUDED_DURATION",
            );
            requireThat(
              member && !adapter.personal && !adapter.privateOwner,
              "INCLUDED_UNAVAILABLE",
            );
            if (!adapter.free) {
              this.memberBooking(t, input, member, adapter, selected);
              requireThat(
                tier.approved(
                  adapter.id,
                  selected.target,
                  input.minutes,
                  selected.reservationCents,
                ),
                "INCLUDED_UNAVAILABLE",
              );
            }
          } else if (adapter.free) this.freeSlot(t.owner);
          else {
            if (member) this.memberBooking(t, input, member, adapter, selected);
            // Atomic, and before anything can be created.
            if (opensWith(personalOnly, adapter.id)) {
              requireThat(this.subscriptions, "PLAN_REQUIRED");
              this.subscriptions.reserve(
                digest(t.owner),
                allocation,
                input.minutes,
              );
            } else this.reserve(t.owner, allocation, input, selected, booking);
          }
        }
      } catch (e) {
        throw first ? first.error : e;
      }
      const decision = explainChoice(
        (changed) => registry.plan(request, changed),
        undefined,
        selected,
        options,
        !!member,
      );
      if (selected.reuseLease) {
        const l = current(t, selected.reuseLease);
        const provider = this.boundProvider(t, l);
        // A lease on the person's own account is outside the shared ledger.
        if (member && !provider.free && !(l.personal && provider.personal))
          requireThat(
            !provider.privateOwner && billedTo(provider, member.budget),
            "BUDGET_UNAVAILABLE",
          );
        requireThat(this.reusable(t, input.minutes), "LEASE_OUTSTANDING");
        const alias = {
          key: input.key,
          fingerprint,
          quoteId: selected.quoteId,
          requestedQuoteId: input.quoteId,
          ...decisionOf({ decision: decision ?? undefined }),
        };
        (l.aliases ??= []).push(alias);
        l.lastActivityAt = Date.now();
        this.db.save(t);
        return receipt(l, alias);
      }
      const attempt: {
        refused: boolean;
        dispatched: boolean;
        safety?: RefusalInput["safety"];
      } = { refused: false, dispatched: false };
      try {
        const recovery = buildFailoverRecovery(
          refused,
          selected.provider,
          selected.reservationCents,
        );
        return await this.create(
          t,
          request,
          options,
          input,
          member,
          selected,
          adapter!,
          allocation,
          fingerprint,
          files,
          decision && failed.length
            ? { ...decision, failedOver: [...failed] }
            : decision,
          attempt,
          booking,
          recovery,
        );
      } catch (e) {
        if (!movable || !attempt.refused) throw e;
        // The ledger keeps what was dispatched, so the cap covers the sum.
        if (cap !== undefined && attempt.dispatched)
          cap -= selected.reservationCents!;
        first ??= { error: e, adapter: adapter! };
        const safety = attempt.safety ?? "proven_no_creation";
        const error = sanitizeRefusalError(e, safety);
        failed.push({ provider: selected.provider, error });
        refused.push({
          provider: selected.provider,
          error,
          safety,
          dispatched: attempt.dispatched,
          reservationCents: attempt.dispatched ? selected.reservationCents : 0,
        });
        t = this.db.get(t.owner, t.id);
      }
    }
  }
  private freeSlot(owner: string) {
    const mine = this.db
      .active()
      .filter((o) => accountHash(o.owner) === accountHash(owner))
      .flatMap((o) => o.leases)
      .filter((l) => l.free && !closed(l));
    requireThat(mine.length < freeLeases, "FREE_LEASE_LIMIT");
  }
  // Nothing was created, so neither the limit nor the plan pays for it.
  private refund(allocation: string) {
    this.policy?.refund(allocation);
    this.subscriptions?.settle(allocation, 0);
  }
  private reserve(
    owner: string,
    allocation: string,
    input: { minutes: number },
    { provider, target, quoteId, reservationCents }: Offer,
    booking: Booking,
  ) {
    requireThat(this.policy || !booking.strict, "SPENDING_APPROVAL_REQUIRED");
    this.policy?.reserve(digest(owner), allocation, reservationCents ?? 0, {
      strict: booking.strict,
      approval: booking.approval,
      binding: { quoteId, provider, target, minutes: input.minutes },
    });
  }
  // Checked again for every provider a booking is tried on.
  private memberBooking(
    t: Task,
    input: Inputs["device_acquire"] | Inputs["task_resume"],
    member: { budget?: object },
    adapter: Provider,
    { reservationCents }: Offer,
  ) {
    // A new paid member booking needs a caller-approved ceiling. Retries
    // and zero-cost lease reuse above do not create a new reservation.
    requireThat(input.maxCents !== undefined, "COST_CAP_REQUIRED");
    if (!adapter.personal)
      requireThat(billedTo(adapter, member.budget), "BUDGET_UNAVAILABLE");
    requireThat(
      !adapter.privateOwner && reservationCents && reservationCents > 0,
      "UNKNOWN_PRICE",
    );
    // The single writer persists checking before the first await, including
    // while provider preflight is in progress. Uncertain cleanup holds the slot.
    // Only shared leases count: a Mac on their own account has its own limits.
    if (!adapter.personal)
      requireThat(
        !this.db
          .active()
          .some(
            (other) =>
              accountHash(other.owner) === accountHash(t.owner) &&
              other.leases.some((x) => !closed(x) && !x.personal && !x.free),
          ),
        "MEMBER_LEASE_OUTSTANDING",
      );
  }
  private async create(
    t: Task,
    request: Target,
    options: RoutingOptions,
    input: Inputs["device_acquire"] | Inputs["task_resume"],
    member: { budget?: object } | undefined,
    selected: Offer,
    adapter: Provider,
    allocation: string,
    fingerprint: string,
    files: Map<string, Buffer>,
    decision: Decision | null,
    attempt: {
      refused: boolean;
      dispatched: boolean;
      safety?: RefusalInput["safety"];
    },
    booking: Booking,
    recovery?: FailoverRecovery | null,
  ) {
    const { provider, target, quoteId, estimatedCents, reservationCents } =
      selected;
    requireThat(
      !adapter.allows || adapter.allows(t.owner),
      "PROVIDER_UNAVAILABLE",
    );
    const open = "open" in input ? input.open : undefined;
    let rate: Lease["rate"];
    try {
      rate = listedRate(adapter, target);
    } catch {
      // Only used to price the finished lease.
    }
    const filmed = !!adapter.replay && (adapter.replays?.(target) ?? true);
    const l: Lease = {
      id: randomUUID(),
      fingerprint,
      key: input.key,
      provider,
      target:
        member && !adapter.free && !adapter.personal
          ? {
              ...target,
              capabilities: target.capabilities.filter((c) => c !== "exec"),
            }
          : target,
      until: Date.now() + input.minutes * 60000,
      state: adapter.accountTag ? "checking" : "pending",
      allocation,
      accountTag: adapter.accountTag,
      privateOwner: adapter.privateOwner,
      ...(adapter.personal ? { personal: true as const } : {}),
      ...(adapter.free ? { free: true as const } : {}),
      ...(opensWith(options.personalOnly, provider)
        ? { plan: true as const }
        : {}),
      ...(adapter.label?.(target) ? { label: adapter.label(target) } : {}),
      quoteId,
      requestedQuoteId: input.quoteId,
      estimatedCents,
      reservationCents,
      startedAt: Date.now(),
      ...(booking.reason ? { reason: booking.reason } : {}),
      requestedKind: request.kind,
      ...(rate ? { rate } : {}),
      ...decisionOf({ decision: decision ?? undefined }),
      ...(open ? { open } : {}),
      ...(filmed ? { replay: "recording" as const } : {}),
    };
    if (recovery) l.recovery = recovery;
    t.leases.push(l);
    this.db.save(t);
    const started = Date.now();
    let startupObserved = false;
    let dispatchFailed = false;
    let dispatchFailure: unknown;
    const observe = (success: boolean) => {
      startupObserved = true;
      try {
        adapter.observe?.(target, Date.now() - started, success);
      } catch {
        // A telemetry failure must not change the outcome of an allocation.
      }
    };
    let created = false;
    const validateDispatch = () => {
      attempt.dispatched = true;
      try {
        requireThat(Date.now() < l.until, "LEASE_EXPIRED");
        requireThat(!this.policy?.stopped(), "BOOKINGS_STOPPED");
        if (includedOwner(t.owner) && !adapter.free)
          requireThat(
            this.db.included?.approved(
              provider,
              target,
              input.minutes,
              reservationCents,
            ),
            "INCLUDED_UNAVAILABLE",
          );
        this.boundProvider(t, l);
        const fresh = this.registry(t.owner).select(request, {
          ...options,
          quoteId,
        });
        requireThat(
          fresh.provider === provider &&
            !fresh.reuseLease &&
            fresh.quoteId === quoteId,
          "ROUTE_CHANGED",
        );
      } catch (e) {
        dispatchFailed = true;
        dispatchFailure = e;
        throw e;
      }
    };
    try {
      l.remote = await adapter.acquire({
        target: l.target,
        key: l.allocation,
        reservationCents: reservationCents ?? undefined,
        validateDispatch,
        dispatch: () => {
          if (!adapter.metered) validateDispatch();
          attempt.dispatched = true;
          l.state = "pending";
          this.db.save(t);
        },
        minutes: input.minutes,
        ...(l.open ? { open: l.open } : {}),
      });
      requireThat(l.remote, "UNKNOWN_ALLOCATION");
      created = true;
      // A crash during restore must trigger cleanup, never replay a half-finished action.
      l.state = "cleanup";
      this.db.save(t);
      l.state = "ready";
      l.lastActivityAt = Date.now();
      l.readyAt = l.lastActivityAt;
      l.startupMs = l.readyAt - started;
      ready(l);
      l.startedAt = Date.now();
      // A linked computer sends its video later.
      l.replay = filmed || provider === "host" ? "recording" : "none";
      observe(true);
      this.health.worked(this.healthScope(t.owner, adapter));
      if ("ifRevision" in input) {
        await this.restore(t, l, files);
        this.touch(t, l);
      } else this.db.save(t);
      return receipt(l);
    } catch (e) {
      // Reload the last committed revision. Never publish in-memory changes after a failed commit.
      const saved = this.db.get(t.owner, t.id);
      const lease = saved.leases.at(-1)!;
      // This lease did not take over, so it keeps no failover record.
      delete lease.recovery;
      if (!dispatchFailed || e !== dispatchFailure)
        this.health.failed(this.healthScope(t.owner, adapter), e);
      // Proof that nothing exists: the provider says so, or it failed before
      // it ever asked to dispatch. Our own refusals are neither.
      const preflight =
        lease.state === "checking" &&
        !attempt.dispatched &&
        !(e instanceof BookingConflict) &&
        !(e instanceof Fault && e.message === "BOOKINGS_DISABLED");
      attempt.refused = !created && (e instanceof NotCreated || preflight);
      if (attempt.refused)
        attempt.safety = e instanceof NotCreated ? "not_created" : "preflight";
      if (attempt.refused) observe(false);
      // The provider says it created nothing, so there is nothing to clean up.
      if (e instanceof NotCreated) {
        lease.state = "unbooked";
        lease.endReason = "failed";
        lease.endedAt = Date.now();
        if (lease.replay) lease.replay = "none";
        this.db.save(saved);
        this.refund(allocation);
        throw e;
      }
      if (
        e instanceof BookingConflict ||
        lease.state === "checking" ||
        (dispatchFailed && e === dispatchFailure)
      ) {
        lease.state = e instanceof BookingConflict ? "conflict" : "unbooked";
        lease.endReason = "failed";
        lease.endedAt = Date.now();
        this.db.save(saved);
        if (lease.state === "unbooked") this.refund(allocation);
        if (lease.state === "unbooked" && e instanceof Fault) throw e;
        throw new Fault(
          lease.state === "conflict" ? "BOOKING_CONFLICT" : "PREFLIGHT_FAILED",
        );
      }
      if (!startupObserved) observe(false);
      lease.remote ||= l.remote;
      await this.release(saved, lease, "failed");
      if (lease.state !== "released")
        throw new Fault(
          lease.remote ? "CLEANUP_PENDING" : "UNKNOWN_ALLOCATION",
        );
      throw e instanceof Fault ? e : new Fault("PROVIDER_FAILED");
    }
  }
  // A person's own key fails for that person only.
  healthScope(owner: string, p: { id: string; personal?: boolean }) {
    return p.personal ? p.id + ":" + accountHash(owner) : p.id;
  }
  private async restore(t: Task, l: Lease, files: Map<string, Buffer>) {
    if (t.next === "files") {
      for (const [path, data] of files) {
        await this.act(t, l, { type: "write", path, data });
        requireThat(
          (await this.act(t, l, { type: "read", path })).data?.equals(data),
          "RESTORE_MISMATCH",
        );
      }
      this.db.save(t);
    } else if (t.next === "build-ios") {
      const seed = files.get("Seed.swift");
      const source = files.get(seed ? "Offset.swift" : "main.swift")!;
      requireThat(
        (seed ? readStudio(files) : readMarker(source)) === t.word,
        "INTEGRITY_FAILURE",
      );
      const { data } = await this.act(t, l, {
        type: "build-ios",
        source,
        seed,
      });
      requireThat(data?.length, "BUILD_FAILED");
      t.next = "verify-ios";
      this.db.save(t, new Map([[seed ? "Offset.zip" : "Marker.zip", data]]));
    } else {
      await this.act(t, l, {
        type: "install",
        bundle: files.get("Offset.zip") ?? files.get("Marker.zip")!,
        appId: files.has("Offset.zip") ? studioId : appId,
      });
      // A word such as "Save" must match the artwork, not a toolbar button.
      const label = files.has("Offset.zip") ? "Poster " + t.word : t.word;
      let observed: string | undefined;
      for (let attempt = 0; attempt < 10; attempt++) {
        const { text } = await this.act(t, l, { type: "inspect" });
        observed = text?.split(/\r?\n/).find((s) => s === label);
        if (observed) break;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      requireThat(observed, "MARKER_NOT_VISIBLE");
      const { data } = await this.act(t, l, { type: "screen" });
      requireThat(data?.length, "NO_FRAME");
      t.verifiedStudioLease = files.has("Offset.zip") ? l.id : undefined;
      t.observed = t.word;
      t.next = "done";
      this.db.save(t, new Map([["screen", data]]));
    }
  }
  private async release(
    t: Task,
    l: Lease,
    reason: NonNullable<Lease["endReason"]>,
  ) {
    if (closed(l)) return receipt(l);
    // The first reason stays when cleanup takes several tries.
    l.endReason ??= reason;
    for (const [id, s] of this.viewers)
      if (s.lease === l.id) this.viewers.delete(id);
    if (l.state === "checking") {
      l.state = "unbooked";
      l.endedAt = Date.now();
      this.db.save(t);
      this.refund(l.allocation);
      return receipt(l);
    }
    l.state = "cleanup";
    this.db.save(t);
    let actualCents: (() => Promise<number | undefined>) | undefined;
    let video: Provider["replay"];
    try {
      const p = this.boundProvider(t, l, true);
      const known = !!l.remote;
      l.remote ||= await p.reconcile?.(l.allocation);
      if (l.remote && (await p.release(l.remote))) {
        l.state = "released";
        l.releasedAt = Date.now();
        if (l.replay === "recording") l.replay = "saving";
        if (p.replay && l.replay === "saving") {
          const remote = l.remote;
          video = () => p.replay!(remote);
        }
        this.measure(p, l);
        // Only the time the person could use the device.
        if (l.plan)
          this.subscriptions?.settle(l.allocation, l.usedSeconds ?? 0);
        if (p.actualCents) {
          const remote = l.remote;
          actualCents = () => p.actualCents!(remote, l.until - 86_400_000);
        }
      } else if (
        (l.personal || p.selfDeletes) &&
        !known &&
        !l.remote &&
        p.reconcile &&
        Date.now() > l.until + unverifiedMs
      ) {
        // A create that timed out can still make a Mac, one that never armed
        // its shutdown. So search for long, then take it as never created.
        l.state = "unbooked";
        if (l.plan) this.subscriptions?.settle(l.allocation, 0);
      }
    } catch (e) {
      // A cancelled key or a lost stored key cannot be checked. After a wide
      // margin close the lease and say so, or it stays stuck for ever.
      if (l.personal && Date.now() > l.until + unverifiedMs) {
        const why =
          e instanceof KeyRejected
            ? "Key cancelled"
            : !this.hasProvider(t, l)
              ? "Stored key unavailable"
              : undefined;
        if (why) {
          l.state = "released";
          l.releasedAt = Date.now();
          // Only a lease that reached ready has an armed shutdown.
          l.releaseNote =
            why +
            ", so Shiply could not check. " +
            (l.lastActivityAt === undefined
              ? "Check your devboxes on Namespace."
              : "The Mac was set to shut itself down. Check your devboxes on Namespace.");
        }
      }
      /* Otherwise keep the reservation until destruction is verified. */
    }
    this.db.save(t);
    if (video) await this.keepReplay(t, l, video);
    if (actualCents) {
      let cents: number | undefined;
      const timeout = new AbortController();
      try {
        cents = await Promise.race([
          actualCents(),
          wait(2000, undefined, { signal: timeout.signal }),
        ]);
      } catch {
        // Cost lookup is independent of verified cleanup.
      } finally {
        timeout.abort();
      }
      if (cents !== undefined && Number.isSafeInteger(cents) && cents >= 0) {
        l.actualCents = cents;
        this.db.save(t);
      }
    }
    return receipt(l);
  }
  private async keepReplay(
    t: Task,
    l: Lease,
    video: NonNullable<Provider["replay"]>,
  ) {
    const timeout = new AbortController();
    let id: string | null = null;
    try {
      const saved = await Promise.race([
        video(l.remote!),
        wait(20_000, undefined, { signal: timeout.signal }),
      ]);
      if (saved) {
        const result = this.onReplay
          ? await this.onReplay(t, l, saved)
          : this.db.saveReplay(t.owner, t.id, l.id, saved.data, saved.mime);
        if (typeof result === "string") id = result;
      }
    } catch {
      // A missing video never changes the verified release.
    } finally {
      timeout.abort();
    }
    if (id) l.replayId = id;
    l.replay = id ? "ready" : "none";
    this.db.save(t);
  }
  private lost(t: Task, l: Lease) {
    try {
      return !!this.boundProvider(t, l, true).lost?.(l.allocation);
    } catch {
      return false;
    }
  }
  private measure(p: Provider, l: Lease) {
    if (l.readyAt === undefined || l.releasedAt === undefined) return;
    // A late sweep must not count hours after the machine deleted itself.
    const end = p.selfDeletes
      ? Math.min(l.releasedAt, l.until + 300_000)
      : l.releasedAt;
    l.usedSeconds = Math.max(0, Math.round((end - l.readyAt) / 1000));
    if (l.rate)
      l.measuredCents = measuredPrice(
        l.rate,
        l.usedSeconds,
        (l.startupMs ?? 0) / 1000,
        l.rate.source === defaultRate(p.id, l.target)?.source,
      );
    try {
      p.observeUse?.(
        { ...l.target, kind: l.requestedKind ?? l.target.kind },
        l.usedSeconds,
      );
    } catch {
      // History never changes the outcome of a release.
    }
  }
  private hasViewer(l: Lease) {
    const operations: Operations & {
      activePeers?: () => ReadonlyMap<string, string>;
    } = this;
    for (const allocation of operations.activePeers?.().values() ?? [])
      if (allocation === l.allocation) return true;
    return false;
  }
  private idle(l: Lease, now: number) {
    return (
      !l.recording &&
      l.lastActivityAt !== undefined &&
      now - l.lastActivityAt >= this.idleTimeoutMs &&
      // On a free device only a person in control holds it open. Watching
      // does not.
      (l.free ? !l.humanPaused && !this.controller(l.id) : !this.hasViewer(l))
    );
  }
  // Whether the background command still runs. A Mac that cannot be asked
  // counts as running until the command's own time limit.
  private async commandRunning(t: Task, l: Lease) {
    const command = l.command;
    if (!command || Date.now() >= command.until) return false;
    try {
      const { exitCode } = await this.act(t, l, {
        type: "exec-status",
        job: command.job,
      });
      return exitCode === undefined;
    } catch (e) {
      // The Mac answered and has no such job, so it never started.
      return !(e instanceof Fault && e.message === "UNKNOWN_JOB");
    }
  }
  // A running command is activity. One that just ended gets a fresh idle
  // period, so its result can still be read.
  private async keepForCommand(t: Task, l: Lease) {
    if (!l.command || Date.now() >= l.command.until) return false;
    if (!(await this.commandRunning(t, l))) delete l.command;
    l.lastActivityAt = Date.now();
    this.db.save(t);
    return true;
  }
  async sweep() {
    await Promise.all(
      this.db.active().map(async (t) => {
        if (this.db.busy.has(t.id)) return;
        await this.lock(t, async () => {
          this.lapse(t);
          for (const l of t.leases) {
            if (closed(l)) continue;
            const now = Date.now();
            const reason =
              l.until <= now
                ? "expired"
                : l.state !== "ready" || this.lost(t, l)
                  ? "failed"
                  : this.idle(l, now)
                    ? "idle"
                    : undefined;
            if (!reason) continue;
            // A running command keeps an idle Mac, never one past its booked
            // end. Asking the Mac takes time, so check that end again.
            if (reason === "idle" && (await this.keepForCommand(t, l))) {
              if (l.until <= Date.now()) await this.release(t, l, "expired");
              continue;
            }
            await this.release(t, l, reason);
          }
        });
      }),
    );
  }
}
