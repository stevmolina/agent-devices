import { randomUUID } from "node:crypto";
import { z } from "zod";
import { digest, closed, type Store } from "./store.js";
import {
  requireThat,
  type Provider,
  type Target,
  type Action,
} from "./provider.js";

const device = z.enum([
  "macos.physical",
  "android.physical",
  "android.emulator",
]);
const settings = z.partialRecord(device, z.string().regex(/^[a-f0-9]{64}$/));
const response = z.strictObject({
  id: z.uuid(),
  ok: z.boolean(),
  value: z.string().optional(),
});
const poll = z.strictObject({
  device,
  reply: response.optional(),
  tickets: z
    .array(z.tuple([z.uuid(), z.uuid()]))
    .max(32)
    .default([]),
});
type Job = {
  id: string;
  allocation: string;
  deadline: number;
  payload: Record<string, unknown>;
  sent: boolean;
  finish: (value?: string) => void;
};
export function privateFleet(raw: string, db: Store) {
  const keys = settings.parse(JSON.parse(raw));
  const names = Object.keys(keys);
  requireThat(
    names.length && new Set(Object.values(keys)).size === names.length,
    "INVALID_RUNNERS",
  );
  const jobs = new Map<string, Job>();
  const online = new Map<string, number>();
  const name = (t: Target) => t.os + "." + t.kind;
  const leases = () =>
    db
      .active()
      .flatMap((t) => t.leases)
      .filter((l) => !closed(l) && l.provider === "private");
  function send(allocation: string, payload: Record<string, unknown>) {
    const lease = leases().find((l) => l.allocation === allocation);
    requireThat(
      lease && lease.accountTag === provider.accountTag,
      "STALE_LEASE",
    );
    const key = name(lease.target);
    requireThat(!jobs.has(key), "BUSY");
    const deadline = payload.stop
      ? Date.now() + 6000
      : Math.min(Date.now() + 8000, lease.until);
    requireThat(deadline > Date.now(), "LEASE_EXPIRED");
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => finish(), deadline - Date.now());
      function finish(value?: string) {
        clearTimeout(timer);
        jobs.delete(key);
        if (value === undefined) reject(Error("Runner unavailable"));
        else resolve(value);
      }
      jobs.set(key, {
        id: randomUUID(),
        allocation,
        deadline,
        payload,
        sent: false,
        finish,
      });
    });
  }
  const provider: Provider = {
    id: "private",
    rate: () => ({
      fixedCents: 0,
      source: "Self-hosted runner, no provider charge",
    }),
    availability(target, ownAllocation) {
      if ((online.get(name(target)) ?? 0) <= Date.now()) return "unavailable";
      return leases().some(
        (l) =>
          l.allocation !== ownAllocation && name(l.target) === name(target),
      )
        ? "saturated"
        : "available";
    },
    accountTag: digest(JSON.stringify(keys)),
    targets: names.map((key) => {
      const [os, kind] = key.split(".");
      return { os, kind, capabilities: ["tap", "input", "screen"] } as Target;
    }),
    async acquire({ target, key, dispatch }) {
      requireThat((online.get(name(target)) ?? 0) > Date.now(), "OFFLINE");
      requireThat(
        !leases().some(
          (l) => l.allocation !== key && name(l.target) === name(target),
        ),
        "BUSY",
      );
      dispatch?.();
      return key;
    },
    async reconcile(key) {
      return key;
    },
    async release(id) {
      await send(id, { stop: true });
      return true;
    },
    connect: (id, session, sdp) => send(id, { session, sdp }),
    async interact(id, session, ticket, action) {
      await send(id, { session, ticket, action });
    },
    async act(id, action: Action) {
      const result = await send(id, { action });
      return action.type === "screen"
        ? { data: Buffer.from(result, "base64") }
        : {};
    },
  };
  return {
    provider,
    poll(auth: string, raw: unknown, active: Map<string, string>) {
      const { device, reply, tickets } = poll.parse(raw);
      requireThat(
        auth.startsWith("Bearer ") && digest(auth.slice(7)) === keys[device],
        "DENIED",
      );
      online.set(device, Date.now() + 4000);
      const job = jobs.get(device);
      if (job?.sent && reply?.id === job.id)
        job.finish(reply.ok ? (reply.value ?? "") : undefined);
      const lease = leases().find(
        (l) =>
          name(l.target) === device && l.accountTag === provider.accountTag,
      );
      const valid = lease?.state === "ready" && lease.until > Date.now();
      const peers = valid
        ? [...active.keys()].filter((id) => active.get(id) === lease.allocation)
        : [];
      let command;
      if (
        job &&
        !job.sent &&
        job.deadline > Date.now() &&
        lease?.allocation === job.allocation
      ) {
        const { ticket, session, stop } = job.payload;
        if (
          stop ||
          (valid &&
            (!session || peers.includes(String(session))) &&
            (!ticket ||
              tickets.some(([s, t]) => s === session && t === ticket)))
        ) {
          job.sent = true;
          command = { id: job.id, deadline: job.deadline, ...job.payload };
        }
      }
      return { peers, until: valid ? lease.until : 0, command };
    },
  };
}
