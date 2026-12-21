import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { fixture } from "./studio-fixture.js";
import { browsers } from "../src/qa/humboldt.js";

test("Compare groups three web profiles, seeks recordings and focuses on mobile", async (t) => {
  const original = process.env;
  process.env = { ...original, DEVICES_ZERO_COST: "1", SHIPLY_QA_BETA: "1" };
  t.after(() => {
    process.env = original;
  });
  const dir = mkdtempSync(join(tmpdir(), "compare-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const media = ["web", "android", "ios"].map((name, i) => {
    const path = "studio/preview/assets/humboldt-" + name + ".png";
    const file = dir + "/" + name + ".webm";
    execFileSync("ffmpeg", [
      "-loglevel",
      "error",
      "-loop",
      "1",
      "-framerate",
      "4",
      "-i",
      path,
      "-t",
      String(5 + i),
      "-vf",
      "scale=trunc(iw/4)*2:trunc(ih/4)*2",
      "-pix_fmt",
      "yuv420p",
      "-threads",
      "2",
      "-c:v",
      "libvpx",
      "-deadline",
      "realtime",
      "-f",
      "webm",
      file,
    ]);
    return {
      video: readFileSync(file, "base64"),
      shots: Array(8).fill({
        step: "inicio",
        data: readFileSync(path, "base64"),
      }),
    };
  });
  const { base, close, stats } = await fixture(0, [], undefined, async () => ({
    revision: "a".repeat(40),
    status: "linux-only",
    minutes: 0,
    cents: 0,
    profiles: browsers.map((target, i) => ({
      target,
      engine: "fixture",
      passed: true,
      checks: 11,
      ...media[i < 3 ? 0 : i === 4 ? 2 : 1],
    })),
  }));
  t.after(close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const output = "artifacts/compare";
  const capture = !!process.env.COMPARE_PROOF;
  if (capture) mkdirSync(output, { recursive: true });
  const size = { width: 1440, height: 960 };
  const page = await browser.newPage({
    baseURL: base,
    viewport: size,
    recordVideo: capture ? { dir: output, size } : undefined,
  });
  page.setDefaultTimeout(15000);
  page.on("pageerror", console.error);
  const begin = await page.request.get("/studio-api/login", {
    maxRedirects: 0,
  });
  const state = new URL(begin.headers().location).searchParams.get("state");
  await page.request.get("/studio-api/callback?code=alice&state=" + state);
  await page.goto("/dashboard#linux");
  await page.locator("textarea").first().fill("web/home.ts");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Run on Linux").click();
  const clips = page.locator(".viewer-screen video");
  await clips.nth(5).waitFor();
  const shot = async (name: string) => {
    if (capture) {
      await page.waitForTimeout(1400);
      await page.screenshot({ path: output + "/" + name + ".png" });
    }
  };
  await shot("desktop");
  assert.equal(await page.locator(".viewer-screen video[controls]").count(), 0);
  const positions = await clips.evaluateAll((list) =>
    list.map((v) => v.getBoundingClientRect().bottom),
  );
  assert.ok(
    Math.max(...positions.slice(0, 3)) - Math.min(...positions.slice(0, 3)) <
      30,
  );
  assert.ok(positions[3] > positions[0]);
  await button("Play all").click();
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll(".viewer-screen video")).every(
      (v) => (v as HTMLVideoElement).currentTime > 0,
    ),
  );
  await shot("playing");
  await button("Pause all").click();
  const seek = page.locator(".viewer-playback input");
  await seek.fill("3");
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll(".viewer-screen video")).every(
      (v) => Math.abs((v as HTMLVideoElement).currentTime - 3) < 0.1,
    ),
  );
  await button("Focus Pixel profile").click();
  assert.equal(await page.locator(".viewer-card:visible").count(), 1);
  await page.locator(".viewer-card:visible video[controls]").waitFor();
  await shot("focus");
  await button("← All profiles").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await shot("mobile");
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  assert.equal(stats.acquired, 0);
  await page.close();
});
