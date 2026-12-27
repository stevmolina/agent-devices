import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fixture } from "./studio-fixture.js";
import { studioDevice } from "../src/studio-live.js";
import {
  appNeeds,
  chosenLine,
  confirmHtml,
  money,
  savingText,
} from "../studio/preview/routing-choice.js";
import { chromium } from "playwright";

test("Studio device bridge validates booking intent, identity, lease, expiration, retry and cleanup", async (t) => {
  const { base, stats, close, store, ops } = await fixture();
  t.after(close);
  async function login(code: string) {
    const begin = await fetch(base + "/studio-api/login", {
      redirect: "manual",
    });
    const state = new URL(begin.headers.get("location")!).searchParams.get(
      "state",
    );
    const end = await fetch(
      base + "/studio-api/callback?code=" + code + "&state=" + state,
      {
        redirect: "manual",
        headers: { cookie: begin.headers.get("set-cookie")!.split(";")[0] },
      },
    );
    const cookie = end.headers.getSetCookie().at(-1)!.split(";")[0];
    const workspace = await fetch(base + "/studio-api/workspace", {
      headers: { cookie },
    });
    const binding = workspace.ok ? (await workspace.json()).binding : "";
    return (action?: unknown, path = "live") =>
      fetch(base + "/studio-api/" + path, {
        method: action ? "POST" : "GET",
        headers: {
          cookie,
          Origin: base,
          "Content-Type": "application/json",
          "X-Studio": binding,
        },
        body: JSON.stringify(action),
      });
  }
  const alice = await login("alice"),
    bob = await login("bob"),
    other = await login("alice.org_other");
  assert.equal((await (await login("expired"))()).status, 401);
  assert.equal((await fetch(base + "/studio-api/live")).status, 401);
  stats.disabled = true;
  assert.equal((await alice({ op: "quote" })).status, 403);
  stats.disabled = false;
  const quote = await (await alice({ op: "quote" })).json();
  assert.equal(quote.maxCents, 0);
  const { quoteId, maxCents } = quote;
  const launch = {
    quoteId,
    maxCents,
    op: "launch",
    key: randomUUID(),
    confirmed: true,
  };
  assert.equal((await alice({ ...launch, confirmed: false })).status, 400);
  assert.equal((await alice({ ...launch, maxCents: 50 })).status, 409);
  assert.equal((await bob(launch)).status, 403);
  assert.equal((await alice({ ...launch, os: "ios" })).status, 409);
  assert.equal((await alice({ op: "quote", os: "linux" })).status, 400);
  assert.equal(stats.acquired, 0);
  const { task, lease } = await (await alice(launch)).json();
  assert.ok(task && lease);
  await alice(launch);
  assert.equal(stats.acquired, 1);
  const pair = { task, lease };
  assert.equal(
    (await alice({ ...pair, lease: randomUUID(), op: "screen" })).status,
    404,
  );
  assert.equal((await other({ ...pair, op: "screen" })).ok, false);
  assert.deepEqual((await (await other()).json()).tasks, []);
  assert.equal((await alice({ ...pair, op: "exec" })).status, 400);
  const idleSince = store.get("alice", task).leases[0].lastActivityAt;
  assert.equal((await alice({ ...pair, op: "screen" })).status, 200);
  assert.equal(store.get("alice", task).leases[0].lastActivityAt, idleSince);
  const tab = randomUUID();
  const tap = { ...pair, op: "tap", tab, x: 0, y: 0 };
  assert.equal((await alice(tap)).status, 409);
  assert.ok((await alice({ ...pair, op: "take", tab })).ok);
  assert.equal((await alice({ ...tap, tab: randomUUID() })).status, 409);
  assert.ok((await alice({ ...pair, op: "beat", tab })).ok);
  assert.equal(store.get("alice", task).leases[0].humanPaused, true);
  assert.ok((await alice(tap)).ok);
  assert.ok((await alice({ ...pair, op: "resume", tab })).ok);
  assert.equal((await alice(tap)).status, 409);
  assert.equal(stats.taps, 1);
  const locked = store.get("alice", task);
  locked.leases[0].humanPaused = true;
  store.save(locked);
  assert.equal((await alice({ ...pair, op: "tap", x: 1, y: 1 })).ok, false);
  assert.equal(stats.taps, 1);
  delete locked.leases[0].humanPaused;
  store.save(locked);
  await alice({ ...pair, op: "startRecording" });
  const { id } = await (await alice({ ...pair, op: "saveRecording" })).json();
  const second = await login("alice");
  assert.equal((await (await second()).json()).clips[0].id, id);
  assert.equal((await second(undefined, "clips/" + id)).status, 200);
  assert.equal((await other(undefined, "clips/" + id)).status, 404);
  assert.equal((await bob(undefined, "clips/" + id)).status, 404);
  const guided = await fetch(base + "/api/v1/task_run", {
    method: "POST",
    headers: {
      Authorization: "Bearer test-owner",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      goal: "Guided QA",
      key: randomUUID(),
      os: "android",
      kind: "emulator",
      steps: [
        { type: "record", state: "start" },
        { type: "record", state: "stop" },
      ],
    }),
  });
  const report = await guided.json();
  assert.equal(report.state, "completed", JSON.stringify(report.error));
  const synced = await (await second()).json();
  assert.equal(synced.clips.length, 2);
  assert.equal(synced.clips[0].task, report.task);
  assert.equal(
    (await other(undefined, "clips/" + synced.clips[0].id)).status,
    404,
  );
  stats.removed = true;
  assert.equal((await alice({ ...pair, op: "tap", x: 2, y: 2 })).status, 403);
  assert.equal((await alice()).status, 403);
  stats.removed = false;
  const row = store.get("alice", task);
  row.leases[0].until = Date.now() - 1;
  store.save(row);
  assert.equal((await alice({ ...pair, op: "tap", x: 2, y: 2 })).ok, false);
  assert.equal(stats.taps, 1);
  stats.failRelease = true;
  assert.equal(
    (await (await alice({ ...pair, op: "stop" })).json()).state,
    "cleanup",
  );
  stats.failRelease = false;
  await ops.sweep();
  assert.equal(stats.released, 2);
  assert.equal((await (await alice()).json()).tasks[0].leases.length, 0);
  assert.equal(
    (await (await alice({ ...pair, op: "stop" })).json()).state,
    "released",
  );
  assert.equal(stats.released, 2);
  const [frame] = (await (await second()).json()).frames;
  assert.equal(frame.lease, lease);
  const path = "live/frames/" + frame.id;
  assert.equal((await second(undefined, path)).status, 200);
  assert.equal((await other(undefined, path)).status, 404);
  assert.equal((await bob(undefined, path)).ok, false);
  assert.equal(frame.task, task);
  assert.equal(frame.expires - frame.created, 7 * 24 * 60 * 60 * 1000);

  const again = await (await alice({ ...launch, key: randomUUID() })).json();
  assert.ok(again.task && again.lease);
  const nextPair = { task: again.task, lease: again.lease };
  assert.ok((await alice({ ...nextPair, op: "screen" })).ok);
  const stopped = await (await alice({ ...nextPair, op: "stop" })).json();
  assert.equal(stopped.state, "released");
  assert.equal(stopped.frame.task, nextPair.task);
  assert.equal(stopped.frame.lease, nextPair.lease);

  const history = await (await second()).json();
  assert.deepEqual(
    history.frames.map((f: { task: string }) => f.task),
    [nextPair.task, task],
  );
  assert.equal(history.frames[1].id, frame.id);
  assert.equal((await second(undefined, path)).status, 200);
  assert.deepEqual((await (await other()).json()).frames, []);
  const done = history.tasks.find((t: { task: string }) => t.task === task);
  assert.equal(done.state, "released");
  assert.ok(done.created > 0 && done.releasedAt >= done.created);
});

