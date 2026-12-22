import { readFile } from "node:fs/promises";
import express from "express";
import { randomBytes } from "node:crypto";
import { studioAssets, studioRoot } from "./studio-web.js";
import { z } from "zod";
import { type Command } from "./schema.js";
import { requireThat } from "./provider.js";

const slots = {
  mac: ["macos", "vm"],
  dell: ["windows", "vm"],
  thinkpad: ["linux", "vm"],
  iphone: ["ios", "simulator", "iphone"],
  se: ["ios", "simulator", "iphone"],
  ipad: ["ios", "simulator", "ipad"],
  galaxy: ["android", "emulator", "phone"],
  pixel: ["android", "emulator", "phone"],
  tab: ["android", "emulator", "tablet"],
} as const;
const dimension = z.int().positive().max(16000);
const binding = z.strictObject({
  task: z.uuid(),
  lease: z.uuid(),
  role: z.enum(["watch", "control"]).optional(),
  touch: z.tuple([dimension, dimension]).optional(),
});
const bindings = z.partialRecord(
  z.enum(Object.keys(slots) as (keyof typeof slots)[]),
  binding,
);
const request = z.strictObject({
  slot: z.string(),
  tap: z.tuple([z.number().min(0).lt(1), z.number().min(0).lt(1)]).optional(),
});
type Call = (op: Command, args: object) => Promise<unknown>;
const status = z.object({
  task: z.uuid(),
  leases: z.array(
    z.object({
      lease: z.uuid(),
      state: z.string(),
      until: z.number(),
      // Providers add fields of their own to a target, so ignore the rest.
      target: z.object({
        os: z.string(),
        kind: z.string(),
        model: z.string().optional(),
        capabilities: z.array(z.string()),
      }),
    }),
  ),
});

