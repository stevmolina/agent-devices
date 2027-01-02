// The phone plan: US$20 a month, 500 minutes, Run Cloud only. Polar is a fake
// that answers like its 2026-10 API. Shiply's HTTP and booking code is real.
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Budget } from "../src/budget.js";
import { catalogs } from "../src/catalog.js";
import { http } from "../src/http.js";
import { Operations } from "../src/operations.js";
import { planConfig, Plans, signed } from "../src/plan.js";
import { Policy } from "../src/policy.js";
import { NotCreated, type Provider, type Target } from "../src/provider.js";
import { digest, scopedSubject, Store } from "../src/store.js";
import { studioApi } from "../src/studio-api.js";

const secret = "whsec_" + randomBytes(24).toString("base64");
const day = 86_400_000;
const idOf = (who: string) => digest(scopedSubject(who, "org_A"));

function sign(body: string, key = secret, at = Math.floor(Date.now() / 1000)) {
  const id = randomUUID();
  const mac = createHmac("sha256", Buffer.from(key.slice(6), "base64"))
    .update(`${id}.${at}.${body}`)
    .digest("base64");
  return {
    "content-type": "application/json",
    "webhook-id": id,
    "webhook-timestamp": String(at),
    "webhook-signature": "v1," + mac,
  };
}

