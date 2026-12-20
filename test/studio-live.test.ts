import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fixture } from "./studio-fixture.js";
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
  const launch = { ...quote, op: "launch", key: randomUUID(), confirmed: true };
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
  await page.goto("/dashboard#live");
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  await page.locator(".cloudLaunch summary").click();
  await click("Launch Android emulator");
  await page.getByText("Launch Android emulator?").waitFor();
  assert.equal(stats.acquired, 0);
  await click("Confirm launch");

  await page.getByText("Periodic snapshots · Watch only").waitFor();
  await page.reload();
  await page.getByText("Periodic snapshots · Watch only").waitFor();
  await click("Record");
  await page.getByText("Save recording").waitFor();
  await click("Stop and release");
  await page.locator(".saved canvas").first().waitFor();
  await page.route("**/studio-api/live", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    await route.fulfill({ response, json: { ...json, frames: [] } });
  });
  await page.reload();
  await page.locator(".humboldt img").first().waitFor();
  assert.equal(await page.locator(".studioSessions video").count(), 0);
  assert.equal(await page.getByText("My devices · 0").count(), 0);
  assert.equal(await page.locator(".humboldt img").count(), 3);
  assert.equal(await page.locator(".phonePicker").isVisible(), false);
  await click("Replay");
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
  await page.setViewportSize({ width: 390, height: 844 });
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
  await page.locator("#dismiss").click();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator(".cloudLaunch summary").click();
  await click("Launch iPhone simulator");
  await page.getByText("Launch iPhone simulator?").waitFor();
  assert.equal(stats.acquired, 0);
  await click("Confirm launch");

  await page.getByText("Periodic snapshots · Watch only").waitFor();
  await page.locator(".cloudLaunch summary").click();
  await click("Launch Android emulator");
  await click("Confirm launch");
  await page.getByText("My devices · 2").waitFor();
  await page.reload();
  await page.locator(".deviceView canvas").nth(1).waitFor();
  await page.getByRole("button", { name: "Stop and release" }).first().click();
  await page.getByText("My devices · 1").waitFor();

  await page
    .getByText("iPhone Studio session", { exact: false })
    .first()
    .waitFor();
  await click("Stop and release");
  await page.locator(".saved canvas").first().waitFor();
  await page.reload();
  await page.locator(".saved canvas").nth(1).waitFor();
  assert.equal(await page.locator(".humboldt img").count(), 3);
  assert.equal(stats.acquired, 2);
  assert.equal(stats.released, 2);
});
