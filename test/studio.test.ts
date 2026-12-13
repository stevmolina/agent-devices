import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createDevices, toggleAll } from "../studio/preview/profiles.js";
import { createStudio } from "../src/studio-web.js";
test("Studio restores only current platforms and keeps linked devices independent", () => {
  const profiles = createDevices(null, "iphone,unknown");
  assert.equal(profiles.length, 7);
  assert.deepEqual(
    profiles.filter((p) => p.selected).map((p) => p.name),
    ["iPhone"],
  );
  toggleAll(profiles, false);
  assert.ok(profiles.every((p) => p.selected));
  toggleAll(profiles, false);
  assert.equal(profiles.filter((p) => p.selected).length, 6);
  assert.equal(
    createDevices(null, "unknown").filter((p) => p.selected).length,
    6,
  );
  const live = createDevices(["se", "iphone"], "mac");
  assert.deepEqual(
    live.map((p) => p.name),
    ["iPhone", "iPhone 2"],
  );
  assert.ok(live.every((p) => p.selected));
});
test("Studio serves the workspace and QA without a live session endpoint", async (t) => {
  const server = createStudio().listen(0, "127.0.0.1");
  t.after(() => {
    server.close();
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = "http://127.0.0.1:" + address.port;
  for (const path of [
    "/",
    "/qa",
    "/dashboard",
    "/workspace.js",
    "/vault.js",
    "/sample-app.html",
    "/report.html",
    "/app.js",
    "/profiles.js",
    "/picker.js",
    "/ui.js",
    "/shop.js",
    "/report.js",
    "/result-dialog.js",
  ]) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200, path);
    if (path.endsWith(".js"))
      assert.match(response.headers.get("content-type")!, /javascript/);
  }
  assert.equal((await fetch(base + "/live")).status, 404);
  assert.equal((await fetch(base + "/frame", { method: "POST" })).status, 404);
});
