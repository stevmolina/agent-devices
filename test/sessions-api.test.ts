import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { setup, book, png, mp4, until } from "./hosts-fixture.js";
import { Sessions } from "../src/sessions.js";
import type { Caller } from "../src/access.js";

test("sessions, frames, control and replays of one person", async (t) => {
  const s = await setup();
  t.after(s.close);
  const host = s.fakeHost("alice+mac");
  await host.start();
  const pair = await book(s.json, "alice", "Sign in with password hunter2");
  const query = `task=${pair.task}&lease=${pair.lease}`;

  const [session] = (await s.json("alice+phone", "session_list", {})).sessions;
  assert.equal(session.goal, "Private task");
  assert.equal(session.device.name, "iPhone 17 Pro on Studio Mac");
  assert.equal(session.device.id, "host:" + host.id + ":UDID-1");
  assert.equal(session.device.where, "host");
  assert.deepEqual(session.device.host, { id: host.id, name: "Studio Mac" });
  assert.equal(session.state, "ready");
  assert.equal(session.control, "agent");
  assert.equal(session.free, true);
  assert.equal(session.actualCents, 0);
  assert.equal(session.replay.state, "recording");
  assert(session.startedAt > 0);

  // Frames: one capture shared, ETag, and polling is not activity.
  const activity = () =>
    s.store.get("alice", pair.task).leases[0].lastActivityAt;
  const before = activity();
  const screens = () =>
    host.commands.filter((c) => c.action.type === "screen").length;
  const [a, b] = await Promise.all([
    s.request("alice+phone", "session/frame?" + query),
    s.request("alice+tablet", "session/frame?" + query),
  ]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(a.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await a.arrayBuffer()), png);
  assert.equal(screens(), 1);
  const again = await s.request(
    "alice+phone",
    "session/frame?" + query,
    undefined,
    {
      "if-none-match": a.headers.get("etag")!,
    },
  );
  assert.equal(again.status, 304);
  assert.equal(activity(), before);

  const holder = randomUUID();
  const control = (op: string, extra: object = {}, token = "alice+phone") =>
    s.request(token, "session/control", { ...pair, holder, op, ...extra });
  const tap = { action: { type: "tap", x: 1, y: 2 } };
  assert.equal((await control("input", tap)).status, 403);
  assert.equal((await control("take", {}, "alice")).status, 403);
  assert.equal((await control("take", {}, "alice+phone:devices")).status, 403);
  assert.equal((await control("take")).status, 200);
  assert.equal(
    (await s.json("alice+phone", "session_get", pair)).control,
    "you",
  );
  assert.equal(
    (await s.json("alice+tablet", "session_get", pair)).control,
    "person",
  );
  // One controller, and the agent waits.
  const other = await control("take", { holder: randomUUID() }, "alice+tablet");
  assert.equal(other.status, 409);
  await assert.rejects(
    s.json("alice", "device_act", { ...pair, action: { type: "screen" } }),
    /HUMAN_CONTROL/,
  );
  await assert.rejects(
    s.ops
      .view("alice", true, { ...pair, op: "open", role: "control" })
      .then((v: any) =>
        s.ops.view("alice", true, {
          ...pair,
          op: "take",
          session: v.session,
        }),
      ),
    /BUSY/,
  );
  assert.equal((await control("beat")).status, 200);
  assert.equal((await control("input", tap)).status, 200);
  assert.deepEqual(host.commands.at(-1)!.action, tap.action);
  assert.equal(
    (await control("input", { action: { type: "exec", cmd: "ls" } })).status,
    403,
  );
  assert.equal((await control("resume")).status, 200);
  assert.equal((await s.json("alice", "session_get", pair)).control, "agent");
  await s.json("alice", "device_act", { ...pair, action: { type: "screen" } });

  // The controller disappears: the agent goes on after the pause.
  await control("take");
  const task = s.store.get("alice", pair.task);
  assert(task.leases[0].resumeAt! > Date.now() + 60_000);
  s.ops.activePeers().clear();
  await s.ops.view("alice", true, { ...pair, op: "open", role: "watch" });
  // Let the grant lapse without waiting a minute.
  const viewers = (s.ops as any).viewers as Map<string, { expires: number }>;
  for (const v of viewers.values()) v.expires = 0;
  await s.ops.sweep();
  assert.equal(s.store.get("alice", pair.task).leases[0].humanPaused, true);
  const lapsed = s.store.get("alice", pair.task);
  lapsed.leases[0].resumeAt = Date.now() - 1;
  s.store.save(lapsed);
  await s.json("alice", "device_act", { ...pair, action: { type: "screen" } });
  assert.equal(
    s.store.get("alice", pair.task).leases[0].humanPaused,
    undefined,
  );

  // The computer sends the video, once.
  const upload = (token: string, body = mp4) =>
    s.request(token, "host/replay?" + query, body);
  assert.equal((await upload("alice+phone")).status, 404);
  assert.equal((await upload("alice+mac", Buffer.alloc(64))).status, 415);
  const saved = await upload("alice+mac");
  assert.equal(saved.status, 201);
  const { id } = await saved.json();
  assert.equal((await upload("alice+mac")).status, 409);
  await s.json("alice", "device_release", pair);
  const ended = await s.json("alice", "session_get", pair);
  assert.equal(ended.state, "ended");
  assert.equal(ended.endReason, "released");
  assert.deepEqual(ended.replay, { state: "ready", id, mime: "video/mp4" });
  assert.equal(
    (await s.request("alice+phone", "session/frame?" + query)).status,
    204,
  );
  const whole = await s.request("alice+phone", "replays/" + id);
  assert.equal(whole.status, 200);
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), mp4);
  const part = await s.request("alice+phone", "replays/" + id, undefined, {
    range: "bytes=4-7",
  });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes 4-7/${mp4.length}`);
  assert.equal(await part.text(), "ftyp");
  const outside = await s.request("alice", "replays/" + id, undefined, {
    range: "bytes=999-",
  });
  assert.equal(outside.status, 416);

  // Another person sees nothing anywhere.
  assert.deepEqual(
    (await s.json("bob+phone", "session_list", {})).sessions,
    [],
  );
  await assert.rejects(s.json("bob+phone", "session_get", pair), /NOT_FOUND/);
  assert.equal(
    (await s.request("bob+phone", "session/frame?" + query)).status,
    404,
  );
  assert.equal((await control("take", {}, "bob+phone")).status, 404);
  assert.equal((await control("resume", {}, "bob+phone")).status, 404);
  assert.equal((await s.request("bob+phone", "replays/" + id)).status, 404);
  assert.equal((await upload("bob+mac")).status, 404);
});

test("a free lease ends when idle unless a person holds control", async (t) => {
  const s = await setup({}, { idleMs: 200 });
  t.after(s.close);
  const host = s.fakeHost("alice+mac");
  await host.start();
  const pair = await book(s.json, "alice");
  const query = `task=${pair.task}&lease=${pair.lease}`;
  const state = () => s.store.get("alice", pair.task).leases[0].state;
  const holder = randomUUID();
  const control = (op: string) =>
    s.json("alice+phone", "session/control", { ...pair, holder, op });
  await control("take");
  await new Promise((r) => setTimeout(r, 300));
  await s.ops.sweep();
  assert.equal(state(), "ready");
  await control("resume");
  // The agent gets the full idle time again.
  await s.ops.sweep();
  assert.equal(state(), "ready");
  // Watching alone does not keep it.
  await new Promise((r) => setTimeout(r, 300));
  await s.ops.view("alice", true, { ...pair, op: "open", role: "watch" });
  assert.equal(
    (await s.request("alice+phone", "session/frame?" + query)).status,
    200,
  );
  await s.ops.sweep();
  assert.equal(state(), "released");
  const ended = await s.json("alice", "session_get", pair);
  assert.equal(ended.endReason, "idle");
  assert.equal(ended.replay.state, "saving");
});

test("lowered access cannot watch or drive a shared device", async (t) => {
  const s = await setup();
  t.after(s.close);
  const pair = await book(s.json, "alice", "Shared simulator", {
    os: "ios",
    kind: "simulator",
    capabilities: ["screen"],
  });
  const sessions = new Sessions(s.ops);
  const team: Caller = {
    subject: "alice",
    account: "alice",
    role: "team",
    personal: true,
    link: { id: "phone", scopes: new Set(["devices", "control"]) },
  };
  const take = { ...pair, holder: randomUUID(), op: "take" };
  await assert.rejects(sessions.input(team, take), /DENIED/);
  await assert.rejects(
    sessions.input(team, { ...take, op: "resume" }),
    /DENIED/,
  );
  await assert.rejects(sessions.frame(team, pair.task, pair.lease), /DENIED/);
  assert.equal(s.ops.controlled(pair.lease), false);
  // Their record stays readable.
  assert.equal(sessions.get(team, pair.task, pair.lease).lease, pair.lease);
  const owner: Caller = { ...team, role: "owner" };
  // The same request reaches the device for someone with full access: this
  // one only lacks a way to tap.
  await sessions.frame(owner, pair.task, pair.lease);
  assert.equal(
    (await sessions.get(owner, pair.task, pair.lease)).device.where,
    "cloud",
  );
});
