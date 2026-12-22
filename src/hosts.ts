// Linked computers offer their own booted devices. A computer calls
// POST /api/v1/host/poll again and again. Shiply never calls the computer.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  Fault,
  NotCreated,
  requireThat,
  os,
  model,
  capability,
  validTargetModel,
  type Action,
  type Provider,
  type Target,
} from "./provider.js";
import { closed, digest, type Lease, type Store } from "./store.js";
import type { Events } from "./events.js";

const maxFrame = 4 * 1024 * 1024;
const maxHosts = 8;
// A host nobody has seen for this long makes room for a new one.
const forgottenMs = 30 * 24 * 3600_000;
const label = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const device = z
  .strictObject({
    id: z.string().regex(/^[A-Za-z0-9_.:-]{1,100}$/),
    name: label,
    os,
    // Never a container. That word means the Linux browser.
    kind: z.enum(["simulator", "emulator", "physical", "vm"]),
    model: model.nullish(),
    osVersion: z.string().max(40).nullish(),
    capabilities: z.array(capability).max(10),
  })
  .refine((d) => validTargetModel({ ...d, model: d.model ?? undefined }));
const reply = z.strictObject({
  id: z.uuid(),
  ok: z.boolean(),
  data: z
    .string()
    .max(Math.ceil(maxFrame / 3) * 4)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/)
    .nullish(),
  error: z.string().max(200).nullish(),
});
export const pollRequest = z.strictObject({
  host: z.strictObject({ id: z.uuid(), name: label }),
  devices: z.array(device).max(64),
  replies: z.array(reply).max(64).default([]),
});
type Device = z.infer<typeof device>;
type Reply = z.infer<typeof reply>;
type Sent = { sent: boolean; reply?: Reply };
type Command = {
  id: string;
  device: string;
  lease: string;
  action: Action | { type: "start" } | { type: "stop" };
  deadline: number;
  sent: boolean;
  finish(reply?: Reply): void;
};
type Host = {
  id: string;
  subject: string;
  name: string;
  link: string;
  seen: number;
  online: boolean;
  devices: Map<string, Device>;
  // Devices the computer refused because a local person uses them.
  busy: Map<string, number>;
  commands: Map<string, Command>;
  wake?: () => void;
};
export type Timing = {
  pollMs: number;
  offlineMs: number;
  lostMs: number;
  startMs: number;
  stopMs: number;
  actionMs: number;
  busyMs: number;
};
// Input actions of device_act that a computer may be asked to do.
const inputs = new Set<Action["type"]>([
  "tap",
  "drag",
  "scroll",
  "type",
  "press-key",
  "open-url",
  "launch",
]);

function split(ref: string) {
  const at = ref.indexOf(":");
  return [ref.slice(0, at), ref.slice(at + 1)];
}

