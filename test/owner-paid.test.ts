// With DEVICES_OWNER_PAID=1 only the owner uses the shared paid devices, and
// needs no approval for each booking inside the shared limits.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Budget, sharedLimits } from "../src/budget.js";
import { catalogs } from "../src/catalog.js";
import { serverConfig } from "../src/config.js";
import { http } from "../src/http.js";
import { Operations } from "../src/operations.js";
import { noLimits, Policy } from "../src/policy.js";
import type { Provider } from "../src/provider.js";
import { digest, Store } from "../src/store.js";

test("paid devices are for the owner, inside the standing limits", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "owner-paid-"));
  const db = new Store(dir);
  const policy = new Policy(join(dir, "policy.sqlite"));
  const budget = new Budget(join(dir, "budget.sqlite"));
  const booked: string[] = [];
  // Real Limrun prices, no Limrun.
  const limrun: Provider = {
    id: "limrun",
    accountTag: "fixture",
    targets: (["ios", "android"] as const).map((os) => ({
      os,
      kind: os === "ios" ? "simulator" : "emulator",
      model: os === "ios" ? "iphone" : "phone",
      capabilities: ["screen", "tap", "install"],
    })),
    async acquire(input) {
      input.dispatch?.();
      booked.push(input.target.os);
      return "remote";
    },
    act: async () => ({}),
    release: async () => true,
  };
  const { registry } = catalogs([limrun], {}, budget);
  const ops = new Operations(db, () => registry);
  ops.policy = policy;
  const server = createServer();
  t.after(() => {
    server.closeAllConnections();
    server.close();
    db.close();
    policy.close();
    budget.close();
    rmSync(dir, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  const issuer = "https://fixture.invalid";
  const realFetch = globalThis.fetch;
  t.mock.method(
    globalThis,
    "fetch",
    async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (String(url) !== issuer + "/oauth2/userinfo")
        return realFetch(url, init);
      const sub = new Headers(init?.headers).get("authorization")!.slice(7);
      return Response.json({
        sub,
        email: sub + "@example.org",
        email_verified: true,
      });
    },
  );
  const env = {
    DEVICES_LIVE: "1",
    DEVICES_OWNER: "owner",
    COMPUTER_API_KEY: "fixture",
    DEVICES_PUBLIC_ACCESS: "1",
    DEVICES_ALLOW_BOOKINGS: "1",
    DEVICES_ADMIN_EMAILS: "owner@example.org,admin@example.org",
  };
  assert.throws(() => serverConfig({ ...env, DEVICES_OWNER_PAID: "yes" }));
  // Everyone else must stay closed out before the limit goes away.
  assert.throws(() => serverConfig({ ...env, DEVICES_NO_LIMIT: "1" }));
  assert.equal(
    serverConfig({ ...env, DEVICES_OWNER_PAID: "1", DEVICES_NO_LIMIT: "1" })
      .noLimit,
    true,
  );
  const { ownerPaid, adminEmails, publicAccess, allowBookings } = serverConfig({
    ...env,
    DEVICES_OWNER_PAID: "1",
  });
  assert.equal(ownerPaid, true);
  server.on(
    "request",
    http(ops, {
      issuer,
      resource: origin + "/mcp",
      verify: async (token) => token,
      allowedOwner: "owner",
      adminEmails,
      publicAccess,
      allowBookings,
      ownerPaid,
      budget,
      seen(caller) {
        if (caller.account === "owner")
          policy.defaultLimits(digest(caller.subject), sharedLimits);
      },
    }),
  );
  const call = async (who: string, name: string, args: object) =>
    (
      await realFetch(origin + "/api/v1/" + name, {
        method: "POST",
        headers: {
          authorization: "Bearer " + who,
          "content-type": "application/json",
        },
        body: JSON.stringify(args),
      })
    ).json() as Promise<any>;
  const start = (key: string) => ({ goal: "test the native app", key });

  for (const who of ["admin", "member"]) {
    const { task } = await call(who, "task_create", { goal: "x", key: "t" });
    const refused = await call(who, "device_acquire", {
      task,
      key: "k",
      os: "android",
      kind: "emulator",
      capabilities: ["screen"],
      minutes: 1,
      maxCents: 500,
    });
    assert.equal(refused.error, "PAID_DEVICES_RESTRICTED", who);
    const other = await call(who, "device_start", start("s"));
    assert.notEqual(other.state, "ready", who);
  }
  assert.deepEqual(booked, []);

  // A generic native goal takes the cheaper phone, with no approval.
  const mine = await call("owner", "device_start", start("s"));
  assert.equal(mine.state, "ready", JSON.stringify(mine));
  assert.deepEqual(booked, ["android"]);
  assert.deepEqual(policy.limits(digest("owner")), sharedLimits);

  // A limit saved in Studio is never raised again.
  const none = { dailyLimitCents: 0, monthlyLimitCents: 0 };
  policy.setLimits(digest("owner"), none);
  await call("owner", "device_list", {});
  assert.deepEqual(policy.limits(digest("owner")), none);

  // No limit: books with no approval, and the choice survives a restart.
  policy.setLimits(digest("owner"), noLimits);
  const free = await call("owner", "device_start", start("n"));
  assert.equal(free.state, "ready", JSON.stringify(free));
  assert.deepEqual(policy.limits(digest("owner")), noLimits);
  assert.equal(policy.covers(digest("owner"), 900_000), true);
});
