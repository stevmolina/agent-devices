import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { deviceOf } from "../src/sessions.js";
import { fixture } from "./studio-fixture.js";

test("Studio watches and controls a free Linux browser for its owner", async (t) => {
  const { base, close, store, ops } = await fixture(
    0,
    [],
    undefined,
    undefined,
    undefined,
    false,
    "shiply-linux",
  );
  t.after(close);
  const begin = await fetch(base + "/studio-api/login", { redirect: "manual" });
  const state = new URL(begin.headers.get("location")!).searchParams.get(
    "state",
  );
  const end = await fetch(
    base + "/studio-api/callback?code=alice&state=" + state,
    {
      redirect: "manual",
      headers: { cookie: begin.headers.get("set-cookie")!.split(";")[0] },
    },
  );
  const cookie = end.headers.getSetCookie().at(-1)!.split(";")[0];
  const headers: Record<string, string> = { cookie, Origin: base };
  const workspace = await (
    await fetch(base + "/studio-api/workspace", { headers })
  ).json();
  headers["X-Studio"] = workspace.binding;
  headers["Content-Type"] = "application/json";
  const live = (body?: object) =>
    fetch(base + "/studio-api/live", {
      method: body ? "POST" : "GET",
      headers,
      body: JSON.stringify(body),
    });
  const { quoteId, maxCents } = await (await live({ op: "quote" })).json();
  const { task, lease } = await (
    await live({ quoteId, maxCents, op: "launch", key: randomUUID(), confirmed: true })
  ).json();
  // Make it the free browser the runner would give.
  const row = store.get("alice", task);
  row.leases[0].target = {
    os: "linux",
    kind: "container",
    browser: "iphone",
    capabilities: ["screen", "tap", "input"],
  };
  row.leases[0].free = true;
  store.save(row);
  const replay = store.saveReplay(
    "alice",
    task,
    lease,
    Buffer.from("video"),
    "video/webm",
  )!;
  const shown = await (await live()).json();
  const [device] = shown.tasks[0].leases;
  assert.equal(device.name, "Linux browser, phone size");
  assert.equal(device.watchable, true);
  assert.equal(device.controllable, true);
  assert.equal(shown.clips[0].id, replay);
  const clip = await fetch(base + "/studio-api/clips/" + replay, { headers });
  assert.equal(await clip.text(), "video");
  const tab = randomUUID();
  const pair = { task, lease, tab };
  assert.equal((await live({ ...pair, op: "take" })).status, 200);
  // An app cannot take what Studio holds.
  const app = (await ops.view("alice", true, {
    task,
    lease,
    op: "open",
    role: "control",
  })) as { session: string };
  await assert.rejects(
    ops.view("alice", true, {
      task,
      lease,
      op: "take",
      session: app.session,
    }),
    /BUSY/,
  );
  assert.equal((await live({ ...pair, op: "tap", x: 1, y: 1 })).status, 200);
  assert.equal((await live({ ...pair, op: "resume" })).status, 200);
});

test("Android containers stay cloud devices even when a quote costs zero", () => {
  const device = deviceOf({
    provider: "instabox",
    target: {
      os: "android",
      kind: "container",
      capabilities: ["screen", "tap"],
    },
  });
  assert.equal(device.where, "cloud");
  assert.equal(device.browser, null);
  assert.doesNotMatch(device.name, /Linux browser/);
});
