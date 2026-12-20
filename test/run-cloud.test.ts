import { test } from "node:test";
import assert from "node:assert/strict";
import { runCloud } from "../src/qa/run-cloud.js";

for (const platform of ["ios", "android"] as const)
  test("SDK transport fixture: " + platform, async (t) => {
    const request = {
      orgId: "org",
      userId: "user",
      platform,
      requestId: "shiply-test-request-0001",
    };
    const session = {
      id: "one",
      platform,
      orgId: "org",
      status: "active",
      createdAt: "2026-01-01T00:00:00Z",
      expiresAt: "2026-01-01T00:02:00Z",
    };
    let calls = 0,
      creates = 0,
      deletes = 0,
      allow = false,
      broken = false,
      stuck = false;
    t.mock.method(
      globalThis,
      "fetch",
      async (url: string, init: RequestInit) => {
        calls++;
        const path = new URL(url).pathname;
        assert.equal(new URL(url).origin, "https://api.run.cloud");
        const body = JSON.parse(String(init.body ?? "{}"));
        if (path.endsWith("/account"))
          return Response.json({
            userId: "user",
            orgs: ["org"],
            runCloud: true,
          });
        if (path.endsWith("/me"))
          return Response.json({ userId: "user", balanceMinutes: 10 });
        if (path.endsWith("/usage")) return Response.json({ items: [] });
        if (path.endsWith("/" + platform)) {
          assert.equal(body.hardTimeout, "2m");
          assert.equal(body.inactivityTimeout, "60s");
          assert.equal(
            new Headers(init.headers).get("idempotency-key"),
            request.requestId,
          );
          creates++;
          return Response.json(session);
        }
        if (path.endsWith("/open-url"))
          return Response.json({
            ok: true,
            device: "phone",
            platform,
            sessionId: "one",
            leaseId: "fixture",
            url: body.url,
          });
        if (path.endsWith("/screenshot"))
          return new Response(
            new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
            { headers: { "Content-Type": "image/png" } },
          );
        if (path.endsWith("/interactions")) {
          if (broken) throw Error("sensitive provider details");
          assert.equal(body.button, "home");
          return Response.json({
            ok: true,
            status: "completed",
            sessionId: "one",
            platform,
          });
        }
        assert.ok(path.endsWith("/one"));
        if (init.method === "DELETE") deletes++;
        return Response.json({
          ...session,
          status: stuck ? "active" : "released",
        });
      },
    );
    const original = process.env;
    try {
      process.env = {
        ...original,
        DEVICES_ZERO_COST: "1",
        DEVICES_ALLOW_BOOKINGS: "1",
      };
      const run = runCloud("fixture", async () => allow);
      await assert.rejects(run(request), /BOOKINGS_DISABLED/);
      assert.equal(calls, 0);
      // Only the intercepted SDK transport runs in this test process.
      process.env = { ...process.env, DEVICES_ZERO_COST: "0" };
      await assert.rejects(run(request), /NOT_AUTHORIZED/);
      assert.equal(creates, 0);
      allow = true;
      const result = await run(request);
      assert.equal(result.released, true);
      assert.equal(result.screenshots.home.length, 8);
      broken = true;
      await assert.rejects(run(request), /^Error: CONTROL_FAILED$/);
      stuck = true;
      await assert.rejects(run(request), /RELEASE_UNCONFIRMED/);
      assert.equal(creates, 3);
      assert.equal(deletes, 3);
    } finally {
      process.env = original;
    }
  });
