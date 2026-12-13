import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { googlePipes, consentURL } from "../src/google.js";
import { http } from "../src/http.js";
import type { Operations } from "../src/operations.js";

test("Google Pipes HTTP flow with simulated providers: owner only, repeated checks and reconnect", async (t) => {
  const events: string[] = [];
  let active = false;
  const url =
    "https://api.workos.com/data-integrations/demo/authorize-redirect";
  const google = googlePipes("fixture", async (address, init) => {
    assert.equal(init?.redirect, "error");
    const header = new Headers(init.headers).get("authorization");
    if (address === "https://openidconnect.googleapis.com/v1/userinfo") {
      assert.equal(header, "Bearer synthetic");
      events.push("identity");
      return Response.json({
        sub: "private-identity",
        email: "private@example.invalid",
      });
    }
    assert.equal(header, "Bearer fixture");
    assert.deepEqual(JSON.parse(String(init.body)), { user_id: "owner" });
    assert.equal(init.method, "POST");
    if (
      address === "https://api.workos.com/data-integrations/google/authorize"
    ) {
      events.push("connect");
      return Response.json({ url });
    }
    assert.equal(
      address,
      "https://api.workos.com/data-integrations/google/token",
    );
    events.push("token");
    return Response.json({
      active,
      access_token: {
        access_token: "synthetic",
        scopes: ["openid", "email"],
        missing_scopes: [],
      },
    });
  });
  const server = (await import("node:http"))
    .createServer()
    .listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const a = server.address();
  assert(a && typeof a === "object");
  const base = "http://127.0.0.1:" + a.port;
  server.on(
    "request",
    http({} as Operations, {
      issuer: "https://example.invalid",
      resource: base + "/mcp",
      allowedOwner: "owner",
      verify: async (token) => ({ subject: token, org: "org_A" }),
      google,
    }),
  );
  const post = (action: string, user = "owner", body = {}) =>
    fetch(base + "/api/v1/google/" + action, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        authorization: "Bearer " + user,
      },
      body: JSON.stringify(body),
    });
  for (const action of ["connect", "check"]) {
    assert.equal((await post(action, "different")).status, 401);
    assert.equal(
      (await post(action, "owner", { user_id: "different" })).status,
      400,
    );
  }
  assert.deepEqual(events, []);
  assert.deepEqual(await (await post("check")).json(), { verified: false });
  for (let i = 0; i < 2; i++) {
    const consent = await post("connect");
    assert.equal(consent.headers.get("cache-control"), "no-store");
    assert.deepEqual(await consent.json(), { url });
    active = true;
    for (let n = 0; n < 2; n++)
      assert.deepEqual(await (await post("check")).json(), { verified: true });
  }
  assert.deepEqual(events, [
    "token",
    ...Array(2)
      .fill(["connect", "token", "identity", "token", "identity"])
      .flat(),
  ]);
});
test("reject unexpected consent hosts and non-identity grants before contacting Google", async () => {
  for (const value of [
    "https://example.invalid",
    "http://api.workos.com",
    "https://api.workos.com@example.invalid",
  ])
    assert.throws(() => consentURL(value));
  let calls = 0;
  const google = googlePipes("fixture", async () => {
    calls++;
    return Response.json({
      active: true,
      access_token: {
        access_token: "synthetic",
        scopes: ["openid", "https://www.googleapis.com/auth/drive"],
      },
    });
  });
  await assert.rejects(google.check("owner"));
  assert.equal(calls, 1);
});

test("public deployment denies a second signed-in admin and regular team member before Pipes", async (t) => {
  const server = (await import("node:http"))
    .createServer()
    .listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const a = server.address();
  assert(a && typeof a === "object");
  const base = "http://127.0.0.1:" + a.port;
  const network = fetch;
  t.mock.method(
    globalThis,
    "fetch",
    async (address: string, init: RequestInit) => {
      assert.equal(address, "https://issuer.invalid/oauth2/userinfo");
      const sub = new Headers(init.headers).get("authorization")?.slice(7);
      return Response.json({
        sub,
        email: sub + "@example.org",
        email_verified: true,
      });
    },
  );
  let calls = 0;
  server.on(
    "request",
    http({} as Operations, {
      issuer: "https://issuer.invalid",
      resource: base + "/mcp",
      allowedOwner: "owner",
      verify: async (token) => token,
      publicAccess: true,
      adminEmails: new Set(["owner@example.org", "admin@example.org"]),
      google: googlePipes("fixture", async () => {
        calls++;
        throw Error("private provider details");
      }),
    }),
  );
  for (const user of ["admin", "member", "owner"]) {
    for (const action of ["check", "connect"]) {
      const res = await network(base + "/api/v1/google/" + action, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          authorization: "Bearer " + user,
        },
        body: "{}",
      });
      assert.equal(res.status, user === "owner" ? 502 : 403);
      assert.doesNotMatch(await res.text(), /private provider details/);
    }
    assert.equal(calls, user === "owner" ? 2 : 0);
  }
});
