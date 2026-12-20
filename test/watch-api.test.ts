import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import express from "express";
import { browsers } from "../src/qa/humboldt.js";
import type { Result } from "../src/qa/beta.js";
import type { Live } from "../src/qa/isolated.js";
import { studioApi } from "../src/studio-api.js";
import type { Member } from "../src/studio-auth.js";

const day = 86400000;
const input = { changes: ["web/home.ts"], iosBuildReady: true };
const jpeg =
  "/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYxLjMuMTAwAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAEoAAQAAAAAAAAAAAAAAAAAAAAABAQAAAAAAAAAAAAAAAAAAAAAQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAACAAIDASIAAhEAAxEA/9oADAMBAAIRAxEAPwAAD//Z";
const result: Result = {
  revision: "a".repeat(40),
  status: "linux-only",
  minutes: 0,
  cents: 0,
  profiles: browsers.map((target) => ({
    target,
    engine: "example",
    passed: true,
    checks: 11,
    video: "YWJj",
    shots: Array.from({ length: 8 }, () => ({ step: "a", data: "YWJj" })),
  })),
};

async function fixture(t: TestContext) {
  const now = Date.now;
  const clock = { offset: 0 };
  t.mock.method(Date, "now", () => now() + clock.offset);
  const env = process.env;
  process.env = { ...env, DEVICES_ZERO_COST: "1", SHIPLY_QA_BETA: "1" };
  t.after(() => {
    process.env = env;
  });
  const app = express();
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}/studio-api`;
  const origin = new URL(base).origin;
  const jobs: {
    live: Live;
    finish: (value: Result) => void;
  }[] = [];
  const access: { role: Member["role"] | null } = { role: "owner" };
  const revoked: string[] = [];
  app.use(
    "/studio-api",
    studioApi(
      origin,
      ":memory:",
      {
        client: "fixture",
        async exchange(code) {
          const [subject, org = ""] = code.split(".");
          return {
            subject,
            org,
            sid: randomUUID(),
            expires: Date.now() + 2 * day,
          };
        },
        async member({ subject }) {
          return (
            access.role && {
              email: subject + "@example.test",
              role: access.role,
            }
          );
        },
        async revoke(sid) {
          revoked.push(sid);
        },
      },
      undefined,
      undefined,
      async (_input, live) => {
        assert(live, "The coordinator provides a live sink to the runner");
        const { promise, resolve } = Promise.withResolvers<Result>();
        jobs.push({ live, finish: resolve });
        return promise;
      },
    ),
  );
  t.after(() => jobs.forEach((job) => job.finish(result)));

  async function login(code: string, query = "") {
    const begin = await fetch(base + "/login" + query, {
      redirect: "manual",
    });
    const state = new URL(begin.headers.get("location")!).searchParams.get(
      "state",
    );
    const end = await fetch(
      base + "/callback?" + new URLSearchParams({ code, state: state! }),
      {
        redirect: "manual",
        headers: { cookie: begin.headers.get("set-cookie")!.split(";")[0] },
      },
    );
    assert.equal(end.status, 303);
    const cookie = end.headers.getSetCookie().at(-1)!.split(";")[0];
    const workspace = await fetch(base + "/workspace", { headers: { cookie } });
    assert.equal(workspace.status, 200);
    const { binding } = await workspace.json();
    assert(binding);
    return {
      location: end.headers.get("location"),
      get(path: string, extra?: Record<string, string>) {
        return fetch(base + path, {
          headers: { cookie, "X-Studio": binding, ...extra },
        });
      },
      post(path: string, body: unknown, extra?: Record<string, string>) {
        return fetch(base + path, {
          method: "POST",
          headers: {
            cookie,
            Origin: origin,
            "X-Studio": binding,
            "Content-Type": "application/json",
            ...extra,
          },
          body: JSON.stringify(body),
        });
      },
    };
  }
  return { base, clock, access, jobs, login, revoked };
}

async function waitFor(check: () => boolean | Promise<boolean>) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await check()) return;
    await delay(25);
  }
  assert.fail("Timed out waiting for the coordinator");
}

test("Studio sign-in preserves the private run and task destinations", async (t) => {
  const { base, login, jobs } = await fixture(t);
  for (const kind of ["run", "task"]) {
    const id = randomUUID();
    const account = await login("alice.one", `?view=live&${kind}=${id}`);
    assert.equal(account.location, `${base}/ui/dashboard?${kind}=${id}#live`);
  }
  const account = await login(
    "alice.one",
    "?view=live&run=https://example.test",
  );
  assert.equal(account.location, base + "/ui/dashboard#live");
  assert.equal(jobs.length, 0);
});