test("Dashboard launches only on confirmation and saves replay before release", async (t) => {
  const { base, stats, close } = await fixture();
  t.after(close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: base });
  page.setDefaultTimeout(8000);
  const start = await page.request.get("/studio-api/login", {
    maxRedirects: 0,
  });
  const state = new URL(start.headers().location).searchParams.get("state");
  await page.request.get("/studio-api/callback?code=alice&state=" + state);
  await page.setViewportSize({ width: 360, height: 640 });
  const moduleUrl = "**/workspace.js*";
  await page.route(moduleUrl, (route) => route.abort());
  await page.goto("/dashboard#live");
  const failed = page.getByText("Shiply couldn’t start.");
  const retry = page.getByRole("link", { name: "Retry loading workspace" });
  await failed.waitFor();
  await retry.click();
  await failed.waitFor();
  await page.unroute(moduleUrl);
  await retry.click();
  await page.locator("#startup").waitFor({ state: "detached" });
  assert.equal(page.url(), base + "/dashboard#live");
  await page.setViewportSize({ width: 1280, height: 715 });
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  // With booking off the page still shows the devices, but no way to start.
  const confirm = page.getByRole("button", { name: /^Start/ });
  stats.disabled = true;
  await page.reload();
  await page.getByText("You can't start devices right now").waitFor();
  assert(await confirm.isDisabled());
  stats.disabled = false;
  await page.reload();
  await click("Android phone");
  await confirm.waitFor();
  await confirm.click();
  await page.locator("#sheet .cost").waitFor();
  assert.equal(stats.acquired, 0);
  await click("Confirm and start");

  const watching = page.locator("canvas[width]").first();
  await watching.waitFor();
  await page.reload();
  await watching.waitFor();
  await click("Record");
  await page.getByText("Save recording").waitFor();
  await click("Stop");
  // Leaving earlier would cut off the recording that is saved first.
  await page.locator("#toast", { hasText: "Device stopped" }).waitFor();
  await page.locator("[data-stopped] [data-saved-screen]").click();
  await page.locator("#sheet .saved canvas").waitFor();
  await page.keyboard.press("Escape");
  await page.goto("/dashboard#history");
  await page.locator(".saved canvas").first().waitFor();
  await page.getByRole("button", { name: /^Play/ }).first().click();
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLVideoElement>("#sheet video")!.readyState >= 2,
  );
  assert.equal(stats.acquired, 1);
  assert.equal(stats.released, 1);
});

