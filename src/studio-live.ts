import express from "express";
import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { closed, type Store } from "./store.js";
import { androidNeeds, requireThat } from "./provider.js";
import { deviceName, safeGoal, where } from "./sessions.js";
import type { Command } from "./schema.js";
import type { Offer } from "./routing.js";

const pair = { task: z.uuid(), lease: z.uuid() };
const os = z.enum(["android", "ios"]).default("android");
const android = androidNeeds.optional();
const request = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("plan"),
    os: z.enum(["android", "ios", "linux"]),
    minutes: z.int().min(1).max(15).default(5),
    android,
  }),
  z.strictObject({ op: z.literal("quote"), os, android }),
  z.strictObject({
    op: z.literal("launch"),
    os,
    android,
    confirmed: z.literal(true),
    quoteId: z.string().regex(/^[a-f0-9]{64}$/),
    maxCents: z.int().nonnegative(),
    key: z.uuid(),
  }),
  z.strictObject({
    ...pair,
    op: z.enum(["screen", "stop", "startRecording", "saveRecording"]),
  }),
  z.strictObject({
    ...pair,
    op: z.enum(["take", "beat", "resume"]),
    tab: z.uuid(),
  }),
  z.strictObject({
    ...pair,
    tab: z.uuid(),
    op: z.literal("tap"),
    x: z.int().nonnegative(),
    y: z.int().nonnegative(),
  }),
  z.strictObject({
    ...pair,
    op: z.literal("type"),
    tab: z.uuid(),
    text: z.string().min(1).max(256),
  }),
]);
type Access = {
  subject: string;
  view?: (args: unknown) => Promise<any>;
  ownView?: (args: unknown) => Promise<any>;
  book: boolean;
  execute: boolean;
  run: (name: Command, args: unknown) => Promise<any>;
};
const targets = {
  android: { os: "android", kind: "emulator", model: "phone" },
  ios: { os: "ios", kind: "simulator", model: "iphone" },
};
// What "plan" may price. Linux is compared here but never launched.
const planTargets = {
  android: { ...targets.android, capabilities: ["screen", "tap"] },
  ios: { ...targets.ios, capabilities: ["screen", "tap"] },
  linux: { os: "linux", kind: "vm", capabilities: ["files"] },
};
export function studioDevice(target: { os: string; kind: string }) {
  return (
    (target.os === "android" && target.kind === "container") ||
    (target.kind === "vm" &&
      ["macos", "linux", "windows"].includes(target.os)) ||
    Object.values(targets).some(
      (t) => t.os === target.os && t.kind === target.kind,
    )
  );
}
// A free Linux browser or a device on their own computer. The person who
// booked it may watch and control it.
function ownDevice(l: Parameters<typeof where>[0]) {
  return where(l) !== "cloud";
}
const MB = 1024 * 1024;
export function studioLive(
  store: Store,
  db: DatabaseSync,
  valid: (token: string) => boolean,
) {
  const router = express.Router();
  // Studio stores the provider-independent control grant on the server. An
  // expired controller leaves the agent paused until explicit recovery.
  const grants = new Map<
    string,
    {
      token: string;
      tab: string;
      session: string;
      epoch: string;
      until: number;
    }
  >();
  db.exec(
    "CREATE TABLE IF NOT EXISTS replays(scope TEXT,id TEXT PRIMARY KEY,task TEXT,lease TEXT)",
  );
  router.use(express.json({ limit: "2kb" }), async (req, res, next) => {
    const l = res.locals;
    if (req.get("X-Studio") !== l.binding || !l.studioAccess || !valid(l.token))
      return res.sendStatus(403);
    l.access = await l.studioAccess(l.identity, l.member);
    next();
  });
  router.get("/frames/:id", (req, res) => {
    if (!res.locals.access.execute) return res.sendStatus(403);
    const frame = db
      .prepare(
        "SELECT kind,body FROM frames WHERE scope=? AND id=? AND expires>?",
      )
      .get(res.locals.scope, req.params.id, Date.now());
    if (!frame) return res.sendStatus(404);
    res.type(String(frame.kind)).end(frame.body);
  });
  router.get("/", (_req, res) => {
    const { subject, book, execute, view, ownView } = res.locals
      .access as Access;
    const now = Date.now();
    const owned = store.owned(subject);
    const taskByLease = new Map(
      owned.flatMap((t) => t.leases.map((l) => [l.id, t.id] as const)),
    );
    const tasks = owned.map((t) => {
      const current = t.leases.findLast((l) => !closed(l)) ?? t.leases.at(-1);
      return {
        task: t.id,
        created: t.created ?? null,
        state:
          current?.state === "ready" && current.until <= now
            ? "Expired"
            : (current?.state ?? null),
        releasedAt: current?.releasedAt ?? null,
        goal: safeGoal(t.goal),
        revision: t.revision,
        next: t.next,
        leases: t.leases
          .filter((l) => !closed(l))
          .map((l) => ({
            lease: l.id,
            os: l.target.os,
            kind: l.target.kind,
            paused: !!l.humanPaused,
            name: deviceName(l),
            own: ownDevice(l),
            watchable:
              !l.privateOwner &&
              (ownDevice(l) || studioDevice(l.target)) &&
              l.target.capabilities.includes("screen"),
            controllable:
              !l.privateOwner &&
              !!(ownDevice(l) ? ownView : view) &&
              l.target.capabilities.includes("tap"),
            ...(l.decision ? { decision: l.decision } : {}),
            ...(l.usedSeconds !== undefined
              ? { usedSeconds: l.usedSeconds }
              : {}),
            ...(l.measuredCents !== undefined
              ? { measuredCents: l.measuredCents }
              : {}),
            state: l.until <= now && l.state === "ready" ? "Expired" : l.state,
            until: l.until,
            recording: !!l.recording,
            capabilities: l.target.capabilities.filter((c) =>
              ["tap", "input", "record", "screen"].includes(c),
            ),
          })),
      };
    });
    const clips = db
      .prepare(
        "SELECT r.task,r.lease,r.id,c.created FROM replays r JOIN clips c ON c.scope=r.scope AND c.id=r.id WHERE r.scope=? ORDER BY c.created DESC",
      )
      .all(res.locals.scope)
      // The videos of free devices, the same ones an app plays.
      .concat(store.replays(subject))
      .sort((a, b) => Number(b.created) - Number(a.created));
    const active = new Set(
      tasks.flatMap((t) =>
        t.leases
          .filter((l) => l.state === "ready" && l.until > now)
          .map((l) => l.lease),
      ),
    );
    const frames = execute
      ? db
          .prepare(
            "SELECT id,os,task,lease,created,expires FROM frames WHERE scope=? AND expires>? ORDER BY created DESC",
          )
          .all(res.locals.scope, now)
          .filter((f) => !active.has(String(f.lease)))
          .map((f) => ({
            ...f,
            task: f.task ?? taskByLease.get(String(f.lease)) ?? null,
          }))
      : [];
    res.json({
      frames,
      tasks,
      clips,
      book,
      execute,
      fixture: res.locals.fixture === true,
    });
  });
  router.post("/", async (req, res) => {
    const parsed = request.safeParse(req.body);
    if (!parsed.success) return res.sendStatus(400);
    const a = parsed.data;
    const { subject, book, execute, run } = res.locals.access as Access;
    const { token } = res.locals;
    if (!execute) return res.sendStatus(403);
    if (a.op === "plan" || a.op === "quote" || a.op === "launch") {
      if (!book) return res.sendStatus(403);
      if (a.android && a.os !== "android") return res.sendStatus(400);
      const needs = a.android ? { android: a.android } : {};
      if (a.op === "plan") {
        const { offers, decision } = await run("device_plan", {
          ...planTargets[a.os],
          ...needs,
          minutes: a.minutes,
        });
        return res.json({
          decision: decision ?? null,
          offers: (offers as Offer[])
            .filter(
              (o) =>
                o.reason !== "wrong OS or kind" && o.reason !== "wrong model",
            )
            .map((o) => ({
              provider: o.provider,
              kind: o.target.kind,
              expectedCents: o.expectedCents,
              reservationCents: o.reservationCents,
              reason: o.reason,
            })),
        });
      }
      const target = { ...planTargets[a.os], ...needs, minutes: 5 };
      const { selected, decision } = await run("device_plan", target);
      if (!selected || selected.reservationCents == null)
        return res.sendStatus(409);
      const { quoteId, reservationCents } = selected;
      if (a.op === "quote")
        return res.json({
          quoteId,
          maxCents: reservationCents,
          decision: decision ?? null,
        });
      if (a.quoteId !== quoteId || a.maxCents !== reservationCents)
        return res.sendStatus(409);
      const { task } = await run("task_create", {
        goal:
          a.os === "ios" ? "iPhone Studio session" : "Android Studio session",
        key: "studio-" + a.key,
      });
      if (!valid(token)) return res.sendStatus(401);
      const { lease, state } = await run("device_acquire", {
        ...target,
        task,
        key: a.key,
        quoteId,
        maxCents: a.maxCents,
      });
      return res.json({ task, lease, state });
    }
    const { task, lease } = a;
    const current = store.get(subject, task).leases.at(-1);
    if (!current || current.id !== lease) return res.sendStatus(404);
    // A viewer may only drive the Mac on their own account.
    if (
      res.locals.member.role === "viewer" &&
      !current.personal &&
      !current.free
    )
      return res.sendStatus(403);
    if (a.op === "stop") {
      const { state, releaseNote } = await run("device_release", {
        task,
        lease,
      });
      const frame =
        state === "released"
          ? db
              .prepare(
                "SELECT id,os,lease,created,expires FROM frames WHERE scope=? AND lease=? AND expires>?",
              )
              .get(res.locals.scope, lease, Date.now())
          : undefined;
      return res.json({
        state,
        releaseNote,
        ...(frame ? { frame: { ...frame, task } } : {}),
      });
    }
    if (
      !(ownDevice(current) || studioDevice(current.target)) ||
      current.privateOwner
    )
      return res.sendStatus(409);
    if ("tab" in a) {
      const access = res.locals.access as Access;
      const view = ownDevice(current) ? access.ownView : access.view;
      if (!view || !valid(token)) return res.sendStatus(403);
      for (const [id, g] of grants)
        if (g.until <= Date.now() || !valid(g.token)) grants.delete(id);
      const pair = { task, lease };
      try {
        const until = Math.min(current.until, Date.now() + 12000);
        if (a.op === "take") {
          if (grants.has(lease)) return res.sendStatus(409);
          const { session, control } = await view({
            ...pair,
            op: "open",
            role: "control",
          });
          try {
            if (!control || !valid(token)) throw Error();
            const { epoch } = await view({ ...pair, op: "take", session });
            grants.set(lease, { token, tab: a.tab, session, epoch, until });
          } catch (e) {
            await view({ ...pair, op: "close", session });
            throw e;
          }
        } else {
          const g = grants.get(lease);
          if (!g || g.tab !== a.tab || g.token !== token)
            return res.sendStatus(409);
          const link = { ...pair, session: g.session };
          if (a.op === "beat") {
            const beat = await view({ ...link, op: "beat" });
            if (!beat.mine) throw Error();
            g.until = until;
          } else if (a.op === "resume") {
            await view({ ...link, op: "resume", epoch: g.epoch });
            grants.delete(lease);
            await view({ ...link, op: "close" });
          } else {
            if (
              !current.target.capabilities.includes(
                a.op === "tap" ? "tap" : "input",
              )
            )
              return res.sendStatus(409);
            if (a.op !== "tap" && a.op !== "type") return res.sendStatus(400);
            const action =
              a.op === "tap"
                ? { type: "tap", x: a.x, y: a.y }
                : { type: "type", text: a.text };
            await view({
              ...link,
              op: "input",
              epoch: g.epoch,
              ticket: randomUUID(),
              action,
            });
          }
        }
        return res.json({ ok: true });
      } catch {
        return res.sendStatus(409);
      }
    }
    if (
      !current.target.capabilities.includes(
        a.op === "screen" ? "screen" : "record",
      )
    )
      return res.sendStatus(409);
    const action =
      a.op === "screen"
        ? { type: "screen" }
        : {
            type: "record",
            state: a.op === "startRecording" ? "start" : "stop",
          };
    if (
      action.type === "record" &&
      !!current.recording === (action.state === "start")
    )
      return res.sendStatus(409);
    const { base64, recordingId } = await run("device_act", {
      task,
      lease,
      action,
    });
    if (a.op === "saveRecording") {
      if (!recordingId) return res.sendStatus(413);
      return res.json({ id: recordingId });
    }
    if (!valid(token)) return res.sendStatus(401);
    if (a.op === "screen") {
      const bytes = Buffer.from(base64, "base64");
      requireThat(
        bytes.length <= 12 * MB &&
          (base64.startsWith("iVBORw0KGgo") || base64.startsWith("/9j/")),
        "INVALID_FRAME",
      );
      return res
        .type(base64.startsWith("/9j/") ? "image/jpeg" : "image/png")
        .end(bytes);
    }
    res.json({ ok: true });
  });
  return router;
}

export function saveRecording(
  db: DatabaseSync,
  scope: string,
  task: string,
  lease: string,
  base64: string,
) {
  const bytes = Buffer.from(base64, "base64");
  requireThat(
    bytes.length <= 64 * MB && bytes.toString("ascii", 4, 8) === "ftyp",
    "INVALID_VIDEO",
  );
  const usage = db
    .prepare(
      "SELECT sum(length(body)) AS total,sum(CASE WHEN scope=? THEN length(body) ELSE 0 END) AS personal FROM clips",
    )
    .get(scope)!;
  if (
    Number(usage.personal) + bytes.length > 256 * MB ||
    Number(usage.total) + bytes.length > 4096 * MB
  )
    return null;
  const id = randomUUID();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("INSERT INTO clips VALUES(?,?,?,?,?)").run(
      scope,
      id,
      "video/mp4",
      Date.now(),
      bytes,
    );
    db.prepare("INSERT INTO replays VALUES(?,?,?,?)").run(
      scope,
      id,
      task,
      lease,
    );
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return id;
}