test("Linux QA live viewer scopes frames and replay, and releases tab control", async (t) => {
  const { access, base, clock, jobs, login, revoked } = await fixture(t);
  const alice = await login("alice.one");
  const aliceAgain = await login("alice.one");
  const bob = await login("bob.one");
  const anotherOrg = await login("alice.two");
  const runs = "/beta/runs";
  const start = await alice.post(runs, input);
  assert.equal(start.status, 202);
  const { id, viewerUrl } = await start.json();
  assert.equal(typeof viewerUrl, "string");
  assert.equal(
    new URL(viewerUrl, base).href,
    base + `/ui/dashboard?run=${id}#live`,
  );
  const listed = await (await alice.get(runs)).json();
  assert.equal(listed.runs[0].viewerUrl, viewerUrl);
  assert.equal(jobs.length, 1);
  const job = jobs[0];
  const [first, second] = browsers.slice(0, 2);
  const path = runs + "/" + id;
  const frame = (target: string) => path + "/frame/" + target;
  const tab = randomUUID();
  const otherTab = randomUUID();
  type Tab = { target: string; control: string; frame: number; state: string };
  async function view(viewer = alice, viewerTab = tab) {
    const response = await viewer.get(path + "/view", {
      "X-Viewer-Tab": viewerTab,
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control")!, /no-store/);
    return response.json();
  }
  const profile = (state: { profiles: Tab[] }, target: string) =>
    state.profiles.find((item) => item.target === target);
  const actions: { target: string; action: string; x?: number; y?: number }[] =
    [];
  const firstPause = Promise.withResolvers<void>();
  for (const target of [first, second]) {
    job.live.active(target, async (action, x, y) => {
      actions.push({ target, action, x, y });
      if (target === first && action === "pause" && actions.length === 1)
        await firstPause.promise;
    });
    job.live.frame(target, jpeg);
  }
  assert.equal((await fetch(base + path + "/view")).status, 401);
  assert.equal((await fetch(base + frame(first))).status, 401);
  for (const account of [bob, anotherOrg]) {
    assert.equal((await account.get(path + "/view")).status, 404);
    assert.equal((await account.get(frame(first))).status, 404);
    assert.equal(
      (
        await account.post(path + "/control", {
          target: first,
          op: "pause",
          tab,
        })
      ).status,
      404,
    );
  }
  const live = await view();
  assert.equal(live.id, id);
  assert.equal(live.status, "running");
  assert.equal(live.canControl, true);
  assert.equal(live.expires, listed.runs[0].created + day);
  for (const target of [first, second]) {
    assert.equal(profile(live, target)?.state, "active");
    assert.equal(profile(live, target)?.control, "agent");
    assert.ok(profile(live, target)!.frame > 0);
    const response = await alice.get(frame(target));
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control")!, /no-store/);
    assert.match(response.headers.get("content-type")!, /^image\/jpeg/);
    assert.deepEqual(
      Buffer.from(await response.arrayBuffer()),
      Buffer.from(jpeg, "base64"),
    );
  }
  assert.equal(profile(live, browsers[2])?.state, "waiting");
  assert.equal(actions.length, 0);

  const control = (
    op: string,
    viewerTab = tab,
    target: string = first,
    extra: Record<string, unknown> = {},
    headers?: Record<string, string>,
  ) =>
    alice.post(
      path + "/control",
      { target, op, tab: viewerTab, ...extra },
      headers,
    );
  assert.equal(
    (await control("pause", tab, first, {}, { "X-Studio": "" })).status,
    403,
  );
  assert.equal(
    (await control("pause", tab, first, {}, { Origin: "https://example.test" }))
      .status,
    403,
  );
  assert.equal(
    (await control("tap", tab, first, { x: 0.5, y: 0.5 })).ok,
    false,
  );
  access.role = "viewer";
  assert.equal((await view()).canControl, false);
  assert.equal((await control("pause")).status, 403);
  access.role = null;
  assert.equal((await alice.get(frame(first))).status, 403);
  access.role = "owner";
  assert.equal(actions.length, 0);
  const holder = tab;
  const observer = otherTab;
  const takeover = control("pause", holder);
  try {
    await waitFor(() => actions.length > 0);
    assert.equal((await control("pause", observer)).ok, false);
  } finally {
    firstPause.resolve();
    assert.equal((await takeover).ok, true);
  }
  assert.equal(profile(await view(alice, holder), first)?.control, "mine");
  assert.equal(profile(await view(alice, observer), first)?.control, "other");
  assert.equal(
    profile(await view(aliceAgain, holder), first)?.control,
    "other",
  );
  assert.equal(
    (await control("tap", observer, first, { x: 0.5, y: 0.5 })).ok,
    false,
  );
  assert.equal(
    (await control("tap", holder, first, { x: 1.01, y: 0 })).status,
    400,
  );
  assert.equal(
    (await control("tap", holder, first, { x: 0.25, y: 0.75 })).ok,
    true,
  );
  assert.equal((await control("pause", observer, second)).ok, true);
  assert.equal((await control("resume", observer, second)).ok, true);
  assert.deepEqual(actions, [
    { target: first, action: "pause", x: undefined, y: undefined },
    { target: first, action: "tap", x: 0.25, y: 0.75 },
    { target: second, action: "pause", x: undefined, y: undefined },
    { target: second, action: "resume", x: undefined, y: undefined },
  ]);
  clock.offset = 20000;
  assert.equal((await control("heartbeat", holder)).ok, true);
  clock.offset = 31000;
  assert.equal(profile(await view(alice, holder), first)?.control, "mine");
  job.live.frame(first, jpeg);
  assert.equal((await alice.get(frame(first))).status, 200);
  clock.offset = 51000;
  await waitFor(() =>
    actions.some(
      ({ target, action }) => target === first && action === "resume",
    ),
  );
  assert.equal(profile(await view(alice, holder), first)?.control, "agent");
  assert.equal((await control("tap", holder, first, { x: 0, y: 1 })).ok, false);
  assert.equal(jobs.length, 1);

  job.live.active(first, null);
  job.live.active(second, null);
  job.finish(result);
  await waitFor(async () => (await view()).status === "linux-only");
  const ended = await view();
  assert.equal(ended.canControl, false);
  assert.equal(profile(ended, first)?.state, "ended");
  assert.equal(profile(ended, second)?.state, "ended");
  assert.equal((await control("pause")).ok, false);
  const replay = path + "/" + ended.summary.profiles[0].video;
  const media = await aliceAgain.get(replay, { Range: "bytes=1-2" });
  assert.equal(media.status, 206);
  assert.equal(await media.text(), "bc");
  assert.equal((await fetch(base + replay)).status, 401);
  assert.equal((await bob.get(replay)).status, 404);
  assert.equal((await anotherOrg.get(replay)).status, 404);

  assert.equal((await alice.post("/logout", null)).status, 204);
  assert.equal(revoked.length, 1);
  assert.equal((await alice.get(path + "/view")).status, 401);
  assert.equal((await alice.get(replay)).status, 401);
  const next = await aliceAgain.post(runs, input);
  assert.equal(next.status, 202);
  const recent = await next.json();
  jobs[1].finish(result);
  const recentPath = runs + "/" + recent.id;
  await waitFor(async () => {
    const state = await (await aliceAgain.get(recentPath + "/view")).json();
    return state.status === "linux-only";
  });
  const renewed = await (await aliceAgain.get(recentPath + "/view")).json();
  const recentReplay = recentPath + "/" + renewed.summary.profiles[0].video;

  assert.equal((await bob.post(path + "/revoke", {})).status, 404);
  assert.equal(
    (await aliceAgain.post(path + "/revoke", {}, { "X-Studio": "" })).status,
    403,
  );
  assert.equal((await aliceAgain.post(path + "/revoke", {})).ok, true);
  for (const resource of [path + "/view", frame(first), replay]) {
    assert.equal((await aliceAgain.get(resource)).status, 404);
  }
  const afterRevoke = await (await aliceAgain.get(runs)).json();
  assert.equal(
    afterRevoke.runs.find((run: { id: string }) => run.id === id).viewerUrl,
    null,
  );

  clock.offset += day + 1000;
  assert.equal((await aliceAgain.get(recentPath + "/view")).status, 404);
  assert.equal((await aliceAgain.get(recentReplay)).status, 404);
  const afterExpiry = await (await aliceAgain.get(runs)).json();
  assert.equal(
    afterExpiry.runs.find((run: { id: string }) => run.id === recent.id)
      .viewerUrl,
    null,
  );
});
