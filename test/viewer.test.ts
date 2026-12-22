import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { linkedScreens, serveViewer } from "../src/viewer.js";

const phone = { task: randomUUID(), lease: randomUUID(), touch: [393, 852] };
const tablet = { task: randomUUID(), lease: randomUUID() };
const links = { iphone: phone, ipad: tablet };
const base64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
function fixture() {
  const actions: object[] = [];
  let expires = Date.now() + 60000;
  return {
    actions,
    expire() {
      expires = 0;
    },
    async call(op: string, args: object) {
      const { task } = args as { task: string };
      const binding = task === phone.task ? phone : tablet;
      if (op === "task_status")
        return {
          task,
          leases: [
            {
              lease: binding.lease,
              until: expires,
              state: "ready",
              target: {
                os: "ios",
                kind: "simulator",
                model: binding === phone ? "iphone" : "ipad",
                capabilities: ["screen", "tap"],
              },
            },
          ],
        };
      assert.equal(op, "device_act");
      actions.push(args);
      return { base64 };
    },
  };
}
test("viewer keeps each frame and optional tap bound to its current lease", async () => {
  const ctx = fixture();
  const read = linkedScreens(links, ctx.call);
  const [a, b] = await Promise.all([
    read({ slot: "iphone" }),
    read({ slot: "ipad" }),
  ]);
  assert.equal(a.control, true);
  assert.equal(b.control, false);
  assert.equal(b.image, "data:image/png;base64," + base64);
  await read({ slot: "iphone", tap: [0.5, 0.5] });
  await assert.rejects(read({ slot: "ipad", tap: [0, 0] }), /READ_ONLY/);
  await assert.rejects(read({ slot: "iphone", tap: [1, 0] }));
  await assert.rejects(read({ slot: "iphone", action: "exec" }));
  assert.deepEqual(ctx.actions, [
    { task: phone.task, lease: phone.lease, action: { type: "screen" } },
    { ...tablet, action: { type: "screen" } },
    {
      task: phone.task,
      lease: phone.lease,
      action: { type: "tap", x: 196, y: 426 },
    },
  ]);
});
test("viewer shows an Android container and ignores provider fields", async () => {
  const target = {
    os: "android",
    kind: "container",
    model: "phone",
    capabilities: ["screen", "tap"],
    limits: { abis: ["x86_64"], playServices: false },
  };
  const { task, lease } = phone;
  const until = Date.now() + 60_000;
  const read = linkedScreens({ galaxy: phone }, async (op) =>
    op === "device_act"
      ? { base64 }
      : { task, leases: [{ lease, until, state: "ready", target }] },
  );
  assert.equal(
    (await read({ slot: "galaxy" })).label,
    "android phone container",
  );
});
test("viewer rejects unlinked, wrong, stale and expired sessions before acting", async () => {
  const ctx = fixture();
  assert.throws(() => linkedScreens({ iphone: phone, se: phone }, ctx.call));
  const read = linkedScreens(
    { iphone: tablet, ipad: { ...phone, lease: randomUUID() } },
    ctx.call,
  );
  await assert.rejects(read({ slot: "mac" }), /NOT_LINKED/);
  await assert.rejects(read({ slot: "iphone" }), /WRONG_TARGET/);
  await assert.rejects(read({ slot: "ipad" }), /STALE_LEASE/);
  ctx.expire();
  await assert.rejects(
    linkedScreens(links, ctx.call)({ slot: "iphone" }),
    /LEASE_NOT_READY/,
  );
  assert.equal(ctx.actions.length, 0);
});
test("private loopback viewer isolates browser from service credentials", async (t) => {
  const ctx = fixture();
  const { server, origin, key } = await serveViewer(links, ctx.call);
  t.after(() => {
    server.close();
  });
  const page = await fetch(origin + "/live");
  assert.match(await page.text(), /live.js/);
  const post = (from: string, secret: string) =>
    fetch(origin + "/frame", {
      method: "POST",
      headers: {
        origin: from,
        "x-view-key": secret,
        "content-type": "application/json",
      },
      body: JSON.stringify({ slot: "iphone" }),
    });
  assert.equal((await post("https://example.org", key)).status, 403);
  assert.equal((await post(origin, "invalid")).status, 403);
  assert.equal(ctx.actions.length, 0);
  const res = await post(origin, key);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const text = await res.text();
  assert.ok(
    !text.includes(phone.task) &&
      !text.includes(phone.lease) &&
      !text.includes(key),
  );
  assert.ok(text.includes(base64));
});

