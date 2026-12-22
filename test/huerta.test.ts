import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  renameSync,
} from "node:fs";
import { chromium } from "playwright";
import { huertaStudio } from "../src/huerta.js";
import { fixture } from "./studio-fixture.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const runId = "run-20261213202454-abcd4321";
function source(t: TestContext) {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "huerta-")));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const root = join(tmp, "qa");
  const dir = join(root + "-malena", "runs", runId);
  const path = "malena/web-iphone/1";
  const frame = join(dir, path, "confirm.png");
  const movie = join(dir, path, "video.webm");
  mkdirSync(join(dir, path), { recursive: true });
  writeFileSync(frame, png);
  const start = new Date().toISOString();
  const attempt = {
    number: 1,
    startedAt: start,
    steps: [
      { id: "confirm", status: "done", screenshot: path + "/confirm.png" },
    ],
    video: path + "/video.webm",
    videoDigest: createHash("sha256").update("unrelated").digest("hex"),
  };
  const run = {
    id: runId,
    app: {
      id: "huerta-pair",
      revision: "1234567890",
      launch: { secret: "private-input" },
    },
    status: "running",
    startedAt: start,
    cases: [{ id: "malena", steps: [{ id: "confirm", title: "Confirm" }] }],
    cells: [
      {
        caseId: "malena",
        target: "web-iphone",
        status: "running",
        verdict: "passed",
        attempts: [attempt],
      },
    ],
  };
  const save = () => writeFileSync(join(dir, "run.json"), JSON.stringify(run));
  save();
  return { root, dir, frame, movie, run, attempt, save };
}

