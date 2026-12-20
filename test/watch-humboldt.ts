// Opt in only on a trusted Linux development host with the pinned Docker image.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import test from "node:test";
import { chromium } from "playwright";
import { fixture } from "./studio-fixture.js";

test(
  "private viewer follows the real isolated Linux worker through release",
  { timeout: 365000 },
  async (t) => {
    process.env.DEVICES_ZERO_COST = "1";
    process.env.SHIPLY_QA_BETA = "1";
    const { base, close, stats } = await fixture();
    t.after(close);
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const output = "artifacts/private-view";
    mkdirSync(output, { recursive: true, mode: 0o700 });
    const size = { width: 1440, height: 940 };
    const page = await browser.newPage({
      baseURL: base,
      viewport: size,
      recordVideo: { dir: output, size },
    });
    page.on("pageerror", (error) => console.error(error.message));
    const begin = await page.request.get("/studio-api/login", {
      maxRedirects: 0,
    });
    const state = new URL(begin.headers().location).searchParams.get("state");
    await page.request.get("/studio-api/callback?code=alice&state=" + state);
    const shot = async (name: string) => {
      console.log(name, Date.now());
      await page.screenshot({ path: output + "/" + name + ".png" });
    };
    await page.goto("/dashboard#linux");
    await page.locator("textarea").first().fill("web/home.ts");
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await button("Run on Linux").click();
    await page.waitForURL(/dashboard\?run=[a-f0-9-]+#live/);
    const images = page.locator(".viewer-screen img");
    await images.nth(1).waitFor({ timeout: 60000 });
    await page.waitForTimeout(2050);
    await shot("wall");
    await button("Focus Chromium").click();
    await button("Take control").click();
    await button("Resume agent").waitFor();
    await shot("control");
    await page.waitForTimeout(1800);
    const held = page.locator(".can-tap img");
    const done = page.waitForResponse(
      (r) =>
        r.url().endsWith("/control") && r.request().postDataJSON().op === "tap",
    );
    await held.click({ position: { x: 12, y: 12 } });
    assert.equal((await done).status(), 200);
    await button("Resume agent").click();
    await button("Take control").waitFor();
    await button("← All profiles").click();
    const videos = page.locator(".viewer-screen video");
    await page
      .getByText(/Worker failed|Linux passed|Stopped on Linux/)
      .first()
      .waitFor({ timeout: 300000 });
    await videos.nth(5).waitFor({ timeout: 8000 });
    assert.equal(
      await page.getByText("11/11 checks · Passed", { exact: true }).count(),
      6,
    );
    assert.equal(stats.acquired, 0);
    await page.reload();
    await button("Focus Chromium").click();
    const clip = page.locator(".viewer-card:visible video");
    await clip.evaluate(async (v: HTMLVideoElement) => {
      v.muted = true;
      await v.play();
    });
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLVideoElement>(".viewer-card video")!
          .currentTime > 1.5,
    );
    await shot("replay");
    await page.waitForTimeout(2200);
    await button("← All profiles").click();
    await button("Focus Pixel profile").click();
    await clip.evaluate(async (v: HTMLVideoElement) => {
      v.muted = true;
      await v.play();
    });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await page.locator(".viewer-card:visible").scrollIntoViewIfNeeded();
    await page.waitForTimeout(1400);
    await shot("mobile");
    await page.close();
    console.log("recording", await page.video()!.path());
  },
);
