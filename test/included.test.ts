import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { Duplex } from "node:stream";
import { connect } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { SignJWT } from "jose";
import { Store } from "../src/store.js";
import { http } from "../src/http.js";
import { Operations } from "../src/operations.js";
import { catalogs } from "../src/catalog.js";
import { Budget } from "../src/budget.js";
import { NotCreated, type Provider } from "../src/provider.js";
import { linuxBrowser } from "../src/linux-browser.js";
import { png, mp4 } from "./hosts-fixture.js";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const pem = publicKey.export({ format: "pem", type: "spki" }).toString();
async function sign(changes: Record<string, unknown> = {}, key = privateKey) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: "https://api.pokebots.xyz",
    aud: "shiply:included",
    scope: "devices control replays",
    verified: true,
    tier: "free",
    sub: "user",
    workspace: "A",
    iat: now,
    exp: now + 60,
    jti: randomUUID(),
    ...changes,
  })
    .setProtectedHeader({ alg: "EdDSA" })
    .sign(key);
}
const web: Provider = {
  id: "shiply-linux",
  free: true,
  targets: [
    {
      os: "linux",
      kind: "container",
      browser: "chromium",
      capabilities: ["tap", "screen", "input"],
    },
  ],
  async acquire(r) {
    r.dispatch!();
    await sleep(30);
    return r.key;
  },
  async act() {
    return { data: png };
  },
  async release() {
    return true;
  },
  async replay() {
    return { data: mp4, mime: "video/mp4" };
  },
};
const android: Provider = {
  ...web,
  id: "limrun",
  free: false,
  accountTag: "test",
  targets: [
    {
      os: "android",
      kind: "emulator",
      model: "phone",
      capabilities: ["screen", "tap"],
    },
  ],
  async actualCents() {
    return 7;
  },
};
const terms = {
  contracts: {
    "limrun/android/emulator": {
      maxCents: 72,
      validUntil: Date.now() + 86400000,
      customerUse: true,
      finalUsage: true,
    },
  },
  monthlyCents: 72,
  globalDailyCents: 150,
  globalMonthlyCents: 250,
};
async function setup(
  t: TestContext,
  providers = [web],
  limits: object = {},
  zero = false,
) {
  const dir = mkdtempSync(join(tmpdir(), "pb-tier-"));
  const store = new Store(dir);
  const clock = { offset: 0 };
  const tier = store.enableIncluded(
    pem,
    limits,
    () => Date.now() + clock.offset,
  );
  const budget = new Budget(join(dir, "budget.sqlite"));
  const base = catalogs(
    providers,
    { DEVICES_ZERO_COST: zero ? "1" : "0" },
    budget,
  );
  const registry = tier.registry(base.registry, !zero);
  const ops = new Operations(store, () => registry);
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error();
  const url = "http://127.0.0.1:" + address.port;
  server.on(
    "request",
    http(ops, {
      issuer: "https://example.test",
      resource: url + "/mcp",
      verify: async (token) => token,
      budget,
      allowBookings: !zero,
    }),
  );
  t.after(() => {
    server.closeAllConnections();
    server.close();
    budget.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const send = async (path: string, body: unknown, token = "") => {
    const reply = await fetch(url + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        authorization: "Bearer " + token,
      },
      body: JSON.stringify(body),
    });
    return reply.json() as Promise<any>;
  };
  const exchange = (proof: string) => send("/link/included", { proof });
  const login = async (workspace = "A", sub = "user") => {
    const result = await exchange(await sign({ workspace, sub }));
    assert.equal(result.expires_in, 300);
    return result.access_token as string;
  };
  const call = (token: string, path: string, body: unknown = {}) =>
    send("/api/v1/" + path, body, token);
  return { store, ops, tier, login, call, exchange, url, budget, clock };
}
const start = { key: "one", goal: "Check this web page" };
test("one-use proofs, expiry, user verification, trusted scope, tier and workspace", async (t) => {
  const s = await setup(t);
  for (const claims of [
    { iat: 0 },
    { exp: 1 },
    { tier: "paid" },
    { scope: "spend" },
    { workspace: null },
    { verified: false },
    { aud: "elsewhere" },
    { iss: "self-host" },
  ])
    assert.equal((await s.exchange(await sign(claims))).error, "UNAUTHORIZED");
  assert.equal(
    (
      await s.exchange(
        await sign({}, generateKeyPairSync("ed25519").privateKey),
      )
    ).error,
    "UNAUTHORIZED",
  );
  const proof = await sign();
  const pair = await Promise.all([s.exchange(proof), s.exchange(proof)]);
  assert.equal(pair.filter((x) => x.access_token).length, 1);
  const token = await s.login();
  assert.equal(
    (await s.call(s.tier.authenticate(token).subject, "device_list")).error,
    "UNAUTHORIZED",
  );
  s.clock.offset = 301000;
  assert.equal((await s.call(token, "device_list")).error, "TOKEN_EXPIRED");
});
test("concurrent retry, cross-server quota, workspace isolation, control, release and replay", async (t) => {
  const s = await setup(t, [web], { active: 2 }, true);
  const a = await s.login(),
    b = await s.login("B"),
    other = await s.login("A", "other");
  const [first, again] = await Promise.all([
    s.call(a, "device_start", start),
    s.call(a, "device_start", start),
  ]);
  assert.equal(first.state, "ready", JSON.stringify(first));
  assert.equal(first.session.lease, again.session.lease);
  assert.equal(first.usage.remainingStarts, 2);
  const pair = { task: first.task, lease: first.session.lease };
  for (const stranger of [b, other])
    assert.equal(
      (await s.call(stranger, "session_get", pair)).error,
      "NOT_FOUND",
    );
  assert.equal((await s.call(b, "device_start", start)).error, "INCLUDED_BUSY");
  assert.equal((await s.call(b, "device_list")).usage.remainingStarts, 2);
  const holder = randomUUID();
  for (const op of ["take", "input", "resume"]) {
    const answer = await s.call(a, "session/control", {
      ...pair,
      op,
      holder,
      ...(op === "input" ? { action: { type: "tap", x: 1, y: 1 } } : {}),
    });
    assert(!answer.error, JSON.stringify(answer));
  }
  assert.equal((await s.call(a, "device_release", pair)).state, "released");
  const { replay } = await s.call(a, "session_get", pair);
  assert(replay.id);
  for (const token of [a, b])
    assert.equal(
      (
        await fetch(s.url + "/api/v1/replays/" + replay.id, {
          headers: { authorization: "Bearer " + token },
        })
      ).status,
      token === a ? 200 : 404,
    );
  assert.equal((await s.call(b, "device_start", start)).state, "ready");
  assert.equal((await s.call(a, "device_list")).usage.remainingStarts, 1);
  assert.equal(s.budget.status().monthly.reservedCents, 0);
});
test("no paid or web fallback for native, cost switches, duration, emergency stop", async (t) => {
  for (const [limits, zero] of [
    [{}, false],
    [terms, true],
  ] as const) {
    const s = await setup(t, [web, android], limits, zero),
      a = await s.login();
    for (const goal of [
      "Test Android app https://example.test",
      "Use iOS simulator",
      "Open a macOS VM",
    ])
      assert.equal(
        (await s.call(a, "device_start", { key: randomUUID(), goal })).state,
        "unavailable",
        goal,
      );
    assert.equal(
      (await s.call(a, "device_start", { ...start, minutes: 6 })).error,
      "INCLUDED_DURATION",
    );
    assert.equal(s.store.active().length, 0);
  }
  const s = await setup(t, [web], { stopped: true });
  assert.equal(
    (await s.call(await s.login(), "device_start", start)).error,
    "INCLUDED_DISABLED",
  );
});
test("fixture only: 72 cent Android hold, authoritative settlement and monthly ceiling", async (t) => {
  const s = await setup(t, [android], terms);
  const a = await s.login();
  const body = { ...start, platform: "android", minutes: 3 };
  const result = await s.call(a, "device_start", body);
  assert.equal(result.state, "ready", JSON.stringify(result));
  assert.equal(result.usage.remainingCents, 0);
  assert.equal(s.budget.status().monthly.reservedCents, 72);
  const end = await s.call(a, "device_release", {
    task: result.task,
    lease: result.session.lease,
  });
  assert.equal(end.usage.remainingCents, 65);
  assert.equal(
    (await s.call(a, "device_start", { ...body, key: "more" })).error,
    "INCLUDED_QUOTA",
  );
  const owner = s.tier.authenticate(a).subject;
  s.clock.offset = result.usage.resetAt - Date.now() + 1;
  assert.equal(s.tier.usage(owner).remainingCents, 72);
});
test("failed starts consume rate slots. Direct bookings cannot bypass quota. Sweep ends abandoned leases", async (t) => {
  const s = await setup(t, [
    {
      ...web,
      async acquire() {
        throw new NotCreated("PROVIDER_FAILED");
      },
    },
  ]);
  const a = await s.login();
  for (const key of ["a", "b"])
    assert.equal(
      (await s.call(a, "device_start", { ...start, key })).state,
      "unavailable",
    );
  assert.equal((await s.call(a, "device_start", start)).error, "INCLUDED_RATE");
  const r = await setup(t, [web], { starts: 1 }, true),
    token = await r.login();
  const result = await r.call(token, "device_start", start);
  const task = r.store.active()[0];
  task.leases[0].lastActivityAt = Date.now() - 190000;
  r.store.save(task);
  await r.ops.sweep();
  assert.equal(r.store.active().length, 0);
  assert.equal(
    (
      await r.call(token, "device_acquire", {
        task: result.task,
        key: "direct",
        minutes: 2,
        os: "linux",
        kind: "container",
        browser: "chromium",
        capabilities: ["screen"],
      })
    ).error,
    "INCLUDED_QUOTA",
  );
});