test("Local Studio only serves scoped, current Huerta captures to its own tab", async (t) => {
  const { root, dir, frame, movie, run, attempt, save } = source(t);
  const server = huertaStudio(root).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
  });
  const address = server.address();
  assert(address && typeof address !== "string");
  const base = "http://127.0.0.1:" + address.port;
  const page = await fetch(base + "/huerta");
  const html = await page.text();
  assert.match(html, /href="\/device-frames\.css"/);
  assert.equal((await fetch(base + "/device-frames.css")).status, 200);
  const key = html.match(/data-binding="([^"]+)"/)![1];
  const headers = { "X-Studio": key, "Sec-Fetch-Site": "same-origin" };
  const get = (path = "", extra = {}) =>
    fetch(base + "/huerta-api" + path, { headers: { ...headers, ...extra } });
  const read = async () => (await get()).json();
  assert.equal((await fetch(base + "/huerta-api")).status, 403);
  assert.equal((await get("", { "X-Studio": "other" })).status, 403);
  assert.equal((await get("", { "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal(
    (await get("", { Origin: "https://other.example" })).status,
    403,
  );
  for (const path of [
    "/dashboard?demo=1",
    "/runs/" + runId + "/run.json",
    "/report.html",
    "/sample.js",
  ])
    assert.equal((await fetch(base + path)).status, 404);
  const [row] = await read();
  assert.equal(row.status, "running");
  assert.equal(row.actor, "Malena");
  assert.equal(row.session, runId + "/malena/web-iphone/1");
  assert.equal(row.replay, undefined);
  assert(!JSON.stringify(row).includes("private-input"));
  assert(!JSON.stringify(row).includes(root));
  const path = "/" + runId + "/" + row.frame;
  const response = await get(path);
  assert.match(response.headers.get("cache-control")!, /no-store/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  assert.equal((await get(path, { "X-Studio": "" })).status, 403);
  assert.equal((await get(path.replace("abcd", "bbbb"))).status, 404);
  run.status = "finished";
  run.cells[0].status = "finished";
  save();
  const [final] = await read();
  assert.equal(final.status, "passed");
  writeFileSync(movie, Buffer.from("1a45dfa300", "hex"));
  assert.equal((await get("/" + runId + "/" + final.replay)).status, 404);
  attempt.steps[0].screenshot = "../private.png";
  save();
  assert.equal((await get(path)).status, 404);
  attempt.steps[0].screenshot = "malena/web-iphone/1/confirm.png";
  save();
  writeFileSync(frame, "plaintext");
  assert.equal(
    (await get("/" + runId + "/" + (await read())[0].frame)).status,
    404,
  );
  rmSync(frame);
  symlinkSync(movie, frame);
  assert.equal((await read())[0].frame, undefined);
  run.app.id = "other";
  save();
  assert.deepEqual(await read(), []);
  run.app.id = "huerta-pair";
  run.id = "run-20261213202454-abcd4322";
  save();
  assert.deepEqual(await read(), []);
  run.id = runId;
  save();
  renameSync(dir, root);
  symlinkSync(root, dir);
  assert.deepEqual(await read(), []);
});

test("Signed-in Live devices isolates Huerta by user, org and tab, away from demo and bookings", async (t) => {
  const { root, run } = source(t);
  // Same browser, distinct desktop operating systems. Do not expose OS details.
  for (const [os, id] of [
    ["darwin", "run-20261213202455-abcd4321"],
    ["linux", "run-20261213202456-abcd4321"],
  ]) {
    const dir = join(root, "runs", id);
    const path = "rooms/web-chromium/1/confirm.png";
    mkdirSync(join(dir, "rooms/web-chromium/1"), { recursive: true });
    writeFileSync(join(dir, path), png);
    const desktop = structuredClone(run);
    desktop.id = id;
    desktop.app.id = "huerta-local";
    desktop.cells[0].caseId = desktop.cases[0].id = "rooms";
    desktop.cells[0].target = "web-chromium";
    desktop.cells[0].attempts[0].steps[0].screenshot = path;
    Object.assign(desktop.cells[0], {
      environment: { kind: "browser", os: os + " private-version" },
    });
    writeFileSync(join(dir, "run.json"), JSON.stringify(desktop));
  }
  const { base, stats, close } = await fixture(0, [], {
    root,
    subject: "alice",
    org: "one",
  });
  t.after(close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const endpoint = base + "/studio-api/huerta";
  assert.equal((await fetch(endpoint)).status, 401);
  const login = async (code: string) => {
    const ctx = await browser.newContext({ baseURL: base });
    const start = await ctx.request.get("/studio-api/login", {
      maxRedirects: 0,
    });
    const state = new URL(start.headers().location).searchParams.get("state")!;
    const end = await ctx.request.get("/studio-api/callback", {
      params: { code, state },
      maxRedirects: 0,
    });
    assert.equal(end.status(), 303);
    const data = await (await ctx.request.get("/studio-api/workspace")).json();
    const read = (path = "", binding = data.binding) =>
      ctx.request.get(endpoint + path, {
        headers: { "X-Studio": binding, "Sec-Fetch-Site": "same-origin" },
      });
    return { ctx, read, data };
  };
  const owner = await login("alice.one");
  assert.equal(owner.data.huerta, true);
  const rows = await (await owner.read()).json();
  const [row] = rows;
  assert(!JSON.stringify(rows).includes("private-version"));
  assert.deepEqual(
    rows
      .slice(1)
      .map((r: { desktopOS: string }) => r.desktopOS)
      .sort(),
    ["darwin", "linux"],
  );
  const path = "/" + runId + "/" + row.frame;
  assert.equal((await owner.read(path)).status(), 200);
  assert.equal((await owner.read(path, "wrong")).status(), 403);
  for (const who of ["alice.two", "bob.one"]) {
    const other = await login(who);
    assert.equal(other.data.huerta, undefined);
    assert.equal((await other.read()).status(), 403);
    assert.equal((await other.read(path)).status(), 403);
  }
  const page = await owner.ctx.newPage();
  page.setDefaultTimeout(8000);
  const reads: string[] = [];
  page.on("request", (req) => {
    if (req.url().startsWith(endpoint)) reads.push(req.url());
  });
  await page.goto("/dashboard?demo=1#live");
  await page.locator("#create").waitFor();
  assert.equal(await page.locator(".huerta").count(), 0);
  assert.deepEqual(reads, []);
  await page.goto("/dashboard#linux");
  const capture = page.locator(
    ".huerta article.iphone .shell .view img:visible",
  );
  await capture.waitFor();
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 800 });
    assert(
      await capture.evaluate((img) => {
        const screen = img.closest(".h-screen")!.getBoundingClientRect();
        const shell = img.closest(".shell")!.getBoundingClientRect();
        return (
          shell.width > 100 &&
          shell.left >= screen.left &&
          shell.right <= screen.right &&
          shell.top >= screen.top &&
          shell.bottom <= screen.bottom &&
          getComputedStyle(img).objectFit === "contain"
        );
      }),
    );
  }
  assert.equal(await page.locator(".huerta .iphone code").textContent(), runId);
  for (const [device, os] of [
    ["mac", "Mac"],
    ["thinkpad", "Linux"],
  ]) {
    await page.locator(".huerta ." + device + " img:visible").waitFor();
    assert.equal(
      await page.locator(".huerta ." + device + " h2").textContent(),
      os + " · Chromium",
    );
  }
  await page.locator('.huerta button[value="race"]').click();
  assert.equal(await page.locator(".huerta .desktop").count(), 0);
  await page.locator('.huerta button[value="web"]').click();
  assert.equal(await page.locator(".huerta .desktop").count(), 2);
  assert.equal(stats.acquired, 0);
  stats.removed = true;
  assert.equal((await owner.read(path)).status(), 403);
});
