import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { approvalMs, Policy } from "../src/policy.js";

const binding = {
  quoteId: "q1",
  provider: "paid",
  target: {
    os: "ios" as const,
    kind: "simulator" as const,
    capabilities: ["screen" as const, "input" as const],
  },
  minutes: 5,
};
function setup(t: TestContext, env: NodeJS.ProcessEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), "policy-"));
  const clock = { now: Date.UTC(2026, 11, 22, 12) };
  const file = join(dir, "policy.sqlite");
  const policy = new Policy(file, env, () => clock.now);
  t.after(() => {
    policy.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { policy, clock, file };
}

test("limits start at zero and the file is private", (t) => {
  const { policy, file } = setup(t);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(policy.limits("a"), {
    dailyLimitCents: 0,
    monthlyLimitCents: 0,
  });
  assert.equal(policy.covers("a", 1), false);
  assert.throws(
    () => policy.reserve("a", "1", 10, { strict: true, binding }),
    /SPENDING_APPROVAL_REQUIRED/,
  );
  // Old calls keep working for a person who never set a limit.
  policy.reserve("a", "2", 10, { binding });
  // A saved limit, even zero, applies to them too.
  policy.setLimits("a", { dailyLimitCents: 0, monthlyLimitCents: 0 });
  assert.throws(
    () => policy.reserve("a", "3", 10, { binding }),
    /PERSONAL_LIMIT_REACHED/,
  );
  assert.throws(() =>
    policy.setLimits("a", { dailyLimitCents: -1, monthlyLimitCents: 0 }),
  );
});

test("an approval is single use, bound and short lived", (t) => {
  const { policy, clock } = setup(t);
  const reserve = (
    account: string,
    allocation: string,
    approval: string,
    cents = 40,
    changed: Partial<typeof binding> = {},
  ) =>
    policy.reserve(account, allocation, cents, {
      strict: true,
      approval,
      binding: { ...binding, ...changed },
    });
  const { approval } = policy.approve("a", binding, 40);
  assert.throws(() => reserve("b", "1", approval), /APPROVAL_INVALID/);
  assert.throws(
    () => reserve("a", "1", approval, 40, { quoteId: "q2" }),
    /APPROVAL_MISMATCH/,
  );
  assert.throws(
    () => reserve("a", "1", approval, 40, { minutes: 15 }),
    /APPROVAL_MISMATCH/,
  );
  assert.throws(() => reserve("a", "1", approval, 41), /APPROVAL_MISMATCH/);
  assert.equal(policy.spent("a").spentTodayCents, 0);
  // It passes a zero limit, once.
  reserve("a", "1", approval);
  assert.throws(() => reserve("a", "2", approval), /APPROVAL_USED/);
  assert.equal(policy.spent("a").spentMonthCents, 40);

  const late = policy.approve("a", binding, 40).approval;
  clock.now += approvalMs;
  assert.throws(() => reserve("a", "3", late), /APPROVAL_EXPIRED/);
});

test("one limit holds two bookings, per day and month, with refunds", (t) => {
  const { policy, clock } = setup(t);
  policy.setLimits("a", { dailyLimitCents: 60, monthlyLimitCents: 100 });
  const book = (id: string) =>
    policy.reserve("a", id, 40, { strict: true, binding });
  book("1");
  assert.throws(() => book("2"), /PERSONAL_LIMIT_REACHED/);
  policy.refund("1");
  book("2");
  clock.now += 86_400_000;
  book("3");
  assert.deepEqual(policy.spent("a"), {
    spentTodayCents: 40,
    spentMonthCents: 80,
  });
  clock.now += 86_400_000;
  assert.throws(() => book("4"), /PERSONAL_LIMIT_REACHED/);
});

test("the stop is persisted and the environment stop cannot be lifted", (t) => {
  const { policy, file } = setup(t);
  policy.setStopped(true, "admin");
  const again = new Policy(file);
  assert.equal(again.stopped(), true);
  again.setStopped(false, "admin");
  assert.equal(policy.stopped(), false);
  again.close();
  const forced = new Policy(file, { DEVICES_EMERGENCY_STOP: "1" });
  forced.setStopped(false, "admin");
  assert.equal(forced.stopped(), true);
  assert.throws(
    () => forced.reserve("a", "1", 0, { binding }),
    /BOOKINGS_STOPPED/,
  );
  forced.close();
  assert.throws(() => new Policy(file, { DEVICES_EMERGENCY_STOP: "yes" }));
});
