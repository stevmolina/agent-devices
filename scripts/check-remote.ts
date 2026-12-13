// Local integration. No cloud credentials, paid devices or non-test desktops.
import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { Operations } from "../src/operations.js";
import { Registry } from "../src/provider.js";
import { Store, digest } from "../src/store.js";
import { privateFleet } from "../src/private.js";
import { http } from "../src/http.js";
import { serveViewer } from "../src/viewer.js";
const serial = process.env.ANDROID_SERIAL;
const adb = (...args: string[]) =>
  execFileSync("adb", ["-s", serial!, ...args], { encoding: "utf8" });
if (serial) {
  assert.match(serial, /^emulator-\d+$/);
  assert.equal(process.env.TEST_DISPLAY, "isolated");
  assert.equal(
    adb("emu", "avd", "name").split("\n")[0].trim(),
    "ViewerDisposable",
  );
  adb("shell", "am", "start", "-a", "android.settings.SETTINGS");
}
mkdirSync("artifacts", { recursive: true });
const dir = mkdtempSync("artifacts/check-");
const db = new Store(dir),
  token = randomUUID(),
  owner = randomUUID();
const fleet = privateFleet(
  JSON.stringify({ "android.emulator": digest(token) }),
  db,
);
fleet.provider.privateOwner = owner;
fleet.provider.rate = () => ({ source: "Local test", fixedCents: 0 });
const ops = new Operations(db, () => new Registry([fleet.provider]));
const port = Number(process.env.PORT ?? 19438);
const root = "http://127.0.0.1:" + port;
const app = http(ops, {
  fleet,
  resource: root + "/mcp",
  issuer: "https://example.test",
  allowedOwner: owner,
  verify: async (t) => t,
});
const server = app.listen(port, "127.0.0.1");
await new Promise<void>((resolve, reject) => {
  server.once("listening", resolve);
  server.once("error", reject);
});
const runner = spawn(".venv/bin/python", ["runner/check.py"], {
  stdio: "inherit",
  env: { ...process.env, PORT: String(port), RUNNER_TOKEN: token },
});
let proxy: Awaited<ReturnType<typeof serveViewer>> | undefined;
let browser, link: { task: string; lease: string } | undefined;
try {
  const { task } = (await ops.call(owner, "task_create", {
    key: "check",
    goal: "isolated",
  })) as any;
  for (let i = 0; i < 50; i++) {
    await wait(500);
    try {
      const { lease } = (await ops.call(owner, "device_acquire", {
        task,
        key: "check" + i,
        os: "android",
        kind: "emulator",
        capabilities: ["input", "screen"],
        expectedProvider: "private",
        minutes: 3,
      })) as any;
      link = { task, lease };
      break;
    } catch (e) {
      if (!String(e).includes("OFFLINE")) throw e;
    }
  }
  assert.ok(link);
  proxy = await serveViewer(
    { pixel: { ...link, role: "control" } },
    async () => {
      throw Error();
    },
    async (body) => {
      const r = await fetch(root + "/viewer", {
        method: "POST",
        headers: {
          authorization: "Bearer " + owner,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw Error("Denied");
      return r.json();
    },
  );
  browser = await chromium.launch({ executablePath: process.env.TEST_BROWSER });
  const context = await browser.newContext({
    viewport: { width: 1080, height: 1000 },
    recordVideo: { dir, size: { width: 1080, height: 1000 } },
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log(e.message));
  page.on("console", (e) => {
    if (e.type() === "error") console.log(e.text().slice(0, 100));
  });
  await page.goto(proxy.origin + "/live#" + proxy.key);
  page.setDefaultTimeout(18000);
  const shot = async (name: string) => {
    await page.screenshot({ path: dir + "/" + name + ".png" });
    console.log(name);
  };
  await wait(2500);
  await shot("initial");
  const canvas = page.locator("canvas");
  await canvas.waitFor();
  await shot("watch");
  await page.getByText("Record", { exact: true }).click();
  await page.getByText("Take control", { exact: true }).click();
  await page.getByText("Resume agent", { exact: true }).waitFor();
  const agent = () =>
    ops.call(owner, "device_act", {
      ...link,
      action: { type: "press-key", key: "escape" },
    });
  await assert.rejects(agent(), /HUMAN_CONTROL/);
  console.log("Agent input rejected during takeover");
  await wait(1100);
  const box = (await canvas.boundingBox())!;
  const x = box.x + box.width * 0.5,
    y = box.y + box.height * 0.52;
  await page.mouse.click(x, y);
  await wait(1900);
  await shot("control");
  await page.mouse.move(x, y + 100);
  await page.mouse.down();
  await page.mouse.move(x, y - 90, { steps: 10 });
  await page.mouse.up();
  await wait(1600);
  await page.mouse.wheel(0, 200);
  await wait(1100);
  await canvas.press("Escape");
  await wait(1700);
  await shot("back");
  await page.getByText("Resume agent", { exact: true }).click();
  await page.getByText("Take control", { exact: true }).waitFor();
  await agent();
  console.log("Agent input accepted after resume");
  await wait(1400);
  await shot("resumed");
  await page.getByText("Stop recording").click();
  await page.getByText("Replay", { exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLVideoElement>("dialog video")?.currentTime! >
      1,
  );
  await shot("replay");
  await wait(2000);
  await page.getByText("Close replay").click();
  await page.getByText("Disconnect", { exact: true }).click();
  await wait(1000);
  await shot("closed");
  await context.close();
  console.log(dir);
} finally {
  await browser?.close();
  proxy?.server.close();
  try {
    if (link)
      assert.equal(
        ((await ops.call(owner, "device_release", link)) as any).state,
        "released",
      );
  } finally {
    runner.kill();
    server.close();
    db.close();
  }
}