export class HostFleet {
  private db: DatabaseSync;
  private hosts = new Map<string, Host>();
  private timing: Timing;
  private timer: NodeJS.Timeout;
  constructor(
    file: string,
    private store: Store,
    private events?: Events,
    timing: Partial<Timing> = {},
    private linkActive: (link: string) => boolean = () => true,
  ) {
    this.timing = {
      pollMs: 20_000,
      offlineMs: 45_000,
      lostMs: 90_000,
      startMs: 20_000,
      stopMs: 10_000,
      actionMs: 8_000,
      busyMs: 30_000,
      ...timing,
    };
    this.db = new DatabaseSync(file);
    this.db.exec(`
 CREATE TABLE IF NOT EXISTS hosts(id TEXT PRIMARY KEY,subject TEXT,name TEXT,link TEXT,seen INTEGER);
 CREATE TABLE IF NOT EXISTS owners(id TEXT PRIMARY KEY,subject TEXT);
 CREATE TABLE IF NOT EXISTS stops(host TEXT,device TEXT,lease TEXT,PRIMARY KEY(host,lease));
 CREATE TABLE IF NOT EXISTS host_links(host TEXT PRIMARY KEY,link TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS lease_links(lease TEXT PRIMARY KEY,link TEXT NOT NULL);
 INSERT OR IGNORE INTO host_links SELECT id,link FROM hosts;`);
    for (const row of this.db.prepare("SELECT * FROM hosts").all())
      this.hosts.set(
        String(row.id),
        this.fresh(
          String(row.id),
          String(row.subject),
          String(row.name),
          String(row.link),
        ),
      );
    this.timer = setInterval(
      () => this.presence(),
      Math.max(20, Math.min(5000, this.timing.offlineMs / 3)),
    ).unref();
  }
  close() {
    clearInterval(this.timer);
    for (const host of this.hosts.values()) {
      for (const command of [...host.commands.values()]) command.finish();
      host.wake?.();
    }
    this.db.close();
  }
  // Seen now, so a restart gives every computer the full grace period.
  private fresh(id: string, subject: string, name: string, link: string): Host {
    return {
      id,
      subject,
      name,
      link,
      seen: Date.now(),
      online: false,
      devices: new Map(),
      busy: new Map(),
      commands: new Map(),
    };
  }
  private owned(subject: string) {
    return [...this.hosts.values()].filter((h) => h.subject === subject);
  }
  has(subject: string) {
    return this.owned(subject).length > 0;
  }
  private offline(host: Host) {
    return (
      !this.linkActive(host.link) ||
      (!host.wake && Date.now() - host.seen > this.timing.offlineMs)
    );
  }
  private leases(subject: string) {
    return this.store
      .owned(subject)
      .flatMap((task) =>
        task.leases
          .filter((l) => l.provider === "host" && !closed(l))
          .map((lease) => ({ task: task.id, lease })),
      );
  }
  private hostOf(subject: string, target: Target) {
    const [id, deviceId] = split(target.device ?? "");
    const host = this.hosts.get(id);
    return host?.subject === subject ? { host, deviceId } : undefined;
  }
  // True when the computer of this lease stopped calling.
  away(subject: string, lease: Lease) {
    const found = this.hostOf(subject, lease.target);
    return (
      !found ||
      this.leaseLink(lease.id) !== found.host.link ||
      this.offline(found.host)
    );
  }
  // Whether this person's link is the computer that holds the lease.
  holds(subject: string, link: string, lease: Lease) {
    return (
      lease.provider === "host" &&
      this.leaseLink(lease.id) === link &&
      this.hostOf(subject, lease.target)?.host.link === link
    );
  }
  private leaseLink(lease: string) {
    return this.db
      .prepare("SELECT link FROM lease_links WHERE lease=?")
      .get(lease)?.link;
  }
  private changed(host: Host) {
    this.events?.publish(host.subject, { type: "devices" });
  }
  private presence() {
    for (const host of this.hosts.values()) {
      const online = host.online && !this.offline(host);
      if (online === host.online) continue;
      host.online = online;
      this.changed(host);
      this.touched(host);
    }
  }
  private touched(host: Host) {
    for (const { task, lease } of this.leases(host.subject))
      if (split(lease.target.device ?? "")[0] === host.id)
        this.events?.publish(host.subject, {
          type: "session",
          task,
          lease: lease.id,
        });
  }

