import { z } from "zod";
import { randomUUID } from "node:crypto";
import { studio, studioFiles, readStudio, studioId } from "./studio.js";
import { appId, marker, readMarker } from "./marker.js";
import {
  Fault,
  BookingConflict,
  Registry,
  needs,
  requireThat,
  type Target,
  type Action,
} from "./provider.js";
import { schemas, type Command, type Inputs } from "./schema.js";
import { closed, Store, digest, type Lease, type Task } from "./store.js";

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

function receipt(l: Lease) {
  const { id, provider, target, state, until, releasedAt } = l;
  return { lease: id, provider, target, state, until, releasedAt };
}
function status(t: Task) {
  return {
    task: t.id,
    goal: t.goal,
    revision: t.revision,
    next: t.next,
    files: t.files,
    observed: t.observed,
    leases: t.leases.map(receipt),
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
  async view(owner: string, canControl: boolean, raw: unknown) {
    const q = viewRequest.parse(raw);
    const t = this.db.get(owner, q.task);
    const l = current(t, q.lease);
    const p = this.boundProvider(t, l);
    requireThat(
      ["macos", "android"].includes(l.target.os) &&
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
        this.db.save(t);
        s.epoch = randomUUID();
        return { epoch: s.epoch };
      }
      requireThat("epoch" in q && q.epoch === s.epoch && s.epoch, "DENIED");
      if (q.op === "resume") {
        delete l.humanPaused;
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
  private busy = new Set<string>();
  constructor(
    private db: Store,
    private registry: (owner: string) => Registry,
    private catalog?: Pick<Registry, "plan">,
  ) {}
  async call<K extends Command>(owner: string, name: K, raw: unknown) {
    requireThat(Object.hasOwn(schemas, name), "UNKNOWN_OPERATION");
    const input = schemas[name].safeParse(raw);
    requireThat(input.success, "INVALID_INPUT");
    const args = { ...input.data, operation: name } as {
      [K in Command]: Inputs[K] & { operation: K };
    }[Command];
    if ("goal" in args) {
      const previous = this.db.find(owner, args.key);
      if (previous) {
        requireThat(previous.goal === args.goal, "KEY_CONFLICT");
        return status(previous);
      }
      const task: Task = {
        id: randomUUID(),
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
    if (!("task" in args))
      return { offers: (this.catalog ?? this.registry(owner)).plan(args) };
    const t = this.db.get(owner, args.task);
    if (args.operation === "task_status") return status(t);
    if ("revision" in args) {
      const data = this.db.read(t, args.revision, args.name);
      return { base64: data.toString("base64"), sha256: digest(data) };
    }
    return this.lock(t, async () => {
      if ("minutes" in args) return this.book(t, args);
      requireThat("lease" in args, "INVALID_INPUT");
      if (args.operation === "device_release") {
        const l = t.leases.find((l) => l.id === args.lease);
        requireThat(l, "NOT_FOUND");
        return this.release(t, l);
      }
      const l = current(t, args.lease);
      requireThat(!l.humanPaused, "HUMAN_CONTROL");
      if ("action" in args) {
        const a = args.action;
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
        const result = await this.act(
          t,
          l,
          a.type === "marker"
            ? { type: "write", path: "main.swift", data: marker(a.word) }
            : a.type === "write"
              ? { type: "write", path: a.path, data: Buffer.from(a.text) }
              : a,
        );
        return {
          text: result.text,
          exitCode: result.exitCode,
          base64: result.data?.toString("base64"),
        };
      }
      if ("include" in args) {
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
      }
      requireThat(name === "inbox_read", "INVALID_INPUT");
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
    requireThat(!this.busy.has(task), "BUSY");
    t.inbox = { ...t.inbox, allowed, message };
    this.db.save(t);
  }
  private async lock<R>(t: Task, run: () => Promise<R>) {
    requireThat(!this.busy.has(t.id), "BUSY");
    this.busy.add(t.id);
    try {
      return await run();
    } finally {
      this.busy.delete(t.id);
    }
  }
  private boundProvider(t: Task, l: Lease) {
    const provider = this.registry(t.owner).get(l.provider);
    requireThat(l.accountTag === provider.accountTag, "ACCOUNT_CHANGED");
    return provider;
  }
  private async act(t: Task, l: Lease, a: Action) {
    requireThat(l.target.capabilities.includes(needs(a)), "UNSUPPORTED_ACTION");
    const result = await this.boundProvider(t, l).act(ready(l), a);
    ready(l);
    return result;
  }
  private async book(
    t: Task,
    input: Inputs["device_acquire"] | Inputs["task_resume"],
  ) {
    const fingerprint = digest(JSON.stringify(input));
    const prior = t.leases.find((l) => l.key === input.key);
    if (prior) {
      requireThat(prior.fingerprint === fingerprint, "KEY_CONFLICT");
      return receipt(prior);
    }
    requireThat(t.leases.every(closed), "LEASE_OUTSTANDING");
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
    const { provider, target } = registry.select(request);
    requireThat(
      !input.expectedProvider || input.expectedProvider === provider,
      "ROUTE_CHANGED",
    );
    requireThat(
      provider !== "private" || input.expectedProvider === "private",
      "PRIVATE_ONLY",
    );
    const adapter = registry.get(provider);
    const l: Lease = {
      id: randomUUID(),
      fingerprint,
      key: input.key,
      provider,
      target,
      until: Date.now() + input.minutes * 60000,
      state: adapter.accountTag ? "checking" : "pending",
      allocation: randomUUID(),
      accountTag: adapter.accountTag,
    };
    t.leases.push(l);
    this.db.save(t);
    try {
      l.remote = await adapter.acquire({
        target,
        key: l.allocation,
        dispatch: () => {
          l.state = "pending";
          this.db.save(t);
        },
        minutes: input.minutes,
      });
      requireThat(l.remote, "UNKNOWN_ALLOCATION");
      // A crash during restore must trigger cleanup, never replay a half-finished action.
      l.state = "cleanup";
      this.db.save(t);
      l.state = "ready";
      ready(l);
      if ("ifRevision" in input) await this.restore(t, l, files);
      else this.db.save(t);
      return receipt(l);
    } catch (e) {
      // Reload the last committed revision. Never publish in-memory changes after a failed commit.
      const saved = this.db.get(t.owner, t.id);
      const lease = saved.leases.at(-1)!;
      if (e instanceof BookingConflict || lease.state === "checking") {
        lease.state = e instanceof BookingConflict ? "conflict" : "unbooked";
        this.db.save(saved);
        if (lease.state === "unbooked" && e instanceof Fault) throw e;
        throw new Fault(
          lease.state === "conflict" ? "BOOKING_CONFLICT" : "PREFLIGHT_FAILED",
        );
      }
      lease.remote ||= l.remote;
      await this.release(saved, lease);
      if (lease.state !== "released")
        throw new Fault(
          lease.remote ? "CLEANUP_PENDING" : "UNKNOWN_ALLOCATION",
        );
      throw e instanceof Fault ? e : new Fault("PROVIDER_FAILED");
    }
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
  private async release(t: Task, l: Lease) {
    if (closed(l)) return receipt(l);
    for (const [id, s] of this.viewers)
      if (s.lease === l.id) this.viewers.delete(id);
    if (l.state === "checking") {
      l.state = "unbooked";
      this.db.save(t);
      return receipt(l);
    }
    l.state = "cleanup";
    this.db.save(t);
    try {
      const p = this.boundProvider(t, l);
      l.remote ||= await p.reconcile?.(l.allocation);
      if (l.remote && (await p.release(l.remote))) {
        l.state = "released";
        l.releasedAt = Date.now();
      }
    } catch {
      /* Keep the reservation until destruction is verified. */
    }
    this.db.save(t);
    return receipt(l);
  }
  async sweep() {
    await Promise.all(
      this.db.active().map(async (t) => {
        if (this.busy.has(t.id)) return;
        await this.lock(t, async () => {
          for (const l of t.leases)
            if (!closed(l) && (l.state !== "ready" || l.until <= Date.now()))
              await this.release(t, l);
        });
      }),
    );
  }
}
