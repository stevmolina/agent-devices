import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import {
  setup,
  simulator,
  until,
  book,
  iphone,
  png,
  mp4,
} from "./hosts-fixture.js";

test("a linked computer is found, booked, watched, driven and released", async (t) => {
  const s = await setup();
  t.after(s.close);
  const host = s.fakeHost("alice+mac");
  // A repeated device id counts once.
  host.devices = [simulator, { ...simulator, name: "Twice" }];
  await host.start();
  assert.equal(s.hosts.provider("alice")!.targets.length, 1);
  const plan = await s.json("alice", "device_plan", iphone);
  assert.equal(plan.selected.provider, "host");
  assert.equal(plan.selected.target.device, host.id + ":UDID-1");
  assert.equal(plan.selected.reservationCents, 0);
  assert.equal(s.hosts.provider("bob"), undefined);
  // Another person's computer never appears, not even as an exclusion.
  const theirs = await s.json("bob", "device_plan", iphone);
  assert(!theirs.offers.some((o: any) => o.provider === "host"));

  const pair = await book(s.json, "alice+mac");
  assert.equal(host.commands[0].action.type, "start");
  assert.equal(host.commands[0].lease, pair.lease);
  assert.equal(host.commands[0].device, "UDID-1");
  await until(() => host.leases.length);
  assert.deepEqual(
    [host.leases[0].lease, host.leases[0].task],
    [pair.lease, pair.task],
  );
  // The one simulator is taken now.
  const busy = await s.json("alice", "device_plan", iphone);
  assert.equal(
    busy.offers.find((o: any) => o.provider === "host").reason,
    "provider is at capacity",
  );
  const screen = await s.json("alice", "device_act", {
    ...pair,
    action: { type: "screen" },
  });
  assert.equal(screen.base64, png.toString("base64"));
  assert.equal(screen.width, 1);
  await s.json("alice", "device_act", {
    ...pair,
    action: { type: "tap", x: 4, y: 5 },
  });
  assert.deepEqual(host.commands.at(-1)!.action, { type: "tap", x: 4, y: 5 });
  await assert.rejects(
    s.json("alice", "device_act", {
      ...pair,
      action: { type: "exec", cmd: "ls" },
    }),
    /UNSUPPORTED_ACTION/,
  );
  const released = await s.json("alice", "device_release", pair);
  assert.equal(released.state, "released");
  assert.equal(host.commands.at(-1)!.action.type, "stop");
});

test("a busy or silent computer never leaves a false booking", async (t) => {
  const s = await setup({ startMs: 300, actionMs: 300 });
  t.after(s.close);
  const host = s.fakeHost("alice+mac");
  host.answer = () => ({ ok: false, error: "busy" });
  await host.start();
  await assert.rejects(book(s.json, "alice"), /BUSY/);
  const [task] = s.store.owned("alice");
  assert.equal(task.leases[0].state, "unbooked");
  assert.equal(task.leases[0].endReason, "failed");
  const plan = await s.json("alice", "device_plan", iphone);
  assert.equal(
    plan.offers.find((o: any) => o.provider === "host").reason,
    "provider is at capacity",
  );
});