  // One request of a computer. Waits for work when there is none.
  async poll(
    subject: string,
    link: string,
    raw: unknown,
    signal?: AbortSignal,
  ) {
    requireThat(this.linkActive(link), "HOST_TAKEN");
    const body = pollRequest.parse(raw);
    const host = this.register(subject, link, body.host);
    const devices = new Map<string, Device>();
    for (const d of body.devices) if (!devices.has(d.id)) devices.set(d.id, d);
    const changed =
      !host.online ||
      JSON.stringify([...devices.values()]) !==
        JSON.stringify([...host.devices.values()]);
    const back = !host.online;
    host.devices = devices;
    host.online = true;
    host.seen = Date.now();
    if (changed) this.changed(host);
    if (back) this.touched(host);
    // A reply counts only for an open command this computer was given.
    // Duplicates and late answers are dropped.
    for (const r of body.replies) {
      const command = host.commands.get(r.id);
      if (command?.sent) command.finish(r);
    }
    this.queueStops(host);
    // A newer request takes over from one that is still waiting.
    host.wake?.();
    const pending = () =>
      [...host.commands.values()].filter(
        (c) => !c.sent && c.deadline > Date.now(),
      );
    if (!pending().length && !signal?.aborted)
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", done);
          if (host.wake === done) delete host.wake;
          resolve();
        };
        const timer = setTimeout(done, this.timing.pollMs);
        signal?.addEventListener("abort", done);
        host.wake = done;
      });
    // A newer request already took what was waiting.
    const current =
      !signal?.aborted &&
      this.hosts.get(host.id) === host &&
      this.linkActive(link);
    const commands = current ? pending() : [];
    for (const c of commands) c.sent = true;
    if (current) host.seen = Date.now();
    return {
      commands: commands.map(({ id, device, lease, action, deadline }) => ({
        id,
        device,
        lease,
        action,
        deadline,
      })),
      leases: (current ? this.leases(subject) : [])
        .filter(
          ({ lease }) =>
            split(lease.target.device ?? "")[0] === host.id &&
            this.leaseLink(lease.id) === link &&
            lease.state !== "cleanup",
        )
        .map(({ task, lease }) => ({
          lease: lease.id,
          task,
          device: split(lease.target.device ?? "")[1],
          until: lease.until,
        })),
      epoch: this.epoch,
    };
  }
  private epoch = randomUUID();
  private register(
    subject: string,
    link: string,
    { id, name }: { id: string; name: string },
  ) {
    const host = this.hosts.get(id);
    // An id stays with its first owner, also after the computer is forgotten.
    const owner = this.db
      .prepare("SELECT subject FROM owners WHERE id=?")
      .get(id);
    requireThat(!owner || owner.subject === subject, "HOST_TAKEN");
    const previous = this.db
      .prepare("SELECT link FROM host_links WHERE host=?")
      .get(id)?.link;
    const rebinding = typeof previous === "string" && previous !== link;
    if (rebinding) requireThat(!this.linkActive(previous), "HOST_TAKEN");
    let old: Host | undefined;
    if (!host) {
      const mine = this.owned(subject);
      if (mine.length >= maxHosts) {
        old = mine.find((h) => Date.now() - h.seen > forgottenMs);
        requireThat(old, "HOST_LIMIT");
      }
    }
    if (!host || rebinding) {
      // The first owner and current link survive eviction. Keep them in
      // step with the host record even if the coordinator stops mid-write.
      this.db.exec("BEGIN IMMEDIATE");
      try {
        if (old) this.db.prepare("DELETE FROM hosts WHERE id=?").run(old.id);
        if (rebinding)
          this.db.prepare("DELETE FROM stops WHERE host=?").run(id);
        this.db
          .prepare("INSERT OR IGNORE INTO owners VALUES(?,?)")
          .run(id, subject);
        this.db
          .prepare("INSERT OR REPLACE INTO host_links VALUES(?,?)")
          .run(id, link);
        this.db
          .prepare("INSERT OR REPLACE INTO hosts VALUES(?,?,?,?,?)")
          .run(id, subject, name, link, Date.now());
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
      if (old) this.hosts.delete(old.id);
      if (host) {
        for (const command of host.commands.values()) command.finish();
        host.wake?.();
      }
      const current = this.fresh(id, subject, name, link);
      this.hosts.set(id, current);
      return current;
    }
    if (host.name !== name) {
      this.db.prepare("UPDATE hosts SET name=? WHERE id=?").run(name, id);
      host.name = name;
    }
    return host;
  }
  // Leases that ended while the computer was away.
  private queueStops(host: Host) {
    for (const row of this.db
      .prepare("SELECT device,lease FROM stops WHERE host=?")
      .all(host.id)) {
      const lease = String(row.lease);
      if ([...host.commands.values()].some((c) => c.lease === lease)) continue;
      void this.send(
        host,
        String(row.device),
        lease,
        { type: "stop" },
        this.timing.stopMs,
      ).then(({ reply }) => {
        if (reply && stopped(reply)) this.forgetStop(host.id, lease);
      });
    }
  }
  private forgetStop(host: string, lease: string) {
    try {
      this.db
        .prepare("DELETE FROM stops WHERE host=? AND lease=?")
        .run(host, lease);
    } catch {
      // Closing. The stop is sent again next time, which is harmless.
    }
  }
  private send(
    host: Host,
    device: string,
    lease: string,
    action: Command["action"],
    ms: number,
  ) {
    requireThat(host.commands.size < 32, "BUSY");
    return new Promise<Sent>((resolve) => {
      const id = randomUUID();
      const command: Command = {
        id,
        device,
        lease,
        action,
        deadline: Date.now() + ms,
        sent: false,
        finish(reply) {
          clearTimeout(timer);
          if (host.commands.delete(id)) resolve({ sent: command.sent, reply });
        },
      };
      const timer = setTimeout(() => command.finish(), ms);
      host.commands.set(id, command);
      host.wake?.();
    });
  }

  // The provider of one person, or nothing when they have no computer. It is
  // added to that person's registry only.
  provider(subject: string): Provider | undefined {
    if (!this.has(subject)) return;
    const targets = this.owned(subject).flatMap((host) =>
      [...host.devices.values()].map((d): Target => ({
        os: d.os,
        kind: d.kind,
        ...(d.model ? { model: d.model } : {}),
        device: host.id + ":" + d.id,
        capabilities: d.capabilities.filter(
          (c) => c === "screen" || c === "tap" || c === "input",
        ),
      })),
    );
    const find = (allocation: string) =>
      this.leases(subject).find((x) => x.lease.allocation === allocation);
    const taken = (ref: string, link: string, own?: string) =>
      this.leases(subject).some(
        ({ lease }) =>
          lease.target.device === ref &&
          lease.allocation !== own &&
          this.leaseLink(lease.id) === link,
      );
    const reach = (allocation: string, starting = false) => {
      const found = find(allocation);
      requireThat(found, "STALE_LEASE");
      const at = this.hostOf(subject, found.lease.target);
      requireThat(at && !this.offline(at.host), "OFFLINE");
      const link = this.leaseLink(found.lease.id);
      requireThat(
        link === at.host.link || (starting && link === undefined),
        "STALE_LEASE",
      );
      return { ...at, lease: found.lease };
    };
    return {
      id: "host",
      free: true,
      personal: true,
      accountTag: digest("host\0" + subject),
      targets,
      rate: () => ({ fixedCents: 0, source: "Your own computer, no charge" }),
      availability: (target, own) => {
        const at = this.hostOf(subject, target);
        if (!at || this.offline(at.host) || !at.host.devices.has(at.deviceId))
          return "unavailable";
        return (at.host.busy.get(at.deviceId) ?? 0) > Date.now() ||
          taken(target.device!, at.host.link, own)
          ? "saturated"
          : "available";
      },
      label: (target) => {
        const at = this.hostOf(subject, target);
        const found = at?.host.devices.get(at.deviceId);
        return found
          ? {
              name: found.name,
              host: { id: at!.host.id, name: at!.host.name },
            }
          : undefined;
      },
      lost: (allocation) => {
        const found = find(allocation);
        if (!found) return false;
        const at = this.hostOf(subject, found.lease.target);
        return (
          !at ||
          this.leaseLink(found.lease.id) !== at.host.link ||
          (this.offline(at.host) &&
            Date.now() - at.host.seen >= this.timing.lostMs)
        );
      },
      acquire: async ({ key, dispatch }) => {
        const { host, deviceId, lease } = reach(key, true);
        requireThat(host.devices.has(deviceId), "OFFLINE");
        requireThat(!taken(lease.target.device!, host.link, key), "BUSY");
        dispatch?.();
        this.db
          .prepare("INSERT OR IGNORE INTO lease_links VALUES(?,?)")
          .run(lease.id, host.link);
        const { sent, reply } = await this.send(
          host,
          deviceId,
          lease.id,
          { type: "start" },
          this.timing.startMs,
        );
        if (reply?.ok) return key;
        if (!sent) throw new NotCreated("OFFLINE");
        if (!reply) throw new Fault("HOST_TIMEOUT");
        if (reply.error !== "busy") throw new NotCreated("HOST_REFUSED");
        host.busy.set(deviceId, Date.now() + this.timing.busyMs);
        this.changed(host);
        throw new NotCreated("BUSY");
      },
      reconcile: async (key) => key,
      release: async (allocation) => {
        const found = find(allocation);
        if (!found) return true;
        const at = this.hostOf(subject, found.lease.target);
        if (!at || this.leaseLink(found.lease.id) !== at.host.link) return true;
        const { host, deviceId } = at;
        const { id } = found.lease;
        if (this.offline(host)) {
          if (Date.now() - host.seen < this.timing.lostMs) return false;
          this.db
            .prepare("INSERT OR REPLACE INTO stops VALUES(?,?,?)")
            .run(host.id, deviceId, id);
          return true;
        }
        const { reply } = await this.send(
          host,
          deviceId,
          id,
          { type: "stop" },
          this.timing.stopMs,
        );
        if (!reply || !stopped(reply)) return false;
        this.forgetStop(host.id, id);
        return true;
      },
      act: async (allocation, action) => {
        requireThat(
          action.type === "screen" || inputs.has(action.type),
          "UNSUPPORTED_ACTION",
        );
        const { host, deviceId, lease } = reach(allocation);
        const ms = Math.min(this.timing.actionMs, lease.until - Date.now());
        requireThat(ms > 0, "LEASE_EXPIRED");
        const { reply } = await this.send(host, deviceId, lease.id, action, ms);
        if (!reply) throw new Fault("HOST_TIMEOUT");
        if (!reply.ok)
          throw new Fault(reply.error === "busy" ? "BUSY" : "HOST_REFUSED");
        if (action.type !== "screen") return {};
        const data = Buffer.from(reply.data ?? "", "base64");
        requireThat(
          data.length <= maxFrame && imageType(data),
          "INVALID_FRAME",
        );
        return { data };
      },
    };
  }
}

// A computer that no longer has the device has nothing left to stop.
function stopped(reply: Reply) {
  return reply.ok || reply.error === "unknown_device";
}
export function imageType(data: Buffer) {
  if (data.length > 8 && data.readUInt32BE(0) === 0x89504e47)
    return "image/png";
  if (data.length > 3 && data.readUInt16BE(0) === 0xffd8) return "image/jpeg";
}