test("Studio opens the confirmed iPhone screen automatically", async (t) => {
  const { base, stats, close } = await fixture();
  t.after(close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: base });
  page.setDefaultTimeout(8000);
  const start = await page.request.get("/studio-api/login?view=live", {
    maxRedirects: 0,
  });
  const state = new URL(start.headers().location).searchParams.get("state");
  const callback = await page.request.get(
    "/studio-api/callback?code=alice&state=" + state,
    { maxRedirects: 0 },
  );
  assert.equal(
    callback.headers().location,
    base + "/studio-api/ui/dashboard#live",
  );
  await page.goto("/studio-api/ui/dashboard#live");
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  const confirm = page.getByRole("button", { name: /^Start/ });
  const canvases = page.locator("canvas[width]");
  await click("iPhone simulator");
  await confirm.waitFor();
  await confirm.click();
  await page.locator("#sheet .cost").waitFor();
  assert.equal(stats.acquired, 0);
  await click("Confirm and start");
  await canvases.first().waitFor();
  assert.equal(stats.acquired, 1);

  // The first answer is lost. Trying again must send the same key.
  const keys: string[] = [];
  await page.route("**/studio-api/live*", async (route) => {
    const body = route.request().postDataJSON?.();
    if (body?.op !== "launch") return route.continue();
    keys.push(body.key);
    if (keys.length > 1) return route.continue();
    await route.fetch();
    return route.abort();
  });
  await click("Another device");
  await confirm.click();
  await click("Confirm and start");
  await page.locator("#sheet .error:not([hidden])").waitFor();
  await click("Confirm and start");
  await page.locator("#sheet").waitFor({ state: "hidden" });
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  assert.equal(stats.acquired, 2);
  await canvases.nth(1).waitFor();
  await page.reload();
  await canvases.nth(1).waitFor();
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  await stop.first().click();
  await page.waitForFunction(
    () => document.querySelectorAll("canvas[width]").length === 1,
  );
  await stop.first().click();
  await page.waitForFunction(
    () => document.querySelectorAll("canvas[width]").length === 0,
  );
  // Start now sits where Stop was. Pressing it again must not book.
  await confirm.click();
  await page.locator("#sheet .cost").waitFor();
  assert.equal(stats.acquired, 2);
  await page.keyboard.press("Escape");
  await page.goto("/studio-api/ui/dashboard#history");
  await page.locator(".saved canvas").nth(1).waitFor();
  // The saved sample screens live with the tests and fit a phone.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/studio-api/ui/dashboard#linux");
  await page.waitForFunction(() => {
    const images = Array.from(
      document.querySelectorAll<HTMLImageElement>(".humboldt img"),
    );
    return (
      images.length === 3 &&
      images.every(
        (i) =>
          i.naturalWidth > 0 && i.getBoundingClientRect().right <= innerWidth,
      )
    );
  });
  await click("Enlarge Android screenshot");
  await page.locator("#sheet .humboldtZoom").waitFor();
  assert.equal(stats.acquired, 2);
  assert.equal(stats.released, 2);
});

