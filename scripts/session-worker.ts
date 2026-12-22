// One leased browser in a container with no network. Stdin takes commands and
// tunnel data, stdout gives frames, acks, tunnel requests and the video.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { access, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import express from "express";
import {
  chromium,
  devices,
  firefox,
  webkit,
  type BrowserContextOptions,
  type Page,
} from "playwright";
import type { Browser } from "../src/provider.js";
import {
  maxRecordBytes,
  maxTextBytes,
  maxVideoBytes,
  toWorker,
  videoChunkBytes,
  type FromWorker,
  type Input,
  type Open,
  type ToWorker,
} from "../src/qa/session-protocol.js";
import { proxy } from "../src/qa/tunnel.js";
import { maxFrameBytes, record, records } from "../src/qa/watch.js";

process.umask(0o077);

const send = (message: FromWorker) => process.stdout.write(record(message));
const stopping = Promise.withResolvers<void>();
let gone = false;
function orphaned() {
  if (gone) return;
  gone = true;
  stopping.resolve();
  // The dead-man timer: nobody is left to read, so never outlive this.
  setTimeout(() => process.exit(1), 5000);
}
process.stdout.on("error", orphaned);

const messages = records(process.stdin, maxRecordBytes);
// A worker that never gets its start must not stay.
const unstarted = setTimeout(() => process.exit(1), 30_000);
const start = toWorker.parse((await messages.next()).value);
if (start.type !== "start") process.exit(1);
clearTimeout(unstarted);
setTimeout(stopping.resolve, start.deadlineMs);
// Even a hung browser or transcode ends.
setTimeout(() => process.exit(1), start.deadlineMs + 150_000).unref();

const tunnel = await proxy(send);
let command: (message: ToWorker & { type: "command" }) => void = () => {};
const reading = (async () => {
  // Tunnel data must keep moving while a command waits for a page.
  for await (const item of messages) {
    const message = toWorker.parse(item);
    if (message.type === "tcp") tunnel.receive(message);
    else if (message.type === "stop") stopping.resolve();
    else if (message.type === "command") command(message);
  }
})()
  .catch(() => {})
  .finally(orphaned);

// The bundled Huerta app with a fresh in-memory database, on loopback.
async function huerta() {
  const root = resolve("artifacts/huerta");
  await access(resolve(root, "dist/index.html"));
  const load = (name: string) =>
    import(pathToFileURL(resolve(root, "server", name + ".ts")).href);
  const { Store } = await load("store");
  const { api } = await load("index");
  const backend = api(new Store(":memory:"));
  const app = express();
  app.use("/api", (req, res) => backend.emit("request", req, res));
  // Expo embeds pnpm paths in the exported font URLs.
  const fonts = "/assets/node_modules/.pnpm";
  app.use(fonts, express.static(resolve(root, "dist" + fonts)));
  app.use(express.static(resolve(root, "dist")));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  return "http://127.0.0.1:" + port;
}

function profile(name: Browser): BrowserContextOptions {
  if (name === "pixel" || name === "iphone") {
    const { defaultBrowserType, ...device } =
      devices[name === "pixel" ? "Pixel 5" : "iPhone 13"];
    return device;
  }
  return name === "compact"
    ? {
        viewport: { width: 320, height: 640 },
        isMobile: true,
        hasTouch: true,
      }
    : { viewport: { width: 1280, height: 800 } };
}

const dir = await mkdtemp(join(tmpdir(), "session-"));
const options = profile(start.browser);
const viewport = options.viewport!;
const engine =
  start.browser === "firefox"
    ? firefox
    : start.browser === "webkit" || start.browser === "iphone"
      ? webkit
      : chromium;
// Only the fixture on loopback skips the tunnel. Chromium also skips it for
// link-local addresses unless told not to, and the order of the rules counts.
const direct = "127.0.0.1,localhost";
const browser = await engine.launch({
  proxy: {
    server: "http://127.0.0.1:" + tunnel.port,
    bypass: engine === chromium ? "<-loopback>," + direct : direct,
  },
});
const context = await browser.newContext({
  ...options,
  locale: "en-US",
  acceptDownloads: false,
  recordVideo: { dir, size: viewport },
});
context.setDefaultTimeout(5000);
const page = await context.newPage();
const began = Date.now();
const video = page.video();
// One page is watched and recorded. A new tab opens in it instead.
context.on("page", async (popup) => {
  await popup.waitForLoadState("domcontentloaded").catch(() => {});
  const url = popup.url();
  await popup.close().catch(() => {});
  if (/^https?:/.test(url)) await page.goto(url).catch(() => {});
});
const app: { url?: Promise<string> } = {};
async function go(target: Open) {
  const url = "url" in target ? target.url : await (app.url ??= huerta());
  // A site that fails to load is still a session: its error page shows.
  await page
    .goto(url, { waitUntil: "domcontentloaded", timeout: 20_000 })
    .catch(() => {});
}