async function world(t: TestContext, billing = true) {
  const dir = mkdtempSync(join(tmpdir(), "plan-"));
  const store = new Store(dir);
  const policy = new Policy(join(dir, "policy.sqlite"));
  const budget = new Budget(join(dir, "budget.sqlite"), Date.now, null);
  const subs = new Map<string, object[]>();
  const polar = { down: false, calls: [] as { path: string; body: any }[] };
  const subscribe = (who: string, change: object = {}) =>
    subs.set(idOf(who), [
      {
        product_id: "phones",
        status: "active",
        current_period_start: new Date(Date.now() - day).toISOString(),
        current_period_end: new Date(Date.now() + 29 * day).toISOString(),
        cancel_at_period_end: false,
        metadata: { shiply_account: idOf(who) },
        ...change,
      },
    ]);
  const transport = (async (url: string, init: RequestInit) => {
    const { origin, pathname } = new URL(url);
    assert.equal(origin, "https://sandbox-api.polar.sh");
    const headers = new Headers(init.headers);
    assert.equal(headers.get("authorization"), "Bearer polar-token");
    assert.equal(headers.get("polar-version"), "2026-10");
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    polar.calls.push({ path: pathname, body });
    if (polar.down) return new Response("{}", { status: 500 });
    const who = /^\/v1\/customers\/(external\/|buyer-)(\w+)\/state$/.exec(
      pathname,
    );
    if (who) {
      const active = subs.get(who[2]);
      return active
        ? Response.json({ active_subscriptions: active })
        : new Response("{}", { status: 404 });
    }
    if (pathname === "/v1/checkouts/")
      return Response.json(
        { url: "https://sandbox.polar.sh/checkout/one" },
        { status: 201 },
      );
    throw new Error("Unexpected " + pathname);
  }) as unknown as typeof fetch;
  const plans = billing
    ? new Plans(join(dir, "plan.sqlite"), {
        token: "polar-token",
        secret,
        product: "phones",
        organization: "shiply",
        sandbox: true,
        transport,
      })
    : undefined;

  const booked: string[] = [];
  const state = { refuse: false };
  const provider = (id: string, targets: Target[]): Provider => ({
    id,
    accountTag: "fixture",
    targets,
    async acquire({ target, dispatch }) {
      dispatch?.();
      if (state.refuse) throw new NotCreated("RUN_CLOUD_NO_CAPACITY");
      booked.push(id + " " + target.model);
      return "remote-" + booked.length;
    },
    act: async () => ({}),
    release: async () => true,
  });
  const phone = (model: "phone" | "iphone" | "ipad"): Target => ({
    os: model === "phone" ? "android" : "ios",
    kind: model === "phone" ? "emulator" : "simulator",
    model,
    capabilities: ["install", "screen", "tap", "input"],
  });
  const { registry } = catalogs(
    [
      provider("run-cloud", [phone("phone"), phone("iphone")]),
      provider("limrun", [phone("phone"), phone("iphone"), phone("ipad")]),
    ],
    {},
    budget,
  );
  const ops = new Operations(store, () => registry);
  ops.policy = policy;
  ops.subscriptions = plans;

  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port;
  const studio = studioApi(
    base,
    ":memory:",
    {
      client: "fixture",
      exchange: async (subject) => ({
        subject,
        org: "org_A",
        sid: randomUUID(),
        expires: Date.now() + 3600000,
      }),
      member: async ({ subject }) => ({
        email: subject + "@example.org",
        role: "member",
      }),
      async revoke() {},
    },
    store,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    policy,
    plans,
  );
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
  server.on(
    "request",
    http(ops, {
      issuer,
      resource: base + "/mcp",
      verify: async (token) => ({ subject: token, org: "org_A" }),
      allowedOwner: "owner",
      adminEmails: new Set(["owner@example.org"]),
      publicAccess: true,
      allowBookings: true,
      ownerPaid: true,
      budget,
      studio,
    }),
  );
  t.after(() => {
    server.closeAllConnections();
    server.close();
    store.close();
    policy.close();
    budget.close();
    plans?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const call = async (who: string, name: string, args: object) =>
    (
      await realFetch(base + "/api/v1/" + name, {
        method: "POST",
        headers: {
          authorization: "Bearer " + who,
          "content-type": "application/json",
        },
        body: JSON.stringify(args),
      })
    ).json() as Promise<any>;
  const hook = (body: string, headers: Record<string, string> = sign(body)) =>
    realFetch(base + "/billing/webhook", { method: "POST", headers, body });
  const message = (who: string, type: string) =>
    JSON.stringify({
      type,
      data: {
        id: "sub",
        customer_id: "buyer-" + idOf(who),
        metadata: { shiply_account: idOf(who) },
      },
    });
  const tell = (who: string, type = "subscription.updated") =>
    hook(message(who, type));
  async function signIn(who: string) {
    const login = await realFetch(base + "/studio-api/login", {
      redirect: "manual",
    });
    const flow = login.headers.get("set-cookie")!.split(";")[0];
    const at = new URL(login.headers.get("location")!);
    const back = await realFetch(
      `${base}/studio-api/callback?code=${who}&state=${at.searchParams.get("state")}`,
      { redirect: "manual", headers: { cookie: flow } },
    );
    const cookie = back.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .find((c) => c.includes("session="))!;
    const { binding } = (await (
      await realFetch(base + "/studio-api/workspace", { headers: { cookie } })
    ).json()) as any;
    return async (path: string, method = "GET", tab = binding) => {
      const res = await realFetch(base + "/studio-api/" + path, {
        method,
        headers: { cookie, "x-studio": tab, origin: base },
      });
      return {
        status: res.status,
        body: (await res.json().catch(() => null)) as any,
      };
    };
  }
  return {
    call,
    hook,
    message,
    tell,
    subs,
    subscribe,
    polar,
    plans: plans!,
    booked,
    state,
    signIn,
    store,
    policy,
  };
}
const android = (key: string, more: object = {}) => ({
  goal: "test the app",
  platform: "android",
  key,
  ...more,
});

test("a plan opens Run Cloud phones with no approval, and nothing else", async (t) => {
  const w = await world(t);
  assert.equal(
    (await w.call("alice", "device_start", android("a"))).state,
    "unavailable",
  );

  w.subscribe("alice");
  assert.equal((await w.tell("alice")).status, 202);
  const { plan } = await w.call("alice", "device_list", {});
  assert.equal(plan.minutesLeft, 500);

  const mine = await w.call("alice", "device_start", android("b"));
  assert.equal(mine.state, "ready", JSON.stringify(mine));
  assert.match(mine.reason, /on your plan/);
  assert.deepEqual(w.booked, ["run-cloud phone"]);
  // Held while it runs, and no personal spending limit is used.
  assert.equal(w.plans.minutesLeft(idOf("alice")), 495);
  assert.equal(w.policy.spent(idOf("alice")).spentMonthCents, 0);

  // Their own app, by link. Never a shell.
  const { task, lease } = mine.session;
  const act = (action: object) =>
    w.call("alice", "device_act", { task, lease, action });
  const app = { type: "install-url", url: "https://a.example/a.apk" };
  assert.equal((await act({ ...app, appId: "a.b" })).error, undefined);
  assert.equal(
    (await act({ type: "exec", cmd: "id" })).error,
    "MEMBER_ACTION_RESTRICTED",
  );
  // Only the time used is charged, and a second release changes nothing.
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await w.call("alice", "device_release", { task, lease })).state,
      "released",
    );
  assert.equal(w.plans.minutesLeft(idOf("alice")) >= 499, true);

  // A dearer provider stays closed, also when it is named.
  const other = await w.call("alice", "task_create", { goal: "x", key: "t" });
  for (const extra of [
    { model: "ipad" },
    { model: "iphone", expectedProvider: "limrun" },
  ]) {
    const refused = await w.call("alice", "device_acquire", {
      task: other.task,
      key: "k",
      os: "ios",
      kind: "simulator",
      capabilities: ["screen"],
      minutes: 1,
      maxCents: 900,
      ...extra,
    });
    assert.equal(refused.error, "PLAN_COVERS_PHONES");
  }
  // Nobody else got anything.
  assert.equal(
    (await w.call("bob", "device_start", android("a"))).state,
    "unavailable",
  );
  assert.deepEqual(w.booked, ["run-cloud phone"]);
});