test("Stalled dashboard reads can be retried at the same task address", async (t) => {
  const { base, stats, close } = await fixture();
  t.after(close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    baseURL: base,
    viewport: { width: 360, height: 640 },
  });
  const start = await page.request.get("/studio-api/login", {
    maxRedirects: 0,
  });
  const state = new URL(start.headers().location).searchParams.get("state");
  await page.request.get("/studio-api/callback?code=alice&state=" + state);

  const task = randomUUID();
  const path = `/studio-api/ui/dashboard?task=${task}#live`;
  await page.route("**/studio-api/workspace", () => {}, { times: 1 });
  await page.goto(path, { waitUntil: "commit" });
  await page.getByText("Shiply is taking longer to load.").waitFor();
  await page
    .getByRole("heading", { name: "Workspace unavailable" })
    .waitFor({ timeout: 15000 });

  await page.route("**/studio-api/live", () => {}, { times: 1 });
  await page.getByRole("button", { name: "Retry loading workspace" }).click();
  const reconnect = page.getByRole("button", { name: "Try again" });
  await reconnect.waitFor({ timeout: 16000 });
  assert.equal(page.url(), base + path);
  await page.waitForTimeout(1000);
  assert(await reconnect.isVisible());
  await reconnect.click();
  await page.getByRole("heading", { name: "Nothing running" }).waitFor();
  assert.equal(page.url(), base + path);
  assert.equal(stats.acquired, 0);

  // A 401 from an intermediary may lack the WorkOS login header.
  await page.route(
    "**/studio-api/workspace",
    (route) => route.fulfill({ status: 401 }),
    { times: 1 },
  );
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await page.waitForURL(base + "/");
});

// A signed-in Studio caller for the fixture's sample users.
async function signIn(base: string, code: string) {
  const begin = await fetch(base + "/studio-api/login", { redirect: "manual" });
  const state = new URL(begin.headers.get("location")!).searchParams.get(
    "state",
  );
  const end = await fetch(
    base + "/studio-api/callback?code=" + code + "&state=" + state,
    {
      redirect: "manual",
      headers: { cookie: begin.headers.get("set-cookie")!.split(";")[0] },
    },
  );
  const cookie = end.headers.getSetCookie().at(-1)!.split(";")[0];
  const workspace = await fetch(base + "/studio-api/workspace", {
    headers: { cookie },
  });
  const { binding } = await workspace.json();
  return (action?: unknown) =>
    fetch(base + "/studio-api/live", {
      method: action ? "POST" : "GET",
      headers: {
        cookie,
        Origin: base,
        "Content-Type": "application/json",
        "X-Studio": binding,
      },
      body: JSON.stringify(action),
    });
}
const examples = () => fixture(0, [], undefined, undefined, undefined, true);
const x86 = { nativeAbis: ["x86_64"], playServices: false };