let last = "";
let capturing: Promise<void> | undefined;
function capture() {
  return (capturing ??= (async () => {
    // Skip a frame rather than queue behind a slow reader.
    if (gone || process.stdout.writableLength > 2 * maxFrameBytes) return;
    try {
      for (const quality of [55, 35, 15]) {
        const jpeg = await page.screenshot({
          type: "jpeg",
          quality,
          scale: "css",
          timeout: 3000,
        });
        if (jpeg.length > maxFrameBytes) continue;
        const hash = createHash("sha1").update(jpeg).digest("base64");
        if (hash === last) return;
        last = hash;
        send({ type: "frame", jpeg: jpeg.toString("base64") });
        return;
      }
    } catch {
      // A page that is navigating gives the next frame.
    }
  })().finally(() => {
    capturing = undefined;
  }));
}

async function captureAfterAction() {
  await capturing;
  await capture();
}

async function within<T>(work: Promise<T>, ms: number) {
  const timer = new AbortController();
  try {
    return await Promise.race([
      work,
      sleep(ms, undefined, { signal: timer.signal }).then(() => {
        throw Error("Too slow");
      }),
    ]);
  } finally {
    timer.abort();
  }
}

async function elements(on: Page) {
  const found = await on.evaluate(() => {
    const wanted =
      "a[href],button,input,select,textarea,summary,h1,h2,h3,label,[role],[onclick],[tabindex],[data-testid]";
    const list = [];
    for (const node of Array.from(
      document.querySelectorAll<HTMLElement>(wanted),
    )) {
      if (list.length >= 150) break;
      const box = node.getBoundingClientRect();
      if (
        box.width < 1 ||
        box.height < 1 ||
        box.bottom <= 0 ||
        box.right <= 0 ||
        box.top >= innerHeight ||
        box.left >= innerWidth ||
        getComputedStyle(node).visibility !== "visible"
      )
        continue;
      const field = node as HTMLInputElement;
      const name = (
        node.getAttribute("aria-label") ||
        (field.type === "password" ? "" : node.innerText || field.value) ||
        field.placeholder ||
        node.title ||
        ""
      )
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120);
      const id = node.getAttribute("data-testid")?.slice(0, 120);
      if (!name && !id) continue;
      list.push({
        role: node.getAttribute("role") || node.tagName.toLowerCase(),
        name,
        ...(id && { id }),
        // The part on screen, so its middle can always be tapped.
        x: Math.round(Math.max(0, box.x)),
        y: Math.round(Math.max(0, box.y)),
        width: Math.floor(Math.min(innerWidth, box.right) - Math.max(0, box.x)),
        height: Math.floor(
          Math.min(innerHeight, box.bottom) - Math.max(0, box.y),
        ),
      });
    }
    return list;
  });
  // Stay inside the record bound.
  while (JSON.stringify(found).length > maxTextBytes / 2) found.pop();
  return JSON.stringify(found);
}

const keys: Record<string, string> = {
  enter: "Enter",
  return: "Enter",
  tab: "Tab",
  escape: "Escape",
  esc: "Escape",
  backspace: "Backspace",
  delete: "Delete",
  space: "Space",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  pageup: "PageUp",
  pagedown: "PageDown",
  home: "Home",
  end: "End",
};

