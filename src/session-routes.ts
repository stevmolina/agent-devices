// Routes for linked apps and computers, mounted under /api/v1 behind the
// bearer. None of them is an MCP tool.
import express from "express";
import { z } from "zod";
import type { Caller, LinkScope } from "./access.js";
import type { Event, Events } from "./events.js";
import type { HostFleet } from "./hosts.js";
import { requireScope } from "./links.js";
import type { Operations } from "./operations.js";
import { Fault, requireThat } from "./provider.js";
import { sendVideo } from "./video.js";
import type { Sessions } from "./sessions.js";

const pair = z.object({ task: z.uuid(), lease: z.uuid() });
const statuses: Record<string, number> = {
  NOT_FOUND: 404,
  SCOPE_REQUIRED: 403,
  DENIED: 403,
  HOST_TAKEN: 403,
  INVALID_VIDEO: 415,
  REPLAY_LIMIT: 413,
};

export function sessionRoutes({
  ops,
  sessions,
  events,
  hosts,
  authenticate,
  heartbeatMs = 15_000,
  recheckMs = 30_000,
}: {
  ops: Operations;
  sessions: Sessions;
  events: Events;
  hosts?: HostFleet;
  authenticate: (token: string) => Promise<Caller>;
  heartbeatMs?: number;
  recheckMs?: number;
}) {
  const router = express.Router();
  // Checked before any body is read.
  const scope =
    (name: LinkScope): express.RequestHandler =>
    (_req, res, next) => {
      requireScope(res.locals.caller, name);
      next();
    };
  router.get("/session/frame", scope("devices"), async (req, res) => {
    const { task, lease } = pair.parse(req.query);
    const frame = await sessions.frame(res.locals.caller.subject, task, lease);
    if (!frame) return void res.status(204).end();
    res.set("ETag", frame.etag);
    if (req.get("If-None-Match") === frame.etag)
      return void res.status(304).end();
    res.type(frame.type).end(frame.data);
  });
  router.post(
    "/session/control",
    scope("control"),
    express.json({ limit: "8kb" }),
    async (req, res) => {
      res.json(await sessions.input(res.locals.caller, req.body));
    },
  );
  router.get("/replays/:id", scope("replays"), (req, res) => {
    const { subject } = res.locals.caller as Caller;
    if (!sendVideo(ops.store, subject, String(req.params.id), req, res))
      res.status(404).json({ error: "NOT_FOUND" });
  });
  if (hosts) {
    router.post(
      "/host/poll",
      scope("host"),
      express.json({ limit: "12mb" }),
      async (req, res) => {
        const caller: Caller = res.locals.caller;
        const gone = new AbortController();
        res.on("close", () => gone.abort());
        const answer = await hosts.poll(
          caller.subject,
          caller.link!.id,
          req.body,
          gone.signal,
        );
        if (!gone.signal.aborted) res.json(answer);
      },
    );
    router.post(
      "/host/replay",
      scope("host"),
      express.raw({ type: "video/mp4", limit: "32mb", inflate: false }),
      async (req, res) => {
        const caller: Caller = res.locals.caller;
        const { task, lease } = pair.parse(req.query);
        const data: unknown = req.body;
        requireThat(
          Buffer.isBuffer(data) &&
            data.length >= 12 &&
            data.toString("ascii", 4, 8) === "ftyp",
          "INVALID_VIDEO",
        );
        const l = ops.store
          .get(caller.subject, task)
          .leases.find((l) => l.id === lease);
        requireThat(
          l && l.startedAt && hosts.holds(caller.subject, caller.link!.id, l),
          "NOT_FOUND",
        );
        res.status(201).json({
          id: await ops.attachReplay(caller.subject, task, lease, data),
        });
      },
    );
  }
  router.get("/events", scope("devices"), (req, res) => {
    const caller: Caller = res.locals.caller;
    const since = z.coerce
      .number()
      .int()
      .nonnegative()
      .optional()
      .parse(req.query.since ?? req.get("Last-Event-ID"));
    if (events.full(caller.subject))
      return void res.status(429).json({ error: "TOO_MANY_STREAMS" });
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const send = (e: Event) =>
      res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`);
    const stream = events.subscribe(caller.subject, since, send);
    // The first cursor, for a client that came without one.
    if (since === undefined) res.write(`id: ${stream.seq}\n\n`);
    else res.write(": open\n\n");
    const beat = setInterval(() => res.write(": ping\n\n"), heartbeatMs);
    const token = req.headers.authorization!.split(" ")[1];
    // A removed link or an expired token ends the stream.
    const recheck = setInterval(async () => {
      try {
        const now = await authenticate(token);
        requireThat(
          now.subject === caller.subject && now.link?.id === caller.link?.id,
          "DENIED",
        );
        requireScope(now, "devices");
      } catch {
        res.end();
      }
    }, recheckMs);
    res.on("close", () => {
      clearInterval(beat);
      clearInterval(recheck);
      stream.close();
    });
  });
  router.use(((err, _req, res, _next) => {
    if (res.headersSent) return void res.end();
    if (err instanceof Fault)
      return void res
        .status(statuses[err.message] ?? 409)
        .json({ error: err.message });
    const bad = err instanceof z.ZodError || err.status === 400;
    res
      .status(bad ? 400 : err.status === 413 ? 413 : 502)
      .json({ error: bad ? "INVALID_INPUT" : "OPERATION_FAILED" });
  }) as express.ErrorRequestHandler);
  return router;
}