test("Mac watch link pins its role and cannot use legacy taps or another session", async (t) => {
  const session = randomUUID();
  const seen: object[] = [];
  const { server, origin, key } = await serveViewer(
    { mac: { ...phone, role: "watch" } },
    async () => assert.fail(),
    async (input) => {
      seen.push(input);
      return { session, target: { os: "macos", kind: "vm" } };
    },
  );
  t.after(() => {
    server.close();
  });
  const post = (path: string, body: object) =>
    fetch(origin + path, {
      method: "POST",
      headers: {
        origin,
        "x-view-key": key,
        "content-type": "application/json",
      },
      body: JSON.stringify({ slot: "mac", ...body }),
    });
  assert.equal(
    (await post("/remote", { op: "open", role: "control" })).status,
    200,
  );
  assert.deepEqual(seen, [
    { task: phone.task, lease: phone.lease, role: "watch", op: "open" },
  ]);
  assert.equal((await post("/remote", { session, op: "take" })).status, 403);
  assert.equal(
    (await post("/remote", { session: randomUUID(), op: "frame" })).status,
    403,
  );
  assert.equal((await post("/frame", { tap: [0.1, 0.2] })).status, 409);
  assert.equal(seen.length, 1);
});

test("dashboard capability only reads linked screens from authorized origins", async (t) => {
  const ctx = fixture();
  const { server, origin, key, watchCode } = await serveViewer(links, ctx.call);
  t.after(() => {
    server.close();
  });
  const [port, watchKey] = watchCode.split(".");
  assert.equal(origin, "http://127.0.0.1:" + port);
  const dashboard = "https://shiply.mcpbox.dev";
  const watch = (
    data: object,
    from = dashboard,
    token = watchKey,
    method = "POST",
    path = "/watch",
  ) =>
    fetch(origin + path, {
      method,
      headers: {
        origin: from,
        "content-type": "application/json",
        "x-watch-key": token,
      },
      body: method === "POST" ? JSON.stringify(data) : undefined,
    });
  assert.equal(
    (await watch({}, "https://agent-devices.vercel.app")).status,
    200,
  );
  const options = await watch({}, dashboard, watchKey, "OPTIONS");
  assert.equal(options.status, 204);
  assert.equal(options.headers.get("access-control-allow-origin"), dashboard);
  assert.equal((await watch({}, "https://unrelated.example")).status, 403);
  assert.equal((await watch({}, dashboard, key)).status, 403);
  assert.equal((await watch({ slot: "iphone", tap: [0, 0] })).status, 400);
  assert.equal(
    (
      await watch(
        { slot: "iphone", tap: [0, 0] },
        dashboard,
        watchKey,
        "POST",
        "/WATCH/",
      )
    ).status,
    400,
  );
  assert.equal(
    (await watch({ slot: "iphone" }, dashboard, watchKey, "POST", "/frame"))
      .status,
    403,
  );
  assert.deepEqual(await (await watch({})).json(), {
    slots: ["iphone", "ipad"],
  });
  assert.equal(ctx.actions.length, 0);
  const frame = await (await watch({ slot: "iphone" })).json();
  assert.equal(frame.control, false);
  assert.equal(frame.image, "data:image/png;base64," + base64);
  ctx.expire();
  assert.deepEqual(await (await watch({ slot: "ipad" })).json(), {
    error: "LEASE_NOT_READY",
  });
  assert.equal(ctx.actions.length, 1);
});
