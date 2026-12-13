import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { web } from "../src/qa/web.js";
import { Blocked, action, observation } from "../src/qa/contract.js";

for (const target of [
  "web-chromium",
  "web-firefox",
  "web-webkit",
  "web-pixel",
  "web-iphone",
] as const) {
  test(target, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "web-test-"));
    const server = createServer((_, res) => {
      res.setHeader("Content-Type", "text/html");
      res.end(`<!doctype html><input aria-label="Title"><button onclick="localStorage.saved='yes'">Save</button>
 <section style="overflow:auto;height:40px;margin-top:100px">${Array.from({ length: 10 }, (_, i) => '<div style="height:20px">' + i + "</div>").join("")}</section>
 <output></output><script>document.querySelector('output').textContent=localStorage.saved||'empty'</script>`);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    t.after(async () => {
      server.close();
      await rm(dir, { recursive: true, force: true });
    });
    const address = server.address();
    assert(address && typeof address === "object");
    const controller = new AbortController();
    const videoPath = join(dir, "video.webm");
    const s = await web.open({
      target,
      signal: controller.signal,
      videoPath,
      app: {
        id: "fixture",
        name: "Fixture",
        revision: "0".repeat(40),
        launch: { web: { url: "http://127.0.0.1:" + address.port, reset: [] } },
      },
    });
    t.after(async () => {
      await s.close();
    });
    const act = (a: unknown) => s.act(action.parse(a));
    const see = (type: string, value: string) =>
      s.observe(observation.parse({ type, on: { by: "css", value } }));
    assert.equal(await see("text", "output"), "empty");
    await assert.rejects(see("count", "["), Blocked);
    const on = { by: "label", value: "Title" };
    await act({ type: "fill", on, text: "A" });
    assert.equal(await see("value", "input"), "A");
    await act({ type: "clear", on });
    await act({ type: "press", key: "B" });
    assert.equal(await see("value", "input"), "B");
    await act({
      type: "tap",
      on: { by: "role", value: "button", name: "Save" },
    });
    await act({ type: "relaunch" });
    assert.equal(await see("text", "output"), "yes");
    await act({
      type: "scroll",
      on: { by: "css", value: "section" },
      direction: "down",
      screens: 2,
    });
    assert.equal(await see("firstInView", "div"), "4");
    assert.equal(await see("count", "div"), 10);
    for (const type of ["count", "visible", "firstInView", "text", "value"])
      assert.equal(
        await see(type, "aside"),
        type === "count" ? 0 : type === "visible" ? false : null,
      );
    await act({ type: "goto", path: "/next" });
    await act({ type: "back" });
    await s.screenshot(join(dir, "shot.png"));
    await assert.rejects(
      act({
        type: "waitFor",
        on: { by: "text", value: "missing" },
        state: "visible",
        timeoutMs: 100,
      }),
      Blocked,
    );
    controller.abort();
    await assert.rejects(act({ type: "back" }), Blocked);
    assert.deepEqual(await s.close(), { video: true });
    assert.equal(
      (await readFile(videoPath)).subarray(0, 4).toString("hex"),
      "1a45dfa3",
    );
  });
}