test("the minutes run out, a refused start is free, and a renewal refills", async (t) => {
  const w = await world(t);
  const account = idOf("alice");
  w.subscribe("alice");
  await w.tell("alice");
  w.state.refuse = true;
  assert.notEqual(
    (await w.call("alice", "device_start", android("r"))).state,
    "ready",
  );
  assert.equal(w.plans.minutesLeft(account), 500);
  w.state.refuse = false;

  w.plans.reserve(account, "earlier", 496);
  assert.throws(
    () => w.plans.reserve(account, "more", 5),
    /PLAN_MINUTES_EXHAUSTED/,
  );
  const none = await w.call("alice", "device_start", android("m"));
  assert.equal(none.state, "unavailable");
  assert.match(none.reason, /4 phone minutes left/);
  assert.equal(
    (await w.call("alice", "device_start", android("n", { minutes: 4 }))).state,
    "ready",
  );
  assert.equal(w.plans.minutesLeft(account), 0);

  w.subscribe("alice", {
    current_period_start: new Date(Date.now() + 1).toISOString(),
  });
  await new Promise((r) => setTimeout(r, 5));
  await w.tell("alice", "subscription.cycled");
  assert.equal(w.plans.minutesLeft(account), 500);
});

test("only Polar can change a plan, and Polar's answer is what counts", async (t) => {
  const w = await world(t);
  w.subscribe("alice");
  const body = w.message("alice", "subscription.active");
  const wrong = "whsec_" + randomBytes(24).toString("base64");
  const old = Math.floor(Date.now() / 1000) - 900;
  assert.equal((await w.hook(body, sign(body, wrong))).status, 403);
  assert.equal((await w.hook(body, sign(body, secret, old))).status, 403);
  assert.equal((await w.hook(body + " ", sign(body))).status, 403);
  assert.equal((await w.hook(body, {})).status, 403);
  assert.equal(w.polar.calls.length, 0);
  assert.equal(w.plans.active(idOf("alice")), false);

  // Polar retries while its own API fails.
  w.polar.down = true;
  assert.equal((await w.tell("alice")).status, 503);
  w.polar.down = false;
  // An event that claims a plan Polar does not confirm gives nothing.
  await w.tell("bob", "subscription.active");
  assert.equal(w.plans.active(idOf("bob")), false);
  // Another product of the same Polar account gives nothing.
  w.subscribe("bob", { product_id: "other" });
  await w.tell("bob");
  assert.equal(w.plans.active(idOf("bob")), false);

  await w.tell("alice");
  assert.equal(w.plans.active(idOf("alice")), true);
  // Cancelled at the end of the period: still works, and says when it ends.
  w.subscribe("alice", { cancel_at_period_end: true });
  await w.tell("alice", "subscription.canceled");
  assert.ok(w.plans.status(idOf("alice")).endsAt);
  // A customer message names no account. Shiply knows who that customer is.
  w.subs.set(idOf("alice"), []);
  const buyer = "buyer-" + idOf("alice");
  await w.hook(
    JSON.stringify({ type: "customer.state_changed", data: { id: buyer } }),
  );
  assert.equal(w.plans.active(idOf("alice")), false);
  assert.equal(
    (await w.call("alice", "device_start", android("z"))).state,
    "unavailable",
  );
});