test("Studio compares providers without booking anything", async (t) => {
  const { base, stats, close, ops } = await examples();
  t.after(close);
  const calls = t.mock.method(ops, "call");
  const alice = await signIn(base, "alice"),
    bob = await signIn(base, "bob");
  const reply = await alice({ op: "plan", os: "android", android: x86 });
  assert.equal(reply.status, 200);
  const { decision, offers } = await reply.json();
  assert.equal(decision.provider, "instabox");
  assert.deepEqual(Object.keys(offers[0]).sort(), [
    "expectedCents",
    "kind",
    "provider",
    "reason",
    "reservationCents",
  ]);
  const unsure = await (await alice({ op: "plan", os: "android" })).json();
  assert.equal(unsure.decision.provider, "limrun");
  const linux = await (await alice({ op: "plan", os: "linux" })).json();
  assert.ok(linux.offers.some((o: any) => o.provider === "agent-computer"));
  // Nothing selectable is an answer, not an error.
  const none = await alice({
    op: "plan",
    os: "ios",
    minutes: 15,
  });
  assert.equal(none.status, 200);
  assert.equal(
    (await alice({ op: "plan", os: "android", minutes: 16 })).status,
    400,
  );
  assert.equal(
    (await alice({ op: "plan", os: "ios", android: x86 })).status,
    400,
  );
  assert.equal(
    (await alice({ op: "quote", os: "ios", android: x86 })).status,
    400,
  );
  const before = calls.mock.callCount();
  assert.equal((await bob({ op: "plan", os: "android" })).status, 403);
  stats.disabled = true;
  assert.equal((await alice({ op: "plan", os: "android" })).status, 403);
  stats.disabled = false;
  assert.equal(calls.mock.callCount(), before);
  assert.ok(
    calls.mock.calls.every((c) =>
      (c.arguments as unknown[]).includes("device_plan"),
    ),
  );
  assert.equal(stats.acquired, 0);
  assert.deepEqual((await (await alice()).json()).tasks, []);
});

test("Studio books the choice it quoted and lists why", async (t) => {
  const { base, stats, close, ops } = await examples();
  t.after(close);
  const calls = t.mock.method(ops, "call");
  const alice = await signIn(base, "alice");
  const { quoteId, maxCents, decision } = await (
    await alice({ op: "quote", android: x86 })
  ).json();
  assert.equal(decision.provider, "instabox");
  assert.ok(decision.summary);
  const launched = await alice({
    op: "launch",
    android: x86,
    quoteId,
    maxCents,
    confirmed: true,
    key: randomUUID(),
  });
  assert.equal(launched.status, 200);
  const { task, lease } = await launched.json();
  const sent = calls.mock.calls
    .map((c) => JSON.stringify(c.arguments))
    .filter((c) => /device_(plan|acquire)/.test(c));
  assert.ok(sent.some((c) => c.includes("device_acquire")));
  assert.ok(sent.every((c) => c.includes('"nativeAbis":["x86_64"]')));
  const [row] = (await (await alice()).json()).tasks[0].leases;
  assert.equal(row.decision.provider, "instabox");
  assert.equal(row.kind, "container");
  assert.equal(row.watchable, true);
  assert.equal((await alice({ task, lease, op: "screen" })).status, 200);
  assert.equal((await alice({ task, lease, op: "stop" })).status, 200);
  assert.equal(stats.released, 1);
});

test("An Android container counts as a phone", () => {
  assert.ok(studioDevice({ os: "android", kind: "container" }));
  assert.ok(!studioDevice({ os: "ios", kind: "container" }));
});

test("Provider costs and savings are worded without false zeros", () => {
  assert.equal(money(0), "Free");
  assert.equal(money(0.3), "$0.003");
  assert.equal(money(0.004), "$0.00004");
  assert.equal(money(6), "$0.060");
  assert.equal(money(30), "$0.30");
  assert.equal(money(125), "$1.25");
  assert.equal(money(null), "Unknown");
  assert.equal(
    savingText({ cents: 30, versus: "limrun" }),
    "saves $0.30 vs Limrun",
  );
  assert.equal(
    savingText({ cents: -12, versus: "namespace" }),
    "costs $0.12 more than Namespace",
  );
  assert.equal(savingText({ cents: 0, versus: "other" }), "same cost as other");
  assert.equal(savingText(null), "");
  assert.equal(
    chosenLine({
      provider: "instabox",
      expectedCents: 0.3,
      savings: { cents: 30, versus: "limrun" },
    }),
    "Chosen: InstaBox · about $0.003 expected · saves $0.30 vs Limrun",
  );
  assert.match(
    confirmHtml(null, 0, 5, (v: string) => v),
    /nothing reserved/,
  );
  assert.equal(appNeeds("unsure", true), undefined);
  assert.deepEqual(appNeeds("arm", true), {
    nativeAbis: ["arm64-v8a"],
    playServices: true,
  });
});
