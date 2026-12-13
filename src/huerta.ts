import express from "express";
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir, realpath, lstat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { crc32 } from "node:zlib";
import { z } from "zod";
import { id, target, verdict } from "./qa/contract.js";
import { studioRoot } from "./studio-web.js";

// Read only the QA fields needed for display. Never forward launch instructions,
// environment, logs, checks, user input, or an artifact path from run.json.
const runId = /^run-\d{14}-[a-f0-9]{8}$/;
const manifest = z.object({
  id: z.string().regex(runId),
  app: z.object({ id, revision: z.string().regex(/^[a-f0-9]{7,64}$/) }),
  startedAt: z.iso.datetime(),
  status: z.enum(["running", "finished", "interrupted"]),
  cases: z.array(
    z.object({
      id,
      steps: z.array(z.object({ id, title: z.string().max(150) })),
    }),
  ),
  cells: z.array(
    z.object({
      caseId: id,
      target,
      environment: z.object({ os: z.string(), kind: z.string() }).optional(),
      status: z.enum(["queued", "running", "finished"]),
      verdict: verdict.optional(),
      attempts: z.array(
        z.object({
          number: z.int().positive(),
          startedAt: z.iso.datetime(),
          video: z.string().optional(),
          videoDigest: z.string().optional(),
          steps: z.array(
            z.object({
              id,
              status: z.enum(["done", "blocked", "not-run"]),
              screenshot: z.string().optional(),
            }),
          ),
        }),
      ),
    }),
  ),
});
const actors = ["malena", "tomas", ""] as const;
type Actor = (typeof actors)[number];
const names = { malena: "Malena", tomas: "Tomás", "": "" };
const apps = new Set([
  "huerta-local",
  "huerta-android-chrome",
  "huerta-android-warm",
  "huerta-android-apk",
  "huerta-ios",
]);
const sha = (data: Buffer | string) =>
  createHash("sha256").update(data).digest("hex");
const mb = 1024 * 1024;

// Reject links anywhere inside the configured source, special files and
// changing files. Validate the open handle before reading any bytes.
async function file(path: string, limit: number, read = true) {
  if ((await realpath(path)) !== path) throw Error();
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await handle.stat();
    const current = await lstat(path);
    if (
      current.ino !== stat.ino ||
      current.dev !== stat.dev ||
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size < 1 ||
      stat.size > limit ||
      (await realpath(path)) !== path
    )
      throw Error();
    const data = Buffer.alloc(read ? stat.size : 0);
    if (read && (await handle.read(data)).bytesRead !== data.length)
      throw Error();
    if (read && (await handle.stat()).ctimeMs !== stat.ctimeMs) throw Error();
    return { data, at: stat.mtime.toISOString() };
  } finally {
    await handle.close();
  }
}

function validCapture(png: Buffer) {
  if (
    png.length < 45 ||
    png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
    png.readUInt32BE(8) !== 13 ||
    png.toString("latin1", 12, 16) !== "IHDR"
  )
    return false;
  const pixels = png.readUInt32BE(16) * png.readUInt32BE(20);
  if (!pixels || pixels > 32e6) return false;
  let hasImage = false;
  for (let offset = 8; offset + 12 <= png.length;) {
    const size = png.readUInt32BE(offset);
    const end = offset + 8 + size;
    if (
      end + 4 > png.length ||
      crc32(png.subarray(offset + 4, end)) !== png.readUInt32BE(end)
    )
      return false;
    const kind = png.toString("latin1", offset + 4, offset + 8);
    if (kind === "IDAT" && size) hasImage = true;
    if (kind === "IEND") return hasImage && !size && end + 4 === png.length;
    offset = end + 4;
  }
  return false;
}

function source(base: string, actor: Actor) {
  return join(base + (actor ? "-" + actor : ""), "runs");
}
async function sessions(base: string, actor: Actor, key: string) {
  const root = join(source(base, actor), key);
  const raw = await file(join(root, "run.json"), 2 * mb);
  const run = manifest.parse(JSON.parse(raw.data.toString()));
  if (
    run.id !== key ||
    (actor ? run.app.id !== "huerta-pair" : !apps.has(run.app.id))
  )
    return [];
  const rows = [];
  for (const cell of run.cells) {
    const { caseId, target } = cell;
    if (
      actor &&
      (caseId !== actor ||
        target !== (actor === "malena" ? "web-iphone" : "web-pixel"))
    )
      continue;
    // Never forward arbitrary environment strings, paths or host details.
    const desktopOS =
      cell.environment?.kind === "browser" &&
      ["web-chromium", "web-firefox", "web-webkit"].includes(target)
        ? /^(darwin|linux|win32)(?: |$)/.exec(cell.environment.os)?.[1]
        : undefined;
    const task = run.cases.find((c) => c.id === caseId);
    const attempt = cell.attempts.at(-1);
    if (
      !task ||
      !attempt ||
      !attempt.steps.every((s, i) => s.id === task.steps[i]?.id)
    )
      continue;
    const session = [key, caseId, target, attempt.number].join("/");
    const folder = [caseId, target, attempt.number].join("/");
    const step = attempt.steps.findLast(
      (s) =>
        s.status !== "not-run" && s.screenshot === folder + "/" + s.id + ".png",
    );
    const movie = target.startsWith("web-") ? "video.webm" : "video.mp4";
    const video =
      cell.status === "finished" &&
      attempt.video === folder + "/" + movie &&
      /^[a-f0-9]{64}$/.test(attempt.videoDigest ?? "");
    const frame = step ? join(root, folder, step.id + ".png") : undefined;
    const at = frame
      ? (await file(frame, 8 * mb, false).catch(() => null))?.at
      : undefined;
    const status =
      cell.status === "finished"
        ? (cell.verdict ?? "incomplete")
        : run.status === "running"
          ? cell.status
          : "interrupted";
    const current = attempt.steps.findLast((s) => s.status !== "not-run");
    rows.push({
      view: {
        session,
        runId: key,
        caseId,
        target,
        desktopOS,
        attempt: attempt.number,
        actor: names[actor],
        androidBrowser: run.app.id === "huerta-android-chrome",
        revision: run.app.revision.slice(0, 9),
        started: attempt.startedAt,
        status,
        updated: raw.at,
        done: attempt.steps.filter((s) => s.status === "done").length,
        total: task.steps.length,
        title:
          task.steps.find(
            (s) =>
              s.id === current?.id &&
              /^[\p{L}\p{N} ·¿?¡!,.()–-]{1,90}$/u.test(s.title),
          )?.title ?? current?.id,
        at,
        frame: at ? sha(session + "/" + step!.id + "/" + at) : undefined,
        replay: video ? sha(session + "/" + attempt.videoDigest) : undefined,
      },
      frame,
      movie: join(root, folder, movie),
      digest: attempt.videoDigest,
    });
  }
  return rows;
}