async function act(a: Input): Promise<string | undefined> {
  switch (a.type) {
    case "tap":
      if (options.hasTouch) await page.touchscreen.tap(a.x, a.y);
      else await page.mouse.click(a.x, a.y);
      return;
    case "drag":
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      for (let step = 1; step <= 10; step++) {
        await page.waitForTimeout(a.duration / 10);
        await page.mouse.move(
          a.x + ((a.endX - a.x) * step) / 10,
          a.y + ((a.endY - a.y) * step) / 10,
        );
      }
      await page.mouse.up();
      return;
    case "scroll":
      // Mobile WebKit has no wheel, so scroll what is under the point.
      await page.evaluate(({ x, y, direction, amount }) => {
        const down = direction === "up" || direction === "down";
        const delta =
          direction === "up" || direction === "left" ? -amount : amount;
        let node = document.elementFromPoint(x, y);
        for (; node; node = node.parentElement) {
          const style = getComputedStyle(node);
          const flow = down ? style.overflowY : style.overflowX;
          if (
            /auto|scroll/.test(flow) &&
            (down
              ? node.scrollHeight > node.clientHeight
              : node.scrollWidth > node.clientWidth)
          )
            break;
        }
        (node ?? document.scrollingElement)?.scrollBy({
          left: down ? 0 : delta,
          top: down ? delta : 0,
          behavior: "instant",
        });
      }, a);
      return;
    case "type":
      await page.keyboard.type(a.text);
      return;
    case "press-key": {
      const key = keys[a.key] ?? (a.key.length === 1 ? a.key : undefined);
      if (!key) throw Error("Unknown key");
      const modifier =
        a.modifier === "command"
          ? "Control+"
          : a.modifier === "shift"
            ? "Shift+"
            : "";
      await page.keyboard.press(modifier + key);
      return;
    }
    case "open-url":
      await go({ url: a.url });
      return;
    case "inspect": {
      const tree = await page.locator("body").ariaSnapshot({ timeout: 3000 });
      return [page.url(), await page.title(), tree].join("\n").slice(0, 16000);
    }
    case "elements":
      return elements(page);
    case "info":
      return JSON.stringify({
        width: viewport.width,
        height: viewport.height,
        browser: start.type === "start" ? start.browser : "",
        url: page.url().slice(0, 2048),
      });
  }
}

const running = (async () => {
  await go(start.open);
  send({ type: "ready", ...viewport });
  await capture();
  // Commands run in order. Each ack comes after a fresh frame.
  let queue = Promise.resolve();
  command = ({ id, action }) => {
    queue = queue.then(async () => {
      try {
        // A page that hangs must not hold the commands behind this one.
        const text = await within(act(action), 24_000);
        await within(
          page.evaluate(
            () =>
              new Promise<void>((done) =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => done()),
                ),
              ),
          ),
          1000,
        ).catch(() => {});
        await captureAfterAction();
        send({ type: "ack", id, ...(text !== undefined && { text }) });
      } catch {
        send({ type: "ack", id, error: "The browser could not do that" });
      }
    });
  };
  // At most four frames a second, and only when the picture changed.
  return setInterval(() => void capture(), 250);
})();

let frames: NodeJS.Timeout | undefined;
await Promise.race([
  running.then((timer) => {
    frames = timer;
    return stopping.promise;
  }),
  stopping.promise,
]);
clearInterval(frames);

// mp4 plays everywhere. The bit rate keeps a long session under the limit.
async function recording() {
  await context.close();
  const source = await video!.path();
  const target = join(dir, "replay.mp4");
  const seconds = Math.max(1, (Date.now() - began) / 1000);
  const rate = Math.floor((maxVideoBytes * 8 * 0.85) / seconds / 1000);
  const kbps = Math.max(32, Math.min(2000, rate));
  await browser.close();
  try {
    await promisify(execFile)(
      "ffmpeg",
      [
        ...["-nostdin", "-v", "error", "-y", "-i", source, "-an"],
        ...["-vf", "fps=10,pad=ceil(iw/2)*2:ceil(ih/2)*2"],
        ...["-c:v", "libx264", "-preset", "veryfast", "-crf", "28"],
        ...["-maxrate", kbps + "k", "-bufsize", 2 * kbps + "k"],
        ...["-threads", "2", "-pix_fmt", "yuv420p"],
        ...["-movflags", "+faststart", target],
      ],
      { timeout: 100_000 },
    );
    if ((await stat(target)).size <= maxVideoBytes)
      return { mime: "video/mp4" as const, data: await readFile(target) };
  } catch {
    // Keep the original below.
  }
  return (await stat(source)).size <= maxVideoBytes
    ? { mime: "video/webm" as const, data: await readFile(source) }
    : undefined;
}

if (!gone) {
  const saved = await recording().catch(() => undefined);
  for (let at = 0; saved && at < saved.data.length; at += videoChunkBytes)
    if (
      !process.stdout.write(
        record({
          type: "video",
          data: saved.data
            .subarray(at, at + videoChunkBytes)
            .toString("base64"),
        }),
      )
    )
      await once(process.stdout, "drain");
  await new Promise((done) =>
    process.stdout.write(
      record({ type: "done", mime: saved?.mime ?? null }),
      done,
    ),
  );
}
await browser.close().catch(() => {});
await rm(dir, { recursive: true, force: true }).catch(() => {});
tunnel.close();
process.stdin.destroy();
await reading;
process.exit(0);
