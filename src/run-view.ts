import { z } from "zod";
import type { Router, RequestHandler } from "express";
import type { DatabaseSync } from "node:sqlite";
import type { Live } from "./qa/isolated.js";
import { browsers } from "./qa/humboldt.js";

const day = 86400000;
type Send = NonNullable<Parameters<Live["active"]>[1]>;
type Grant = { token: string; tab: string; until: number; ready: boolean };
type Screen = {
  send: Send;
  frame?: Buffer;
  time: number;
  grant?: Grant;
  busy?: boolean;
};
const pair = { target: z.enum(browsers), tab: z.uuid() };
const coord = z.number().min(0).max(1);
const command = z.union([
  z.strictObject({ ...pair, op: z.enum(["pause", "heartbeat", "resume"]) }),
  z.strictObject({ ...pair, op: z.literal("tap"), x: coord, y: coord }),
]);

// One coordinator owns the run. Only the worker writes images. Observers never
// issue a device action or renew a grant, even when requesting a new frame.
export function runViews(
  api: Router,
  db: DatabaseSync,
  body: RequestHandler,
  valid: (token: string) => boolean,
) {
  const active = new Map<string, Map<string, Screen | null>>();
  db.exec("CREATE TABLE IF NOT EXISTS qa_revoked(job TEXT PRIMARY KEY)");
  const owned = db.prepare(
    "SELECT id,status,created,summary FROM qa_beta WHERE id=? AND scope=? AND created>? AND NOT EXISTS (SELECT 1 FROM qa_revoked WHERE job=id)",
  );
  const expired = (g: Grant) => Date.now() >= g.until || !valid(g.token);
  function drop(screen: Screen) {
    if (!screen.grant) return;
    delete screen.grant;
    // The worker has an independent dead-man timer if this write fails.
    void screen.send("resume").catch(() => {});
  }
  function start(id: string): Live {
    const screens = new Map<string, Screen | null>();
    active.set(id, screens);
    const timer = setInterval(() => {
      if (!active.has(id)) {
        clearInterval(timer);
        return;
      }
      for (const s of screens.values())
        if (s?.grant && expired(s.grant)) drop(s);
    }, 1000);
    timer.unref();
    return {
      active(target, send) {
        if (!active.has(id)) return;
        screens.set(target, send ? { send, time: 0 } : null);
      },
      frame(target, jpeg) {
        const screen = screens.get(target);
        if (
          !screen ||
          jpeg.length > 4 * 1024 * 1024 ||
          !jpeg.startsWith("/9j/")
        )
          return;
        screen.frame = Buffer.from(jpeg, "base64");
        screen.time = Date.now();
      },
    };
  }
  function close(id: string) {
    const screens = active.get(id);
    active.delete(id);
    if (screens) {
      for (const s of screens.values()) if (s) drop(s);
      screens.clear();
    }
  }
  api.use("/runs/:id", (req, res, next) => {
    const row = owned.get(req.params.id, res.locals.scope, Date.now() - day);
    if (!row) return res.sendStatus(404);
    res.locals.job = row;
    next();
  });
  api.get("/runs/:id/view", (req, res) => {
    const { id, status, created, summary } = res.locals.job;
    const screens = active.get(id);
    res.json({
      id,
      status,
      expires: created + day,
      canRevoke: res.locals.member.role !== "viewer",
      canControl: !!screens && res.locals.member.role !== "viewer",
      summary: summary ? JSON.parse(summary) : null,
      profiles: browsers.map((target) => {
        const s = screens?.get(target),
          g = s?.grant;
        return {
          target,
          state: s
            ? "active"
            : s === null || status !== "running"
              ? "ended"
              : "waiting",
          frame: s?.time ?? 0,
          control: !g
            ? "agent"
            : g.ready &&
                !expired(g) &&
                g.token === res.locals.token &&
                g.tab === req.get("X-Viewer-Tab")
              ? "mine"
              : "other",
        };
      }),
    });
  });
  api.get("/runs/:id/frame/:target", (req, res) => {
    const bytes = active.get(req.params.id)?.get(req.params.target)?.frame;
    if (!bytes) return res.sendStatus(410);
    res.type("image/jpeg").end(bytes);
  });
  api.post("/runs/:id/revoke", (req, res) => {
    db.prepare("INSERT OR IGNORE INTO qa_revoked VALUES(?)").run(req.params.id);
    close(req.params.id);
    res.json({ ok: true });
  });
  api.post("/runs/:id/control", body, async (req, res) => {
    const input = command.safeParse(req.body);
    if (!input.success) return res.sendStatus(400);
    const a = input.data,
      token = res.locals.token;
    const screen = active.get(req.params.id)?.get(a.target);
    if (
      !screen ||
      screen.busy ||
      !valid(token) ||
      !owned.get(req.params.id, res.locals.scope, Date.now() - day)
    )
      return res.sendStatus(409);
    if (screen.grant && expired(screen.grant)) drop(screen);
    if (a.op === "pause") {
      if (screen.grant) return res.sendStatus(409);
      screen.grant = {
        token,
        tab: a.tab,
        until: Date.now() + 30000,
        ready: false,
      };
    }
    const g = screen.grant;
    if (!g || g.tab !== a.tab || g.token !== token) return res.sendStatus(409);
    screen.busy = true;
    try {
      const deadline = Date.now() + 30000;
      if (a.op === "tap") await screen.send("tap", a.x, a.y);
      else await screen.send(a.op);
      if (
        screen.grant !== g ||
        expired(g) ||
        active.get(req.params.id)?.get(a.target) !== screen
      )
        throw Error();
      if (a.op === "resume") delete screen.grant;
      else if (a.op !== "tap") {
        g.ready = true;
        g.until = deadline;
      }
      res.json({ ok: true });
    } catch {
      if (screen.grant === g) drop(screen);
      res.sendStatus(409);
    } finally {
      screen.busy = false;
    }
  });
  return { start, close };
}