// An opt-in real Shiply browser and replay, using only the synthetic local page.
test(
  "Auto to control, input and private replay in Chromium",
  { skip: !process.env.PB_SMOKE_DIR },
  async (t) => {
    const site = createServer((_req, res) => {
      res.setHeader("Content-Type", "text/html");
      res.end(`<!doctype html><style>body{background:#e5f1ed;color:#153a34;font:24px system-ui;margin:140px 240px}main{background:white;border-radius:26px;padding:64px}small{color:#226458;letter-spacing:3px}button{background:#18584b;color:white;border:0;border-radius:15px;font:inherit;padding:18px 34px}</style>
 <main><small>TEST STORE / SAMPLE DATA</small><h1>Delivery options</h1><p id="status">Standard shipping</p>
 <button onclick="document.querySelector('#status').textContent='Pickup selected';this.textContent='Saved'">Collect in store</button></main>`);
    });
    site.listen(0, "127.0.0.1");
    await once(site, "listening");
    t.after(() => {
      site.closeAllConnections();
      site.close();
    });
    const address = site.address();
    if (!address || typeof address === "string") throw Error();
    const real = linuxBrowser({
      connect() {
        const proc = spawn(
          process.execPath,
          ["--import", "tsx", "scripts/session-worker.ts"],
          { stdio: ["pipe", "pipe", "inherit"] },
        );
        return Duplex.from({ readable: proc.stdout, writable: proc.stdin });
      },
      tunnel: {
        async resolve(host) {
          assert.equal(host, "shop.test");
          return ["93.184.216.34"];
        },
        connect() {
          return connect(address.port, "127.0.0.1");
        },
      },
    });
    // Inject a local test site in place of the worker's bundled demo.
    // The public API continues to accept only HTTPS domains.
    const demo: Provider = {
      ...real,
      acquire(input) {
        return real.acquire({ ...input, open: { url: "http://shop.test/" } });
      },
    };
    const s = await setup(t, [demo], {}, true),
      a = await s.login();
    const result = await s.call(a, "device_start", {
      ...start,
      open: { app: "huerta" },
    });
    assert.equal(result.state, "ready", JSON.stringify(result));
    assert.equal(result.session.free, true);
    const pair = { task: result.task, lease: result.session.lease };
    const holder = randomUUID();
    const capture = async (label: string) => {
      const response = await fetch(
        s.url + "/api/v1/session/frame?" + new URLSearchParams(pair),
        { headers: { authorization: "Bearer " + a } },
      );
      assert.equal(response.status, 200);
      writeFileSync(
        join(process.env.PB_SMOKE_DIR!, label + ".jpg"),
        Buffer.from(await response.arrayBuffer()),
      );
    };
    try {
      const elements = await s.call(a, "device_act", {
        ...pair,
        action: { type: "elements" },
      });
      const button = JSON.parse(
        elements.text ?? Buffer.from(elements.base64, "base64").toString(),
      ).find((e: any) => e.name === "Collect in store");
      assert(button);
      await sleep(1600);
      await capture("before");
      for (const op of ["take", "input", "resume"]) {
        const answer = await s.call(a, "session/control", {
          ...pair,
          op,
          holder,
          ...(op === "input"
            ? {
                action: {
                  type: "tap",
                  x: Math.round(button.x + button.width / 2),
                  y: Math.round(button.y + button.height / 2),
                },
              }
            : {}),
        });
        assert(!answer.error, JSON.stringify(answer));
      }
      await sleep(1800);
      await capture("after");
      const checked = await s.call(a, "device_act", {
        ...pair,
        action: { type: "inspect" },
      });
      assert.match(JSON.stringify(checked), /Pickup selected/);
    } finally {
      assert.equal((await s.call(a, "device_release", pair)).state, "released");
    }
    const { replay } = await s.call(a, "session_get", pair);
    const video = await fetch(s.url + "/api/v1/replays/" + replay.id, {
      headers: { authorization: "Bearer " + a },
    });
    assert.equal(video.status, 200);
    writeFileSync(
      join(
        process.env.PB_SMOKE_DIR!,
        replay.mime === "video/mp4" ? "session.mp4" : "session.webm",
      ),
      Buffer.from(await video.arrayBuffer()),
    );
  },
);