export function huertaFeed(
  basePath: string,
  authorize: (req: express.Request, res: express.Response) => boolean,
) {
  const base = resolve(basePath);
  const router = express.Router();
  router.use((req, res, next) => {
    res.set({
      "Cache-Control": "private, no-store",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    });
    if (
      req.method !== "GET" ||
      req.get("Sec-Fetch-Site") !== "same-origin" ||
      !authorize(req, res)
    )
      return res.sendStatus(403);
    next();
  });
  const recent = async (actor: Actor) => {
    const dir = source(base, actor);
    if ((await realpath(dir).catch(() => null)) !== dir) return [];
    const keys = (await readdir(dir))
      .filter((k) => runId.test(k))
      .sort()
      .reverse()
      .slice(0, 24);
    return (
      await Promise.all(
        keys.map((k) => sessions(base, actor, k).catch(() => [])),
      )
    ).flat();
  };
  router.get("/", async (_req, res) => {
    const rows = (await Promise.all(actors.map(recent))).flat();
    res.json(rows.map((r) => r.view));
  });
  router.get("/:key/:asset", async (req, res) => {
    const { key, asset } = req.params;
    if (!runId.test(key) || !/^[a-f0-9]{64}$/.test(asset))
      return res.sendStatus(404);
    for (const actor of actors) {
      const rows = await sessions(base, actor, key).catch(() => []);
      for (const row of rows) {
        if (row.view.frame === asset && row.frame) {
          const capture = await file(row.frame, 8 * mb);
          const png = capture.data;
          if (capture.at !== row.view.at || !validCapture(png)) throw Error();
          return res.type("png").send(png);
        }
        if (row.view.replay === asset) {
          const { data } = await file(row.movie, 96 * mb);
          const mp4 = row.movie.endsWith(".mp4");
          if (
            sha(data) !== row.digest ||
            (mp4
              ? data.toString("ascii", 4, 8) !== "ftyp"
              : data.subarray(0, 4).toString("hex") !== "1a45dfa3")
          )
            throw Error();
          return res.type(mp4 ? "video/mp4" : "video/webm").send(data);
        }
      }
    }
    res.sendStatus(404);
  });
  router.use(((_err, _req, res, _next) =>
    res.sendStatus(404)) as express.ErrorRequestHandler);
  return router;
}

// This listener is separate from the public demo, hosted viewer and vault.
export function huertaStudio(base: string) {
  const app = express();
  const key = randomBytes(32).toString("base64url");
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    const host = "127.0.0.1:" + req.socket.localPort;
    if (
      req.socket.remoteAddress !== "127.0.0.1" ||
      req.get("Host") !== host ||
      (req.get("Origin") && req.get("Origin") !== "http://" + host)
    )
      return res.sendStatus(403);
    res.set({
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        "default-src 'self'; img-src 'self' blob:; media-src blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    });
    next();
  });
  app.use(
    "/huerta-api",
    huertaFeed(base, (req) => req.get("X-Studio") === key),
  );
  app.get(["/", "/huerta"], (_req, res) =>
    res.type("html")
      .send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Huerta · Shiply Studio</title>
  <link rel="icon" href="/assets/shiply.svg"><link rel="stylesheet" href="/brand.css"><link rel="stylesheet" href="/report.css"><link rel="stylesheet" href="/device-frames.css"><link rel="stylesheet" href="/huerta.css">
  <header class="huerta-bar"><span class="brand"><span class="mark"></span>Shiply</span> Studio / Live devices <span>Private · This Mac</span></header>
  <main id="huerta" data-binding="${key}"></main><script type="module" src="/huerta.js"></script></html>`),
  );
  app.get(
    /^\/(?:huerta\.js|(?:huerta|brand|report|device-frames)\.css|assets\/(?:shiply\.svg|inter\.woff2|lake\.jpg))$/,
    (req, res) =>
      res.sendFile(req.path.slice(1), {
        root: studioRoot,
        cacheControl: false,
      }),
  );
  return app;
}
