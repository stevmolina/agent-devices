// Paid providers that fail over or were added later, such as InstaBox, stay
// behind the zero-cost switch, limits, consent and the emergency stop.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { catalogs } from "../src/catalog.js";
import { instabox } from "../src/instabox.js";
import { Operations } from "../src/operations.js";
import { Policy } from "../src/policy.js";
import {
  NotCreated,
  Registry,
  type Provider,
  type Target,
} from "../src/provider.js";
import {
  approve,
  sessionCall,
  type StartContext,
} from "../src/sessions-start.js";
import { accountHash, Store } from "../src/store.js";

function setup(t: TestContext, registry: Registry) {
  const dir = mkdtempSync(join(tmpdir(), "guard-"));
  const db = new Store(dir);
  const policy = new Policy(join(dir, "policy.sqlite"));
  t.after(() => {
    db.close();
    policy.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ops = new Operations(db, () => registry);
  ops.policy = policy;
  const ctx: StartContext = { ops, owner: "alice", paid: true };
  const acquire = async (body: object, strict = false) => {
    const made = (await ops.call("alice", "task_create", {
      goal: "work",
      key: randomUUID(),
    })) as { task: string };
    return (await ops.call(
      "alice",
      "device_acquire",
      { task: made.task, key: "k", minutes: 5, ...body },
      undefined,
      false,
      false,
      undefined,
      strict ? { strict: true } : undefined,
    )) as { provider: string; state: string };
  };
  const start = (name: Parameters<typeof sessionCall>[1], args: object) =>
    sessionCall(ctx, name, args) as Promise<any>;
  return { db, policy, ops, ctx, acquire, start };
}

// The real adapter, against an API that answers only the free checks.
function fakeInstabox(t: TestContext) {
  const creates: string[] = [];
  t.mock.method(globalThis, "fetch", async (href: string, init: any) => {
    const { pathname } = new URL(href);
    if (init.method !== "GET") creates.push(init.method + " " + pathname);
    if (pathname === "/v1/usage")
      return Response.json({ limits: { maxMachines: 5 }, machines: 0 });
    if (pathname === "/v1/templates")
      return Response.json({
        templates: ["agent-browser", "android"].map((id) => ({
          id,
          creatable: true,
          latest: true,
          arch: "x86_64",
        })),
      });
    return Response.json({ error: { code: "x" } }, { status: 500 });
  });
  return { provider: instabox("ibk_synthetic-key"), creates };
}

const vm = { os: "linux", kind: "vm", capabilities: ["screen"] };

test("InstaBox is refused while the zero-cost switch is on", async (t) => {
  const f = fakeInstabox(t);
  const { registry } = catalogs([f.provider], { DEVICES_ZERO_COST: "1" });
  const s = setup(t, registry);
  await assert.rejects(
    s.acquire({ ...vm, maxCents: 500 }),
    /BOOKINGS_DISABLED/,
  );
  const answer = await s.start("device_start", {
    goal: "linux box",
    platform: "linux",
    key: "a",
  });
  assert.equal(answer.state, "unavailable");
  assert.deepEqual(f.creates, []);
});

test("InstaBox needs consent, obeys limits and the stop", async (t) => {
  const f = fakeInstabox(t);
  const s = setup(t, catalogs([f.provider], {}).registry);
  // A linked app cannot spend on its own number.
  await assert.rejects(
    s.acquire({ ...vm, maxCents: 500 }, true),
    /SPENDING_APPROVAL_REQUIRED/,
  );
  const asked = await s.start("device_start", {
    goal: "linux box",
    platform: "linux",
    key: "a",
  });
  assert.equal(asked.state, "approval_required");
  assert.equal(asked.approval.provider, "instabox");
  // A saved zero limit stops the old call too.
  s.policy.setLimits(accountHash("alice"), {
    dailyLimitCents: 0,
    monthlyLimitCents: 0,
  });
  await assert.rejects(
    s.acquire({ ...vm, maxCents: 500 }),
    /PERSONAL_LIMIT_REACHED/,
  );
  const { choice } = await s.start("device_route", {
    goal: "linux box",
    platform: "linux",
  });
  const { approval } = approve(s.ctx, {
    goal: "linux box",
    device: choice.id,
    minutes: 5,
    quoteId: choice.quoteId,
    maxCents: choice.maxCents,
  });
  s.policy.setStopped(true, "admin");
  await assert.rejects(
    s.start("device_start", {
      goal: "linux box",
      platform: "linux",
      key: "a",
      approval,
    }),
    /BOOKINGS_STOPPED/,
  );
  await assert.rejects(s.acquire({ ...vm, maxCents: 500 }), /BOOKINGS_STOPPED/);
  assert.deepEqual(f.creates, []);
});

test("an Android container is used only when it is named", async (t) => {
  const f = fakeInstabox(t);
  const s = setup(t, catalogs([f.provider], {}).registry);
  const unnamed = await s.start("device_route", { goal: "test on Android" });
  assert.equal(unnamed.choice, null);
  const listed = await s.start("device_list", {});
  const android = listed.devices.find((d: any) => d.os === "android");
  assert.match(android.note, /Name it/);
  const named = await s.start("device_route", {
    goal: "test on Android",
    device: android.id,
  });
  assert.equal(named.choice.provider, "instabox");
});

function fake(
  id: string,
  cents: number,
  create: () => Promise<string>,
  extra: Partial<Provider> = {},
): Provider & { tries: number } {
  const target: Target = { os: "linux", kind: "vm", capabilities: ["screen"] };
  const p = {
    id,
    targets: [target],
    tries: 0,
    rate: () => ({ source: "test", fixedCents: cents }),
    async acquire() {
      p.tries++;
      return create();
    },
    async act() {
      return {};
    },
    async release() {
      return true;
    },
    ...extra,
  };
  return p;
}
const refused = async (): Promise<string> => {
  throw new NotCreated("PROVIDER_LIMIT");
};

test("a move to another paid provider stays inside the personal limit", async (t) => {
  const cheap = fake("cheap", 10, refused);
  const dear = fake("dear", 40, async () => "remote");
  const s = setup(t, new Registry([cheap, dear]));
  const account = accountHash("alice");
  s.policy.setLimits(account, { dailyLimitCents: 30, monthlyLimitCents: 30 });
  // The second choice does not fit, so the first error is the answer.
  await assert.rejects(s.acquire({ ...vm, maxCents: 100 }), /PROVIDER_LIMIT/);
  assert.equal(dear.tries, 0);
  assert.equal(s.policy.spent(account).spentTodayCents, 0);
  s.policy.setLimits(account, { dailyLimitCents: 40, monthlyLimitCents: 40 });
  const lease = await s.acquire({ ...vm, maxCents: 100 });
  assert.equal(lease.provider, "dear");
  // Only what was created counts.
  assert.equal(s.policy.spent(account).spentTodayCents, 40);
});

test("a free device that refuses never moves to a paid one", async (t) => {
  const free = fake("runner", 0, refused, { free: true });
  const paid = fake("cheap", 10, async () => "remote");
  const s = setup(t, new Registry([paid, free]));
  assert.equal(s.ops.plans("alice").plan(vm as Target)[0]!.provider, "runner");
  await assert.rejects(s.acquire({ ...vm, maxCents: 100 }), /PROVIDER_LIMIT/);
  assert.equal(paid.tries, 0);
});
