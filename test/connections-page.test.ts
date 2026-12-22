import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { chromium } from "playwright";
import { Connections } from "../src/connections.js";
import { fixture } from "./studio-fixture.js";
import { connectError, FakeAccount, KEY } from "./namespace-fake.js";

test("Studio: connect a Namespace key, see errors and disconnect", async (t) => {
  const account = new FakeAccount();
  const f = await fixture(0, [], undefined, undefined, {
    connections: (store, dir) =>
      new Connections(
        join(dir, "connections.sqlite"),
        randomBytes(32).toString("base64"),
        store,
        () => account,
      ),
  });
  t.after(() => f.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({
    baseURL: f.base,
    viewport: { width: 390, height: 844 },
  });
  const login = await context.request.get("/studio-api/login", {
    maxRedirects: 0,
  });
  const state = new URL(login.headers().location).searchParams.get("state")!;
  await context.request.get("/studio-api/callback", {
    params: { code: "alice", state },
    maxRedirects: 0,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const logged: string[] = [];
  page.on("console", (m) => logged.push(m.text()));
  await page.goto("/dashboard#connections");
  const card = page.locator(".connection");
  await card.getByText("Not connected").waitFor();
  // Long commands scroll inside their box, never the page.
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  const input = page.getByLabel("Namespace key");
  const connect = page.getByRole("button", { name: "Connect", exact: true });

  account.findError = () => connectError(16);
  await input.fill(KEY);
  await connect.click();
  await page.getByText("Namespace did not accept this key.").waitFor();
  assert.equal(await input.inputValue(), "");

  account.findError = undefined;
  await input.fill(KEY);
  await connect.click();
  await card.getByText("Connected since").waitFor();
  assert.equal(await input.inputValue(), "");
  assert.equal(await input.isVisible(), false);
  await page.getByRole("button", { name: "Replace key" }).click();
  await input.waitFor();
  const kept = await page.evaluate(
    () =>
      document.documentElement.outerHTML +
      location.href +
      JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
  );
  assert(!(kept + logged.join()).includes(KEY));

  await page.getByRole("button", { name: "Disconnect" }).click();
  await page.locator("#sheet .primary").click();
  await card.getByText("Not connected").waitFor();
  assert.equal(f.connections!.connected("alice"), false);
});