test("Studio opens the payment page for the signed-in person only", async (t) => {
  const w = await world(t);
  const alice = await w.signIn("alice");
  assert.equal((await alice("plan")).body.active, false);
  assert.equal((await alice("plan", "GET", "other-tab")).status, 403);
  assert.equal((await alice("plan/checkout", "POST", "other-tab")).status, 403);
  const { body } = await alice("plan/checkout", "POST");
  assert.equal(body.url, "https://sandbox.polar.sh/checkout/one");
  const sent = w.polar.calls.find((c) => c.path === "/v1/checkouts/")!.body;
  assert.equal(sent.external_customer_id, idOf("alice"));
  assert.deepEqual(sent.products, ["phones"]);
  // No name or address leaves Shiply.
  assert.doesNotMatch(JSON.stringify(w.polar.calls), /alice|example\.org/);

  w.subscribe("alice");
  const twice = await alice("plan/checkout", "POST");
  assert.deepEqual(
    [twice.status, twice.body.error],
    [409, "PLAN_ACTIVE"],
    "never two subscriptions",
  );
  assert.equal(
    (await alice("plan/portal", "POST")).body.url,
    "https://sandbox.polar.sh/shiply/portal",
  );
});

test("switched off, no page, no webhook and no plan exist", async (t) => {
  const w = await world(t, false);
  const alice = await w.signIn("alice");
  assert.equal((await alice("plan")).status, 404);
  assert.equal((await alice("plan/checkout", "POST")).status, 404);
  assert.notEqual((await w.tell("alice")).status, 202);
  assert.equal(
    (await w.call("alice", "device_start", android("a"))).state,
    "unavailable",
  );
  assert.deepEqual(w.booked, []);

  assert.equal(planConfig({}), undefined);
  assert.equal(planConfig({ POLAR_ACCESS_TOKEN: "x" }), undefined);
  assert.throws(() => planConfig({ SHIPLY_BILLING: "yes" }));
  const env = {
    SHIPLY_BILLING: "1",
    RUN_CLOUD_API_KEY: "a",
    STUDIO_ORIGIN: "b",
    POLAR_ACCESS_TOKEN: "c",
    POLAR_WEBHOOK_SECRET: "d",
    POLAR_PRODUCT_ID: "e",
    POLAR_ORGANIZATION: "shiply",
    POLAR_SERVER: "sandbox",
  };
  assert.equal(planConfig(env)?.sandbox, true);
  for (const key of Object.keys(env).slice(1))
    assert.throws(() => planConfig({ ...env, [key]: "" }), new RegExp(key));
});

test("a buyer whom Polar already knows from another product gets the plan", async (t) => {
  const w = await world(t);
  // Same email, so Polar keeps the old customer and its old external id.
  const old = digest("computer-mcp");
  w.subscribe("alice");
  w.subs.set(old, w.subs.get(idOf("alice"))!);
  w.subs.delete(idOf("alice"));
  const event = {
    type: "subscription.active",
    data: {
      id: "sub",
      customer_id: "buyer-" + old,
      metadata: { shiply_account: idOf("alice") },
    },
  };
  await w.hook(JSON.stringify(event));
  assert.equal(w.plans.active(idOf("alice")), true);
  // The same customer cannot bring the plan to a second Shiply account.
  event.data.metadata.shiply_account = idOf("bob");
  await w.hook(JSON.stringify(event));
  assert.equal(w.plans.active(idOf("bob")), false);
  assert.equal(w.plans.active(idOf("alice")), true);
});

test("secrets made before September 2026 are still accepted", () => {
  const body = Buffer.from("{}");
  const at = String(Math.floor(Date.now() / 1000));
  const mac = createHmac("sha256", secret).update(`i.${at}.{}`).digest();
  const headers = { id: "i", at, signature: "v1," + mac.toString("base64") };
  assert.equal(signed(secret, headers, body), true);
  assert.equal(signed("whsec_", headers, body), false);
});
