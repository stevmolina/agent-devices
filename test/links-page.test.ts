import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import express from "express";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { Links } from "../src/links.js";
import { Operations } from "../src/operations.js";
import { offline } from "../src/offline.js";
import { Registry } from "../src/provider.js";
import { Store } from "../src/store.js";
import { studioApi } from "../src/studio-api.js";
import { createStudio } from "../src/studio-web.js";
import { http } from "../src/http.js";

test("Studio: sign in, approve a linked app on a phone and remove it", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "links-page-"));
  const store = new Store(dir);
  const app = express();
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error();
  const base = "http://127.0.0.1:" + address.port;
  const links = new Links(join(dir, "links.sqlite"), {
    origin: base,
    person: async () => ({ email: "alice@example.test", role: "owner" }),
  });
  const studio = studioApi(
    base,
    ":memory:",
    {
      client: "fixture",
      async exchange() {
        return {
          subject: "alice",
          org: "",
          sid: randomUUID(),
          expires: Date.now() + 3600000,
        };
      },
      async member() {
        return { email: "alice@example.test", role: "owner" };
      },
      async revoke() {},
    },
    store,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    links,
  );
  const api = http(new Operations(store, () => new Registry([offline()])), {
    studio,
    links,
    issuer: "https://fixture.invalid",
    resource: base + "/mcp",
    allowedOwner: "alice",
    verify: async () => {
      throw Error();
    },
  });
  // WorkOS is played by the browser below, so /login leads back to /callback.
  app.use(["/studio-api", "/link"], (req, res, next) => {
    req.url = req.originalUrl;
    api(req, res, next);
  });
  app.use(createStudio());
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    server.closeAllConnections();
    server.close();
    links.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const context = await browser.newContext({
    baseURL: base,
    viewport: { width: 390, height: 844 },
  });
  await context.route("**/studio-api/login*", async (route) => {
    const res = await route.fetch({ maxRedirects: 0 });
    const state = new URL(res.headers().location).searchParams.get("state")!;
    await route.fulfill({
      response: res,
      status: 200,
      headers: {
        ...res.headers(),
        location: "",
        "content-type": "text/html",
      },
      body: `<meta http-equiv="refresh" content="0;url=/studio-api/callback?code=alice&state=${state}">`,
    });
  });
  const start = () =>
    fetch(base + "/link/device_authorization", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client: {
          app: "Pokebots",
          name: "Ada's MacBook <b>",
          instance: "i",
        },
        scopes: ["devices", "replays", "control"],
      }),
    }).then((r) => r.json() as Promise<any>);
  const started = await start();
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // No session yet: the code must come back from the sign-in redirect.
  await page.goto(started.verification_uri_complete);
  const panel = page.getByRole("region", { name: "Connect an app" });
  await panel.getByText(started.user_code).waitFor();
  await panel.getByText("Pokebots shows this code. Is it the same?").waitFor();
  await panel.getByText("Ada's MacBook <b>").waitFor();
  await panel.getByText("Take control of a live device").waitFor();
  const fits = () =>
    page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  assert(await fits());
  for (const name of ["Connect", "Cancel"]) {
    const box = await panel
      .getByRole("button", { name, exact: true })
      .boundingBox();
    assert(box!.height >= 44 && box!.width >= 44, name);
  }
  if (process.env.LINK_SHOTS)
    await page.screenshot({
      path: join(process.env.LINK_SHOTS, "link-request.png"),
      fullPage: true,
    });
  // Keyboard only.
  await panel.getByRole("button", { name: "Connect", exact: true }).focus();
  await page.keyboard.press("Enter");
  await panel.getByText("Done. Go back to Pokebots.").waitFor();
  assert.equal(new URL(page.url()).search, "");
  const remove = page.getByRole("button", { name: /^Remove Pokebots on/ });
  await remove.waitFor();
  assert((await remove.boundingBox())!.height >= 44);
  assert(await fits());
  if (process.env.LINK_SHOTS)
    await page.screenshot({
      path: join(process.env.LINK_SHOTS, "link-done.png"),
      fullPage: true,
    });

  await remove.click();
  await page.locator("#sheet .primary").click();
  await page.getByText("No apps are linked.").waitFor();

  // The same code again, and a code nobody has.
  await page.goto(started.verification_uri_complete);
  await panel.getByText("This code was already used.").waitFor();
  assert.equal(new URL(page.url()).search, "");
  await page.goto("/dashboard?link=AAAA-AAAA#connections");
  await panel.getByText("Shiply does not know this code.").waitFor();
  const second = await start();
  await page.goto(second.verification_uri_complete);
  await panel.getByRole("button", { name: "Cancel" }).click();
  await panel.getByText("Pokebots was not connected.").waitFor();
  assert.deepEqual(errors, []);
});
