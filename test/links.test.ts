import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type { Caller } from "../src/access.js";
import { verifyWith } from "../src/auth.js";
import { http } from "../src/http.js";
import { Links, requireScope, userCode, type Person } from "../src/links.js";
import { offline } from "../src/offline.js";
import { Operations } from "../src/operations.js";
import { Registry } from "../src/provider.js";
import { Store } from "../src/store.js";
import { authKit } from "../src/studio-auth.js";
import { studioApi } from "../src/studio-api.js";

// Studio, the link calls and the API on one server, with a fake WorkOS.
async function world(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "links-"));
  const store = new Store(dir);
  const clock = { at: Date.now() };
  const workos = {
    down: false,
    removed: new Set<string>(),
    calls: 0,
    viewers: new Set<string>(),
  };
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error();
  const base = "http://127.0.0.1:" + address.port;
  const person = async (subject: string, org: string) => {
    workos.calls++;
    if (workos.down) throw Error("WorkOS unavailable");
    if (workos.removed.has(subject) || workos.removed.has(subject + "." + org))
      return null;
    return {
      email: subject + "@example.org",
      role: workos.viewers.has(subject) ? "viewer" : "member",
    } as Person;
  };
  const file = join(dir, "links.sqlite");
  const links = new Links(file, { origin: base, person, now: () => clock.at });
  const ops = new Operations(store, () => new Registry([offline()]));
  const audit: unknown[] = [];
  const studio = studioApi(
    base,
    ":memory:",
    {
      client: "fixture",
      // The code is "subject" or "subject.org".
      async exchange(code) {
        const [subject, org = ""] = code.split(".");
        return {
          subject,
          org,
          sid: randomUUID(),
          expires: Date.now() + 3600000,
        };
      },
      async member({ subject }) {
        return {
          email: subject + "@example.org",
          role: workos.viewers.has(subject) ? "viewer" : "member",
        };
      },
      async revoke() {},
    },
    store,
    undefined,
    undefined,
    undefined,
    undefined,
    (event) => audit.push(event),
    links,
  );
  server.on(
    "request",
    http(ops, {
      issuer: "https://fixture.invalid",
      resource: base + "/mcp",
      allowedOwner: "owner",
      verify: async () => {
        throw Error("no WorkOS tokens here");
      },
      publicAccess: true,
      allowBookings: false,
      studio,
      links,
    }),
  );
  t.after(() => {
    server.closeAllConnections();
    server.close();
    links.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  async function send(url: string, init: RequestInit = {}) {
    const res = await fetch(base + url, { redirect: "manual", ...init });
    const text = await res.text();
    let body: any;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    return { status: res.status, body, headers: res.headers };
  }
  const post = (url: string, body: unknown, headers: object = {}) =>
    send(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const authorize = (
    scopes: string[] = ["devices", "replays"],
    name = "Studio Mac",
  ) =>
    post("/link/device_authorization", {
      client: { app: "Pokebots", name, instance: "instance-1" },
      scopes,
    });
  const poll = (device_code: string) =>
    post("/link/token", { grant_type: "device_code", device_code });
  const refresh = (refresh_token: string) =>
    post("/link/token", { grant_type: "refresh_token", refresh_token });
  const api = (token: string, op = "task_create", body?: object) =>
    post("/api/v1/" + op, body ?? { key: randomUUID(), goal: "Check" }, {
      authorization: "Bearer " + token,
    });
  async function signIn(who: string, query = "") {
    const start = await send("/studio-api/login" + query);
    const flow = start.headers.getSetCookie()[0].split(";")[0];
    const verifier = flow.slice(flow.indexOf("=") + 1);
    const state = createHash("sha256")
      .update("state:" + verifier)
      .digest("base64url");
    const done = await send(
      "/studio-api/callback?" + new URLSearchParams({ code: who, state }),
      { headers: { cookie: flow } },
    );
    const cookie = done.headers
      .getSetCookie()
      .find((c) => c.includes("-session="))!
      .split(";")[0];
    const workspace = await send("/studio-api/workspace", {
      headers: { cookie },
    });
    const headers = {
      cookie,
      origin: base,
      "x-studio": workspace.body.binding as string,
      "content-type": "application/json",
    };
    const request = (url: string, method = "GET", body?: object) =>
      send("/studio-api/links" + url, {
        method,
        headers,
        body: body && JSON.stringify(body),
      });
    return {
      headers,
      request,
      location: done.headers.get("location")!,
      approve: (code: string) => request("/approve", "POST", { code }),
      deny: (code: string) => request("/deny", "POST", { code }),
      list: async () => (await request("")).body.links,
      remove: (id: string) => request("/" + id, "DELETE"),
    };
  }
  async function linked(who = "alice", scopes?: string[]) {
    const studioUser = await signIn(who);
    const started = (await authorize(scopes)).body;
    assert.equal((await studioUser.approve(started.user_code)).status, 200);
    const tokens = await poll(started.device_code);
    assert.equal(tokens.status, 200);
    return { user: studioUser, ...tokens.body };
  }
  return {
    base,
    dir,
    file,
    clock,
    workos,
    links,
    audit,
    send,
    post,
    authorize,
    poll,
    refresh,
    api,
    signIn,
    linked,
  };
}
const minute = 60_000;

test("link an app: pending, approve, tokens, use", async (t) => {
  const w = await world(t);
  const started = (await w.authorize(["replays", "devices"])).body;
  assert.match(started.user_code, userCode);
  assert.equal(started.expires_in, 600);
  assert.equal(started.interval, 5);
  assert.equal(started.verification_uri, w.base + "/dashboard");
  assert.equal(
    started.verification_uri_complete,
    `${w.base}/dashboard?link=${started.user_code}#connections`,
  );
  assert.equal(
    (await w.poll(started.device_code)).body.error,
    "authorization_pending",
  );
  assert.equal((await w.poll(started.device_code)).body.error, "slow_down");
  // slow_down raised the interval to 10 seconds.
  w.clock.at += 6000;
  assert.equal((await w.poll(started.device_code)).body.error, "slow_down");
  w.clock.at += 16000;
  assert.equal(
    (await w.poll(started.device_code)).body.error,
    "authorization_pending",
  );

  const alice = await w.signIn("alice");
  const shown = await alice.request("/pending/" + started.user_code);
  assert.deepEqual(
    [shown.body.app, shown.body.name, shown.body.scopes],
    ["Pokebots", "Studio Mac", ["devices", "replays"]],
  );
  assert.equal((await alice.approve(started.user_code)).status, 200);
  assert.equal((await alice.list()).length, 1);
  const tokens = (await w.poll(started.device_code)).body;
  assert.match(tokens.access_token, /^shl_/);
  assert.match(tokens.refresh_token, /^shr_/);
  assert.equal(tokens.token_type, "Bearer");
  assert.equal(tokens.expires_in, 3600);
  assert.equal(tokens.scope, "devices replays");
  assert.equal(tokens.link.name, "Studio Mac");
  assert.equal(tokens.link.email, "alice@example.org");
  // The device code works once.
  assert.equal((await w.poll(started.device_code)).body.error, "expired_token");
  const made = await w.api(tokens.access_token);
  assert.equal(made.status, 200);
  assert(made.body.task);
  assert((await alice.list())[0].lastUsedAt);
});

test("denied and expired codes, approve once", async (t) => {
  const w = await world(t);
  const alice = await w.signIn("alice");
  const bob = await w.signIn("bob");
  const denied = (await w.authorize()).body;
  assert.equal((await alice.deny(denied.user_code)).status, 200);
  assert.equal((await w.poll(denied.device_code)).body.error, "access_denied");
  assert.equal((await alice.approve(denied.user_code)).body.error, "CODE_USED");

  const once = (await w.authorize()).body;
  assert.equal((await alice.approve(once.user_code)).status, 200);
  for (const who of [alice, bob])
    assert.equal((await who.approve(once.user_code)).body.error, "CODE_USED");
  assert.deepEqual(await bob.list(), []);

  const late = (await w.authorize()).body;
  const approvedLate = (await w.authorize()).body;
  assert.equal((await alice.approve(approvedLate.user_code)).status, 200);
  w.clock.at += 10 * minute;
  assert.equal((await w.poll(late.device_code)).body.error, "expired_token");
  assert.equal(
    (await w.poll(approvedLate.device_code)).body.error,
    "expired_token",
  );
  const expired = await alice.approve(late.user_code);
  assert.deepEqual([expired.status, expired.body.error], [410, "CODE_EXPIRED"]);
  assert.equal((await w.poll("shd_unknown")).body.error, "expired_token");
});

test("guessing codes and opening codes are limited", async (t) => {
  const w = await world(t);
  const alice = await w.signIn("alice");
  const real = (await w.authorize()).body;
  for (let i = 0; i < 10; i++)
    assert.equal((await alice.approve("AAAA-AAAA")).status, 404);
  // Even the right code, and from a new session of the same person.
  const again = await w.signIn("alice");
  const blocked = await again.approve(real.user_code);
  assert.deepEqual(
    [blocked.status, blocked.body.error],
    [429, "TOO_MANY_ATTEMPTS"],
  );
  assert.equal((await again.request("/pending/" + real.user_code)).status, 429);
  w.clock.at += 10 * minute;
  assert.equal((await again.approve("AAAA-AAAA")).status, 404);

  const from = (ip: string) =>
    w.post(
      "/link/device_authorization",
      {
        client: { app: "Pokebots", name: "Mac", instance: "i" },
        scopes: ["devices"],
      },
      { "x-forwarded-for": "6.6.6.6, " + ip },
    );
  for (let i = 0; i < 10; i++)
    assert.equal((await from("1.1.1.1")).status, 200);
  assert.equal((await from("1.1.1.1")).status, 429);
  const client = { app: "Pokebots", name: "Mac", instance: "i" };
  // One transaction. A disk sync per code blocks the loop past the server's
  // keep-alive, and the next request then meets a closed socket.
  const db = (w.links as unknown as { db: DatabaseSync }).db;
  db.exec("BEGIN");
  for (let i = 0; i < 489; i++)
    w.links.authorize(client, ["devices"], "2.2." + i);
  db.exec("COMMIT");
  // 499 are open: Alice's own code above has expired. One more fits.
  assert.equal((await from("3.3.3.3")).status, 200);
  assert.equal((await from("4.4.4.4")).status, 429);
  w.clock.at += 10 * minute;
  assert.equal((await from("3.3.3.3")).status, 200);
});

test("strict bodies, and the origin and host checks come first", async (t) => {
  const w = await world(t);
  const client = { app: "Pokebots", name: "Mac", instance: "i" };
  for (const body of [
    { client, scopes: [] },
    { client, scopes: ["admin"] },
    { client, scopes: ["devices"], extra: 1 },
    { client: { ...client, name: "Mac\u202Eevil" }, scopes: ["devices"] },
    { client: { ...client, name: "x".repeat(81) }, scopes: ["devices"] },
    "{broken",
    JSON.stringify({ client, scopes: ["devices"], pad: "x".repeat(5000) }),
  ])
    assert.equal(
      (await w.post("/link/device_authorization", body)).body.error,
      "invalid_request",
    );
  assert.equal(
    (await w.post("/link/token", { grant_type: "password" })).status,
    400,
  );
  assert.equal((await w.post("/link/revoke", "{broken")).status, 200);
  assert.equal((await w.post("/link/revoke", { token: "x" })).status, 200);
  assert.equal(
    (
      await w.post(
        "/link/revoke",
        { token: "x" },
        { origin: "https://evil.example" },
      )
    ).status,
    403,
  );
});

test("refresh rotates, survives a lost answer and reuse revokes", async (t) => {
  const w = await world(t);
  const first = await w.linked();
  w.clock.at += 60 * minute;
  const expired = await w.api(first.access_token);
  assert.deepEqual(
    [expired.status, expired.body.error],
    [401, "TOKEN_EXPIRED"],
  );
  const second = (await w.refresh(first.refresh_token)).body;
  assert.notEqual(second.refresh_token, first.refresh_token);
  assert.equal((await w.api(second.access_token)).status, 200);
  // The answer was lost: the previous token works once more, for a minute.
  w.clock.at += 59_000;
  const retried = await w.refresh(first.refresh_token);
  assert.equal(retried.status, 200);
  assert.equal((await w.api(retried.body.access_token)).status, 200);
  // The grace is not extended by using it.
  w.clock.at += 2000;
  assert.equal(
    (await w.refresh(first.refresh_token)).body.error,
    "invalid_grant",
  );
  const after = await w.api(retried.body.access_token);
  assert.deepEqual([after.status, after.body.error], [401, "LINK_REVOKED"]);
  assert.equal(
    (await w.refresh(retried.body.refresh_token)).body.error,
    "invalid_grant",
  );
  assert.deepEqual(await (await w.signIn("alice")).list(), []);
});

test("the token a lost answer replaced is reuse later", async (t) => {
  const w = await world(t);
  const first = await w.linked();
  const lost = (await w.refresh(first.refresh_token)).body;
  const kept = (await w.refresh(first.refresh_token)).body;
  assert.equal(
    (await w.refresh(lost.refresh_token)).body.error,
    "invalid_grant",
  );
  assert.equal(
    (await w.refresh(kept.refresh_token)).body.error,
    "invalid_grant",
  );
  assert.equal((await w.api(kept.access_token)).body.error, "LINK_REVOKED");
});

test("a refresh token lives 90 days from its last use", async (t) => {
  const w = await world(t);
  const day = 24 * 60 * minute;
  const { link, refresh_token: token } = await w.linked();
  let refresh_token = token;
  for (let i = 0; i < 3; i++) {
    w.clock.at += 89 * day;
    assert.equal(w.links.active(link.id), true);
    const next = await w.refresh(refresh_token);
    assert.equal(next.status, 200);
    refresh_token = next.body.refresh_token;
  }
  w.clock.at += 90 * day;
  assert.equal(w.links.active(link.id), false);
  assert.equal((await w.refresh(refresh_token)).body.error, "invalid_grant");
});

test("revoking from the app or from Studio works on the next call", async (t) => {
  const w = await world(t);
  for (const which of ["access_token", "refresh_token"] as const) {
    const app = await w.linked();
    assert.equal((await w.api(app.access_token)).status, 200);
    assert.equal(w.links.active(app.link.id), true);
    assert.equal(
      (await w.post("/link/revoke", { token: app[which] })).status,
      200,
    );
    assert.equal((await w.api(app.access_token)).body.error, "LINK_REVOKED");
    assert.equal(w.links.active(app.link.id), false);
  }
  const app = await w.linked();
  assert.equal((await w.api(app.access_token)).status, 200);
  assert.equal((await app.user.remove(app.link.id)).status, 200);
  assert.equal((await w.api(app.access_token)).body.error, "LINK_REVOKED");
  assert.equal(
    (await w.refresh(app.refresh_token)).body.error,
    "invalid_grant",
  );
  assert.equal((await app.user.remove(app.link.id)).status, 404);
  // Removed before the app collected its tokens.
  const started = (await w.authorize()).body;
  await app.user.approve(started.user_code);
  await app.user.remove((await app.user.list())[0].id);
  assert.equal((await w.poll(started.device_code)).body.error, "access_denied");
});

test("another person and another organization see nothing", async (t) => {
  const w = await world(t);
  const app = await w.linked("alice.org_A");
  const task = (await w.api(app.access_token)).body.task;
  for (const who of ["bob.org_A", "alice.org_B", "alice"]) {
    const other = await w.signIn(who);
    assert.deepEqual(await other.list(), []);
    assert.equal((await other.remove(app.link.id)).status, 404);
  }
  assert.equal((await app.user.list()).length, 1);
  const b = await w.linked("alice.org_B");
  const read = await w.api(b.access_token, "task_status", { task });
  assert.equal(read.body.error, "NOT_FOUND");
  assert.equal(
    (await w.api(app.access_token, "task_status", { task })).status,
    200,
  );
  // Losing one membership leaves the other link alone.
  w.workos.removed.add("alice.org_A");
  w.clock.at += minute;
  assert.equal((await w.api(app.access_token)).body.error, "LINK_REVOKED");
  assert.equal((await w.api(b.access_token)).status, 200);
});

test("Studio link calls need the session, its binding and origin", async (t) => {
  const w = await world(t);
  const alice = await w.signIn("alice");
  const { user_code } = (await w.authorize()).body;
  const call = (headers: Record<string, string>, method = "GET") =>
    w.send("/studio-api/links" + (method === "GET" ? "" : "/approve"), {
      method,
      headers,
      body: method === "GET" ? undefined : JSON.stringify({ code: user_code }),
    });
  assert.equal((await call({})).status, 401);
  assert.equal((await call({ cookie: alice.headers.cookie })).status, 403);
  assert.equal(
    (await call({ ...alice.headers, "x-studio": "no" }, "POST")).status,
    403,
  );
  assert.equal(
    (await call({ ...alice.headers, origin: "https://evil.example" }, "POST"))
      .status,
    403,
  );
  assert.deepEqual(await alice.list(), []);
});

test("sign-in keeps the code, and only a well formed one", async (t) => {
  const w = await world(t);
  const kept = await w.signIn("alice", "?link=ABCD-2345");
  assert.equal(kept.location, w.base + "/dashboard?link=ABCD-2345#connections");
  for (const bad of ["abcd-2345", "ABCD-2345.x", "https://evil.example"]) {
    const other = await w.signIn("alice", "?link=" + encodeURIComponent(bad));
    assert.equal(other.location, w.base + "/dashboard");
  }
});

test("every call checks the person, at most a minute late", async (t) => {
  const w = await world(t);
  const app = await w.linked();
  w.workos.calls = 0;
  w.clock.at += 2 * minute;
  await w.api(app.access_token);
  await w.api(app.access_token);
  assert.equal(w.workos.calls, 1);
  w.workos.removed.add("alice");
  assert.equal((await w.api(app.access_token)).status, 200);
  w.clock.at += minute;
  const gone = await w.api(app.access_token);
  assert.deepEqual([gone.status, gone.body.error], [401, "LINK_REVOKED"]);
  // The removal stays, even if the person comes back.
  w.workos.removed.clear();
  w.clock.at += minute;
  assert.equal((await w.api(app.access_token)).body.error, "LINK_REVOKED");

  const next = await w.linked();
  w.workos.removed.add("alice");
  w.clock.at += minute;
  assert.equal(
    (await w.refresh(next.refresh_token)).body.error,
    "invalid_grant",
  );
});

test("a WorkOS outage refuses calls and revokes nothing", async (t) => {
  const w = await world(t);
  const app = await w.linked();
  const started = (await w.authorize()).body;
  await app.user.approve(started.user_code);
  w.workos.down = true;
  w.clock.at += 2 * minute;
  const call = await w.api(app.access_token);
  assert.deepEqual(
    [call.status, call.body.error],
    [503, "IDENTITY_UNAVAILABLE"],
  );
  assert.equal((await w.refresh(app.refresh_token)).status, 503);
  assert.equal((await w.poll(started.device_code)).status, 503);
  w.workos.down = false;
  assert.equal((await w.api(app.access_token)).status, 200);
  assert.equal((await w.refresh(app.refresh_token)).status, 200);
  assert.equal((await w.poll(started.device_code)).status, 200);
});

test("scopes are enforced", async (t) => {
  const w = await world(t);
  const app = await w.linked("alice", ["replays", "host"]);
  for (const op of ["task_create", "device_plan"]) {
    const refused = await w.api(app.access_token, op, {});
    assert.deepEqual(
      [refused.status, refused.body.error],
      [403, "SCOPE_REQUIRED"],
    );
  }
  const bearer = { authorization: "Bearer " + app.access_token };
  assert.equal((await w.post("/mcp", {}, bearer)).status, 403);
  const all = await w.linked("alice", ["devices"]);
  assert.equal(
    (
      await w.post(
        "/viewer",
        {},
        { authorization: "Bearer " + all.access_token },
      )
    ).status,
    403,
  );
  const caller = (scopes?: string[]) =>
    ({
      link: scopes && { id: "1", scopes: new Set(scopes) },
    }) as unknown as Caller;
  for (const scope of ["devices", "replays"] as const)
    requireScope(caller(), scope);
  for (const scope of ["control", "spend", "host"] as const) {
    assert.throws(() => requireScope(caller(), scope), /SCOPE_REQUIRED/);
    requireScope(caller([scope]), scope);
    assert.throws(
      () => requireScope(caller(["devices"]), scope),
      /SCOPE_REQUIRED/,
    );
  }
});

test("a Studio viewer's app gets no more than the viewer", async (t) => {
  const w = await world(t);
  w.workos.viewers.add("carol");
  const app = await w.linked("carol");
  const booked = await w.api(app.access_token, "device_release", {
    task: randomUUID(),
    lease: randomUUID(),
  });
  assert.equal(booked.body.error, "TEAM_ACCESS_RESTRICTED");
});

test("no secret is stored in clear", async (t) => {
  const w = await world(t);
  const first = await w.linked();
  const second = (await w.refresh(first.refresh_token)).body;
  const open = (await w.authorize()).body;
  assert.equal(statSync(w.file).mode & 0o777, 0o600);
  const bytes = readFileSync(w.file).toString("latin1");
  for (const value of [
    first.access_token,
    first.refresh_token,
    second.access_token,
    second.refresh_token,
    open.device_code,
    open.user_code,
    open.user_code.replace("-", ""),
  ])
    assert(!bytes.includes(value));
  assert(!JSON.stringify(w.audit).includes(open.user_code));
});

test('"pokebots:" and "org-scope:" subjects stay refused', async (t) => {
  const w = await world(t);
  for (const subject of ["pokebots:x", "org-scope:x"]) {
    const { user_code } = (await w.authorize()).body;
    assert.throws(
      () => w.links.approve(subject, "", "a@example.org", user_code),
      /INVALID_SUBJECT/,
    );
    const { generateKeyPair, SignJWT } = await import("jose");
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer("i")
      .setAudience("a")
      .setSubject(subject)
      .setExpirationTime("1h")
      .sign(privateKey);
    await assert.rejects(
      verifyWith("i", "a", async () => publicKey)(token),
      /INVALID_SUBJECT/,
    );
  }
});

test("WorkOS person check for a linked app", async (t) => {
  const state = {
    status: 200,
    verified: true,
    memberships: [] as object[],
    memberStatus: 200,
  };
  t.mock.method(globalThis, "fetch", async (url: unknown) => {
    const path = String(url);
    if (path.includes("organization_memberships"))
      return Response.json(
        { data: state.memberships },
        { status: state.memberStatus },
      );
    assert(path.endsWith("/users/user_1"));
    return Response.json(
      {
        id: "user_1",
        email: "A@example.org",
        email_verified: state.verified,
      },
      { status: state.status },
    );
  });
  const kit = authKit("client_1", "key", {
    owner: "user_0",
    publicAccess: true,
    adminEmails: new Set(),
    teamEmails: new Set(),
  });
  assert.deepEqual(await kit.person!("user_1", ""), {
    email: "a@example.org",
    role: "member",
  });
  assert.equal(await kit.person!("user_1", "org_A"), null);
  state.memberships = [
    {
      user_id: "user_1",
      organization_id: "org_A",
      status: "active",
      role: { slug: "viewer" },
    },
  ];
  assert.equal((await kit.person!("user_1", "org_A"))?.role, "viewer");
  state.memberships = [{ ...state.memberships[0], status: "inactive" }];
  assert.equal(await kit.person!("user_1", "org_A"), null);
  state.memberStatus = 500;
  await assert.rejects(kit.person!("user_1", "org_A"));
  state.verified = false;
  assert.equal(await kit.person!("user_1", ""), null);
  state.status = 404;
  assert.equal(await kit.person!("user_1", ""), null);
  state.status = 500;
  await assert.rejects(kit.person!("user_1", ""));
});