test("across servers a race wins once, even when a release needs reconciliation", async (t) => {
  let confirmed = false,
    creates = 0;
  const provider: Provider = {
    ...web,
    async acquire(input) {
      creates++;
      return web.acquire(input);
    },
    async release() {
      return confirmed;
    },
  };
  const s = await setup(t, [provider], { active: 2, globalStarts: 1 });
  const a = await s.login(),
    b = await s.login("B");
  const results = await Promise.all(
    [a, b].map((token) => s.call(token, "device_start", start)),
  );
  assert.equal(creates, 1);
  const ready = results.findIndex((r) => r.state === "ready");
  assert.notEqual(ready, -1);
  assert.equal(results[1 - ready].error, "INCLUDED_BUSY");
  const first = results[ready];
  await s.call([a, b][ready], "device_release", {
    task: first.task,
    lease: first.session.lease,
  });
  assert.equal(s.store.active().length, 1);
  confirmed = true;
  await s.ops.sweep();
  assert.equal(s.store.active().length, 0);
  const other = await s.login("third", "else");
  assert.equal(
    (await s.call(other, "device_start", start)).error,
    "INCLUDED_UNAVAILABLE",
  );
  assert.equal(creates, 1);
});
test("fixture only: no dispatch with expired terms, unpriced or insufficient shared headroom", async (t) => {
  let creates = 0;
  const p = {
    ...android,
    async acquire(input: Parameters<Provider["acquire"]>[0]) {
      creates++;
      return android.acquire(input);
    },
  };
  for (const [provider, limits] of [
    [p, { ...terms, globalMonthlyCents: 71 }],
    [p, { ...terms, globalDailyCents: 71 }],
    [
      p,
      {
        ...terms,
        contracts: {
          "limrun/android/emulator": {
            maxCents: 72,
            validUntil: 1,
            customerUse: true,
          },
        },
      },
    ],
    [{ ...p, rate: () => undefined }, terms],
  ] as const) {
    const s = await setup(t, [provider], limits);
    const result = await s.call(await s.login(), "device_start", {
      ...start,
      platform: "android",
      minutes: 3,
    });
    assert(
      result.error || result.state === "unavailable",
      JSON.stringify(result),
    );
    assert.equal(creates, 0);
  }
});
test("restart preserves redeemed nonces, account usage and cleanup of expired sessions", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pb-restart-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const first = new Store(dir),
    tier = first.enableIncluded(pem);
  const proof = await sign(),
    token = await tier.exchange(proof),
    owner = tier.authenticate(token.access_token).subject;
  const registry = tier.registry(catalogs([web], {}).registry, false);
  const ops = new Operations(first, () => registry);
  const task = (await ops.call(owner, "task_create", start)) as {
    task: string;
  };
  await ops.call(
    owner,
    "device_acquire",
    {
      task: task.task,
      key: "restart",
      minutes: 1,
      os: "linux",
      kind: "container",
      capabilities: ["screen"],
      browser: "chromium",
    },
    {},
  );
  const active = first.active()[0];
  active.leases[0].until = Date.now() - 1;
  first.save(active);
  first.close();
  const next = new Store(dir);
  t.after(() => next.close());
  const again = next.enableIncluded(pem);
  await assert.rejects(again.exchange(proof));
  assert.throws(() => again.check(owner, 0), /INCLUDED_BUSY/);
  await new Operations(next, () => registry).sweep();
  again.check(owner, 0);
  assert.equal(again.usage(owner).remainingStarts, 2);
});
test("fixture only: 50 cents fits a pinned Android container, never guesses app compatibility", async (t) => {
  const p: Provider = {
    ...android,
    id: "instabox",
    targets: [
      {
        os: "android",
        kind: "container",
        model: "phone",
        capabilities: ["screen", "tap"],
        limits: { abis: ["x86_64"], playServices: false },
      },
    ],
  };
  const s = await setup(t, [p], {
    globalDailyCents: 50,
    globalMonthlyCents: 50,
    contracts: {
      "instabox/android/container": {
        customerUse: true,
        validUntil: Date.now() + 86400000,
        maxCents: 10,
      },
    },
  });
  const a = await s.login();
  const body = { key: "android", goal: "Test the Android app" };
  assert.equal(
    (await s.call(a, "device_route", { goal: body.goal })).choice,
    null,
  );
  const result = await s.call(a, "device_start", {
    ...body,
    device: "cloud:instabox:android.container.phone",
  });
  assert.equal(result.state, "ready", JSON.stringify(result));
  assert.equal(result.usage.remainingCents, 40);
  const end = await s.call(a, "device_release", {
    task: result.task,
    lease: result.session.lease,
  });
  assert.equal(
    end.usage.remainingCents,
    40,
    "partial compute figures do not free the hold",
  );
});
test("fixture only: approved iOS simulator and Mac VM route natively with bounded holds", async (t) => {
  for (const [os, kind, maxCents] of [
    ["ios", "simulator", 216],
    ["macos", "vm", 432],
  ] as const) {
    const p: Provider = {
      ...android,
      targets: [{ os, kind, capabilities: ["screen", "tap"] }],
    };
    const s = await setup(t, [p], {
      monthlyCents: 500,
      globalDailyCents: 500,
      globalMonthlyCents: 500,
      contracts: {
        ["limrun/" + os + "/" + kind]: {
          customerUse: true,
          validUntil: Date.now() + 86400000,
          maxCents,
        },
      },
    });
    const a = await s.login();
    const result = await s.call(a, "device_start", {
      key: "native",
      platform: os,
      goal: "Test a native app",
    });
    assert.equal(result.state, "ready", JSON.stringify(result));
    assert.equal(result.session.device.kind, kind);
    assert.equal(result.usage.remainingCents, 500 - maxCents);
    assert.equal(
      (
        await s.call(a, "device_release", {
          task: result.task,
          lease: result.session.lease,
        })
      ).state,
      "released",
    );
  }
});