export function linkedScreens(raw: unknown, call: Call) {
  const links = bindings.parse(raw);
  const tasks = Object.values(links).map((l) => l!.task);
  requireThat(
    tasks.length > 0 && new Set(tasks).size === tasks.length,
    "INVALID_BINDINGS",
  );
  return async (input: unknown) => {
    const { slot, tap } = request.parse(input);
    requireThat(Object.hasOwn(links, slot), "NOT_LINKED");
    const key = slot as keyof typeof slots;
    const { task, lease, touch } = links[key]!;
    const info = status.parse(await call("task_status", { task }));
    const current = info.leases.at(-1);
    requireThat(info.task === task && current?.lease === lease, "STALE_LEASE");
    requireThat(
      current.state === "ready" && current.until > Date.now(),
      "LEASE_NOT_READY",
    );
    const { os, kind, model, capabilities } = current.target;
    const [system, mode, profile] = slots[key];
    requireThat(
      os === system &&
        (kind === mode || (os === "android" && kind === "container")) &&
        (model ??
          (os === "ios"
            ? "iphone"
            : os === "android"
              ? "phone"
              : undefined)) === profile,
      "WRONG_TARGET",
    );
    requireThat(capabilities.includes("screen"), "NO_SCREEN");
    const control =
      !["macos", "android"].includes(os) &&
      !links[key]!.role &&
      !!touch &&
      capabilities.includes("tap");
    if (tap) {
      requireThat(control && touch, "READ_ONLY");
      await call("device_act", {
        task,
        lease,
        action: {
          type: "tap",
          x: Math.floor(tap[0] * touch[0]),
          y: Math.floor(tap[1] * touch[1]),
        },
      });
      return { ok: true };
    }
    const { base64 } = z
      .object({ base64: z.string().max(24000000) })
      .parse(
        await call("device_act", { task, lease, action: { type: "screen" } }),
      );
    const frame = Buffer.from(base64, "base64");
    const mime =
      frame.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
        ? "image/png"
        : frame.subarray(0, 3).toString("hex") === "ffd8ff"
          ? "image/jpeg"
          : null;
    requireThat(mime, "INVALID_FRAME");
    return {
      image: "data:" + mime + ";base64," + frame.toString("base64"),
      control,
      until: current.until,
      label: [os, model, kind].filter(Boolean).join(" "),
    };
  };
}
export async function serveViewer(
  raw: unknown,
  call: Call,
  remote?: (body: object) => Promise<any>,
) {
  const links = bindings.parse(raw);
  const interactive = Object.entries(links)
    .filter(
      ([slot, l]) =>
        (remote || l.role || l.touch) &&
        ["mac", "pixel", "galaxy", "tab"].includes(slot),
    )
    .map(([slot]) => slot);
  const sessions = new Map<string, string>();
  const read = linkedScreens(raw, call);
  const app = express();
  const key = randomBytes(32).toString("hex");
  // A separate capability for Studio cannot authorize taps on /frame.
  const watchKey = randomBytes(32).toString("hex");
  let origin = "";
  app.use((req, res, next) => {
    res.set({
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'self'; frame-ancestors 'none'; img-src 'self' data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'",
      "X-Content-Type-Options": "nosniff",
    });
    if ("http://" + req.headers.host !== origin)
      return void res.sendStatus(403);
    next();
  });
  const page = await readFile(studioRoot + "index.html", "utf8");
  const names = Object.keys(bindings.parse(raw)).join(",");
  app.get("/live", (_, res) =>
    res.send(
      page.replace(
        "<head>",
        '<head><meta name="slots" content="' +
          names +
          '"><meta name="interactive" content="' +
          interactive.join(",") +
          '">',
      ),
    ),
  );
  app.post("/remote", express.json({ limit: "48kb" }), async (req, res) => {
    if (
      req.headers.origin !== origin ||
      req.get("x-view-key") !== key ||
      !remote
    )
      return void res.sendStatus(403);
    try {
      const { slot, ...input } = req.body;
      requireThat(interactive.includes(slot), "DENIED");
      const {
        task,
        lease,
        role = links[slot as keyof typeof slots]!.touch ? "control" : "watch",
      } = links[slot as keyof typeof slots]!;
      if (input.op === "open") {
        const result = await remote({ task, lease, role, op: "open" });
        const [os, , profile] = slots[slot as keyof typeof slots];
        requireThat(
          result.target.os === os &&
            (os !== "android" || (result.target.model ?? "phone") === profile),
          "WRONG_TARGET",
        );
        sessions.set(result.session, slot);
        res.json(result);
      } else {
        requireThat(sessions.get(input.session) === slot, "DENIED");
        requireThat(
          role === "control" ||
            ["beat", "close", "frame", "offer"].includes(input.op),
          "DENIED",
        );
        const result = await remote({ ...input, task, lease });
        if (input.op === "close") sessions.delete(input.session);
        res.json(result);
      }
    } catch (e) {
      res.sendStatus(e instanceof Error && e.message === "BUSY" ? 409 : 403);
    }
  });
  const dashboardOrigins = new Set([
    "https://shiply.mcpbox.dev",
    "https://shiplymcp.vercel.app",
    "https://agent-devices.vercel.app",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
  ]);
  app.all("/watch", (req, res, next) => {
    const from = req.headers.origin;
    if (!from || !dashboardOrigins.has(from)) return void res.sendStatus(403);
    res.vary("Origin");
    res.set({
      "Access-Control-Allow-Origin": from,
      "Access-Control-Allow-Headers": "content-type, x-watch-key",
      "Access-Control-Allow-Methods": "POST",
      "Access-Control-Allow-Private-Network": "true",
    });
    if (req.method === "OPTIONS") return void res.sendStatus(204);
    if (req.method !== "POST" || req.get("x-watch-key") !== watchKey)
      return void res.sendStatus(403);
    next();
  });
  const watch = z.strictObject({ slot: z.string().optional() });
  const json = express.json({ limit: "1kb" });
  app.post("/frame", json, (req, res) => {
    if (req.headers.origin !== origin || req.get("x-view-key") !== key)
      return void res.sendStatus(403);
    return respond(req.body, res, false);
  });
  app.post("/watch", json, (req, res) => respond(req.body, res, true));
  async function respond(
    body: unknown,
    res: express.Response,
    readOnly: boolean,
  ) {
    try {
      if (readOnly) {
        const data = watch.safeParse(body);
        if (!data.success) return void res.sendStatus(400);
        if (!data.data.slot) return void res.json({ slots: names.split(",") });
        const frame = await read(data.data);
        return void res.json({ ...frame, control: false });
      }
      requireThat(!interactive.includes(request.parse(body).slot), "DENIED");
      res.json(await read(body));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      res.status(409).json({
        error: [
          "NOT_LINKED",
          "STALE_LEASE",
          "LEASE_NOT_READY",
          "WRONG_TARGET",
          "NO_SCREEN",
          "READ_ONLY",
          "INVALID_FRAME",
        ].includes(message)
          ? message
          : "UNAVAILABLE",
      });
    }
  }
  app.use(studioAssets(false));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error();
  origin = "http://127.0.0.1:" + addr.port;
  return { server, origin, key, watchCode: addr.port + "." + watchKey };
}
