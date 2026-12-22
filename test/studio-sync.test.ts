import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium, type BrowserContext } from "playwright";
import { studioApi } from "../src/studio-api.js";
import { createStudio } from "../src/studio-web.js";
import { example } from "../studio/preview/sample.js";

test("Studio: two sessions sync previews, device choices, reports and private replay", async (t) => {
  const app = express();
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
  });
  const address = server.address();
  assert(address && typeof address !== "string");
  const base = "http://127.0.0.1:" + address.port;
  const revoked = new Set<string>();
  let viewer = false,
    removed = false;
  const api = studioApi(base, ":memory:", {
    client: "fixture",
    async exchange(code, verifier) {
      assert(verifier.length > 40);
      const [subject, org] = code.split(".");
      return {
        subject,
        org,
        sid: randomUUID(),
        expires: Date.now() + (subject === "expired" ? -1 : 3600000),
      };
    },
    async member({ subject, sid }) {
      return removed || revoked.has(sid)
        ? null
        : {
            email: subject + "@example.test",
            role: viewer ? "viewer" : "member",
          };
    },
    async revoke(sid) {
      revoked.add(sid);
    },
  });
  app.use("/studio-api", api);
  app.use(createStudio());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const proof = process.env.STUDIO_PROOF;
  const context = () =>
    browser.newContext({
      baseURL: base,
      viewport: { width: 1280, height: 800 },
      ...(proof
        ? { recordVideo: { dir: proof, size: { width: 1280, height: 800 } } }
        : {}),
    });
  const first = await context(),
    second = await context();
  const login = async (ctx: BrowserContext, code: string) => {
    const response = await ctx.request.get("/studio-api/login", {
      maxRedirects: 0,
    });
    const url = new URL(response.headers().location);
    assert.equal(url.origin, "https://api.workos.com");
    assert.equal(url.searchParams.get("provider"), "authkit");
    assert.equal(url.searchParams.get("redirect_uri"), base + "/auth/callback");
    const cb = await ctx.request.get("/studio-api/callback", {
      params: { code, state: url.searchParams.get("state")! },
      maxRedirects: 0,
    });
    assert.equal(cb.status(), 303);
    assert.match(cb.headers()["set-cookie"], /HttpOnly/);
  };
  const workspace = "/studio-api/workspace";
  assert.equal((await first.request.get(workspace)).status(), 401);
  assert.equal(
    (await first.request.get("/studio-api/callback?state=bad&code=x")).status(),
    400,
  );
  const a = await first.newPage();
  a.setDefaultTimeout(15000);
  a.on("pageerror", (e) => console.error(e.message));
  const hold = async () => {
    if (proof) await new Promise((r) => setTimeout(r, 1900));
  };
  // Both a static site and a coordinator without Studio must keep local access.
  for (const status of [404, 401]) {
    await a.route("**/studio-api/workspace", (route) =>
      route.fulfill({ status }),
    );
    await a.goto("/dashboard");
    await a.getByRole("link", { name: "Open local profiles" }).waitFor();
    await a.getByRole("link", { name: "Continue as demo" }).click();
    await a.getByText("Exit demo", { exact: true }).waitFor();
    await a.unroute("**/studio-api/workspace");
  }
  const anonymous = await first.request.get(workspace);
  assert.equal(anonymous.headers()["x-studio-auth"], "workos");
  await a.goto("/qa");
  await a.getByText("Demo data", { exact: false }).first().waitFor();
  if (proof) await a.screenshot({ path: proof + "/demo.png" });
  await hold();
  await login(first, "demo.one");
  await a.goto("/dashboard#sandboxes");
  await a.locator("#create").waitFor();
  await hold();
  await a.locator("#create").click();
  await a.fill("input[name=name]", "Checkout · sync test");
  await a.locator("#sheet .primary").click();
  await a.locator("#canvas iframe").waitFor();
  await hold();
  await a.locator("#dismiss").click();
  await a.goto("/dashboard#qa");
  a.once("dialog", (d) => d.accept());
  const saved = a.waitForResponse(
    (r) => r.url().endsWith(workspace) && r.request().method() === "PUT",
  );
  const data = structuredClone(example);
  data.demo = false;
  data.runs[0].id = "QA sync test";
  await a.setInputFiles("#file", [
    {
      name: "results.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(data)),
    },
    ...["before.mp4", "after.mp4"].map((name) => ({
      name,
      mimeType: "video/mp4",
      buffer: readFileSync("studio/preview/assets/" + name),
    })),
  ]);
  assert.equal((await saved).status(), 200);
  await hold();
  const state = await (await first.request.get(workspace)).json();
  const headers = { Origin: base, "X-Studio": state.binding };
  assert.equal(
    (
      await first.request.put("/studio-api/devices", {
        headers,
        data: { models: ["ipad"] },
      })
    ).status(),
    204,
  );
  assert.equal(
    (
      await first.request.put(workspace, {
        headers,
        data: { revision: 0, state: state.state },
      })
    ).status(),
    409,
  );
  assert.equal(
    (
      await first.request.put(workspace, {
        headers: { ...headers, Origin: "https://example.test" },
        data: {},
      })
    ).status(),
    403,
  );
  await first.close();
  await login(second, "demo.one");
  const b = await second.newPage();
  b.setDefaultTimeout(15000);
  // The carousel can embed a real site. Keep this account test offline.
  await b.route("https://**/*", (route) => route.abort());
  await b.goto("/");
  await b.getByRole("button", { name: "Devices, 1 selected" }).waitFor();
  await b.getByRole("link", { name: "Dashboard" }).click();
  await b.locator("#hamburger").waitFor();
  await b.goto("/dashboard#sandboxes");
  await b.getByText("Checkout · sync test", { exact: true }).waitFor();
  if (proof) await b.screenshot({ path: proof + "/synced.png" });
  await hold();
  await b.goto("/dashboard#qa");
  await b
    .locator("#history option")
    .filter({ hasText: "QA sync test" })
    .first()
    .waitFor({ state: "attached" });
  await b.locator("button.recorded").first().click();
  await b.locator("#detail video").first().waitFor();
  await b.waitForFunction(
    () =>
      Array.from(
        document.querySelectorAll<HTMLVideoElement>("dialog video"),
      ).some((v) => v.readyState >= 2),
    null,
    { timeout: 5000 },
  );
  await hold();
  if (proof) await b.screenshot({ path: proof + "/replay.png" });
  const clip = "/studio-api/clips/" + state.state.projects[0].clips[0].id;
  assert.equal(
    (
      await second.request.get(clip, { headers: { Range: "bytes=0-9" } })
    ).status(),
    206,
  );
  const other = await context();
  assert.equal((await other.request.get(clip)).status(), 401);
  for (const code of ["other.one", "demo.two"]) {
    await login(other, code);
    assert.equal((await other.request.get(clip)).status(), 404);
    assert.equal(
      (await (await other.request.get(workspace)).json()).state,
      null,
    );
  }
  await login(other, "expired.one");
  assert.equal((await other.request.get(workspace)).status(), 401);
  await login(other, "import.one");
  const local = await other.newPage();
  local.setDefaultTimeout(15000);
  await local.goto("/local");
  await local.click("#switch");
  const fixture = randomUUID();
  await local.fill("[name=email]", "import@example.test");
  await local.fill("[name=pass]", fixture);
  await local.fill("[name=confirm]", fixture);
  await local.click("#auth .primary");
  await local.waitForSelector("#hamburger");
  const ciphertext = () =>
    local.evaluate(() =>
      localStorage.getItem("agent-studio.v1.import@example.test"),
    );
  const original = await ciphertext();
  assert(original && !original.includes(fixture));
  await local.goto("/dashboard");
  await local.click("#hamburger");
  await local.click("#account");
  assert.equal((await (await other.request.get(workspace)).json()).state, null);
  await local.click("#importLocal");
  await local.fill("#sheet [name=password]", fixture);
  await local.click("#sheet .primary");
  await local.waitForSelector("#sheet", { state: "hidden" });
  const imported = await (await other.request.get(workspace)).json();
  assert.equal(imported.state.projects.length, 2);
  assert(!JSON.stringify(imported.state).includes(fixture));
  assert(!("secrets" in imported.state.projects[1]));
  assert.equal(await ciphertext(), original);
  await other.close();
  const current = await (await second.request.get(workspace)).json();
  viewer = true;
  assert.equal(
    (
      await second.request.put(workspace, {
        headers: { Origin: base, "X-Studio": current.binding },
        data: { revision: current.revision, state: current.state },
      })
    ).status(),
    403,
  );
  removed = true;
  assert.equal((await second.request.get(clip)).status(), 403);
  removed = false;
  await b.keyboard.press("Escape");
  await b.locator("#hamburger").click();
  await b.locator("#account").click();
  await b.locator("#lock").click();
  await b.waitForURL(base + "/");
  await hold();
  assert.equal((await second.request.get(clip)).status(), 401);
  assert.equal(revoked.size, 1);
  await second.close();
});