test("two computers, duplicate and late replies, limits and ownership", async (t) => {
  const s = await setup({ actionMs: 2000 });
  t.after(s.close);
  const first = s.fakeHost("alice+mac", "Studio Mac");
  const second = s.fakeHost("alice+mini", "Mac mini");
  second.devices = [
    {
      id: "emulator-5554",
      name: "Pixel 9",
      os: "android",
      kind: "emulator",
      model: "phone",
      capabilities: ["screen", "tap"],
    },
  ];
  await first.start();
  await second.start();
  assert.equal(s.hosts.provider("alice")!.targets.length, 2);
  const iosPair = await book(s.json, "alice");
  const androidPair = await book(s.json, "alice", "Android", {
    os: "android",
    kind: "emulator",
    capabilities: ["screen"],
  });
  assert.equal(second.commands[0].lease, androidPair.lease);
  assert(!first.commands.some((c) => c.lease === androidPair.lease));
  // Drive the first computer by hand to answer twice and too late.
  await first.stop();
  await second.stop();
  const tap = () =>
    s.json("alice", "device_act", {
      ...iosPair,
      action: { type: "tap", x: 1, y: 1 },
    });
  let pending = tap();
  let { commands } = await first.poll();
  const ok = { id: commands[0].id, ok: true };
  // The other computer cannot answer this command.
  await second.poll([{ id: commands[0].id, ok: false }]);
  await first.poll([ok, ok]);
  await pending;
  await first.poll([ok]);
  pending = tap();
  ({ commands } = await first.poll());
  await assert.rejects(pending, /HOST_TIMEOUT/);
  await first.poll([{ id: commands[0].id, ok: true }]);
  // Command ids are delivered once.
  assert.deepEqual((await first.poll()).commands, []);

  // Validation.
  for (const bad of [
    { host: { id: "x", name: "y" }, devices: [] },
    {
      host: { id: randomUUID(), name: "y" },
      devices: [{ ...simulator, x: 1 }],
    },
    {
      host: { id: randomUUID(), name: "y" },
      devices: [{ ...simulator, kind: "container" }],
    },
    {
      host: { id: randomUUID(), name: "y" },
      devices: Array(65).fill(simulator),
    },
  ])
    assert.equal((await s.request("alice+mac", "host/poll", bad)).status, 400);

  // A stolen host id is refused and shows nothing.
  const thief = s.fakeHost("mallory+pc", "Mine", first.id);
  await assert.rejects(thief.poll(), /HOST_TAKEN/);
  assert.equal(s.hosts.provider("mallory"), undefined);
  // Without the host scope or a link nobody can offer devices.
  for (const token of ["alice", "alice+mac:devices"]) {
    const res = await s.request(token, "host/poll", {});
    assert.equal(res.status, 403);
  }
  // At most 8 computers for a person.
  for (let i = 0; i < 6; i++) await s.fakeHost("alice+n" + i).poll();
  await assert.rejects(s.fakeHost("alice+more").poll(), /HOST_LIMIT/);
  // A long unseen computer makes room, and its id still cannot be claimed.
  (s.hosts as any).hosts.get(first.id).seen = 0;
  await s.fakeHost("alice+more").poll();
  await assert.rejects(
    s.fakeHost("mallory+pc", "Mine", first.id).poll(),
    /HOST_TAKEN/,
  );
  await assert.rejects(
    s.fakeHost("alice+new", "Same person", first.id).poll(),
    /HOST_TAKEN/,
  );
});

test("a computer that goes away ends the lease and is told to stop", async (t) => {
  const s = await setup({ offlineMs: 300, lostMs: 700, stopMs: 300 });
  t.after(s.close);
  const host = s.fakeHost("alice+mac");
  await host.start();
  const pair = await book(s.json, "alice");
  await host.stop();
  await new Promise((r) => setTimeout(r, 400));
  // Offline, but still inside its limit.
  const offline = await s.json("alice", "session_get", pair);
  assert.equal(offline.state, "ready");
  assert.equal(offline.reason, "Its computer is offline.");
  await s.ops.sweep();
  assert.equal(s.store.get("alice", pair.task).leases[0].state, "ready");
  // It comes back in time and the lease goes on.
  await host.start();
  await s.ops.sweep();
  assert.equal(s.store.get("alice", pair.task).leases[0].state, "ready");
  await host.stop();
  await new Promise((r) => setTimeout(r, 800));
  await s.ops.sweep();
  const ended = await s.json("alice", "session_get", pair);
  assert.equal(ended.state, "failed");
  assert.equal(ended.endReason, "failed");
  host.commands.length = 0;
  await host.start();
  await until(() => host.commands.some((c) => c.action.type === "stop"));
  assert.equal(host.commands[0].lease, pair.lease);
  assert.deepEqual(host.leases, []);
});

test("a replacement link from the same person only takes over after revocation and inherits no session", async (t) => {
  const s = await setup({ actionMs: 2000 });
  t.after(s.close);
  const old = s.fakeHost("alice+mac");
  const replacement = s.fakeHost("alice+new", "Replacement", old.id);
  await old.start();
  const pair = await book(s.json, "alice");
  await old.stop();

  await assert.rejects(replacement.poll(), /HOST_TAKEN/);
  assert.equal((await old.poll()).leases.length, 1);
  const pending = assert.rejects(
    s.json("alice", "device_act", { ...pair, action: { type: "screen" } }),
    /HOST_TIMEOUT/,
  );
  const sent = await old.poll();
  assert.equal(sent.commands[0].action.type, "screen");
  s.revoked.add("mac");
  const rebound = await replacement.poll([
    { id: sent.commands[0].id, ok: true },
  ]);
  assert.deepEqual(rebound.commands, []);
  assert.deepEqual(rebound.leases, []);
  await pending;
  const replay = await s.request(
    "alice+new",
    "host/replay?" + new URLSearchParams(pair),
    mp4,
  );
  assert.equal(replay.status, 404);
  await s.ops.sweep();
  assert.equal(
    (await s.json("alice", "session_get", pair)).endReason,
    "failed",
  );

  await replacement.start();
  const own = await book(s.json, "alice");
  assert.equal(replacement.commands[0].lease, own.lease);
  assert.notEqual(own.lease, pair.lease);
});