test("fixture only: refusal after dispatch holds startup cost, preflight is free", async (t) => {
  for (const dispatched of [true, false]) {
    const s = await setup(
      t,
      [
        {
          ...android,
          async acquire(input) {
            if (dispatched) input.dispatch!();
            throw new NotCreated("PROVIDER_FAILED");
          },
        },
      ],
      terms,
    );
    const token = await s.login();
    const result = await s.call(token, "device_start", {
      ...start,
      platform: "android",
      minutes: 3,
    });
    assert.equal(result.state, "unavailable", JSON.stringify(result));
    assert.equal(result.usage.remainingCents, dispatched ? 0 : 72);
    assert.equal(result.usage.remainingStarts, 2);
    assert.equal(s.store.active().length, 0);
  }
});
test("shorter operator duration applies to Auto and mismatched devices stay unsupported", async (t) => {
  const s = await setup(t, [web], { maxMinutes: 2 }, true);
  const a = await s.login();
  const native = await s.call(a, "device_start", {
    key: "pin",
    goal: "Test iPhone app",
    device: "linux:chromium",
  });
  assert.equal(native.code, "INCLUDED_UNSUPPORTED");
  for (const platform of [undefined, "linux", "web"]) {
    const result = await s.call(a, "device_start", {
      key: randomUUID(),
      platform,
      goal: "Test a native Linux app",
    });
    assert.equal(result.error, "INCLUDED_UNSUPPORTED");
    assert.equal(result.usage.remainingStarts, 3);
  }
  const result = await s.call(a, "device_start", start);
  assert.equal(result.usage.maxMinutes, 2);
  assert.ok(result.session.until <= Date.now() + 120000);
});
