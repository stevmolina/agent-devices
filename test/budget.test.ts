import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { Budget } from "../src/budget.js";
import { Fault } from "../src/provider.js";

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "devices-budget-"));
  const file = join(dir, "budget.sqlite");
  let now = Date.parse("2026-12-01T23:59:59.999Z");
  let budget = new Budget(file, () => now);
  t.after(() => {
    budget.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    file,
    budget,
    advance(ms: number) {
      now += ms;
    },
    restart() {
      budget.close();
      return (budget = new Budget(file, () => now));
    },
  };
}

test("only positive integer estimates are allowed and each allocation is charged once", (t) => {
  const { file, budget, restart } = setup(t);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  for (const cents of [
    0,
    -1,
    0.1,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    assert.throws(() => budget.reserve("first", cents), /UNKNOWN_PRICE/);
  }
  assert.equal(budget.status().monthly.reservedCents, 0);
  assert.deepEqual(budget.pending(), []);
  budget.reserve("first", 499);
  assert.deepEqual(budget.status().daily.warnings, []);
  chmodSync(file, 0o644);
  const reopened = restart();
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.throws(() => reopened.reserve("first", 123), /DUPLICATE_ALLOCATION/);
  reopened.reserve("second", 1);
  assert.equal(reopened.status().monthly.reservedCents, 500);
  assert.deepEqual(reopened.status().daily.warnings, [50]);
  assert.equal(reopened.pending().length, 1);
});

test("denials commit one alert per period, keep spare cents usable and survive restart", (t) => {
  const { budget, restart, advance } = setup(t);
  budget.reserve("private-key", 800);
  const deny = (b: Budget) =>
    assert.throws(
      () => b.reserve("too-big", 201),
      (error) =>
        error instanceof Fault && error.message === "SPENDING_LIMIT_REACHED",
    );
  deny(budget);
  deny(budget);
  assert.deepEqual(budget.status().daily, {
    period: "2026-12-01",
    limitCents: 1000,
    reservedCents: 800,
    remainingCents: 200,
    warnings: [50, 80],
    denied: true,
    blocked: false,
  });
  const pending = budget.pending();
  assert.deepEqual(
    pending.map(({ id }) => id),
    ["2026-12-01:50", "2026-12-01:80", "2026-12-01:blocked"],
  );
  assert.doesNotMatch(
    JSON.stringify([pending, budget.status()]),
    /private-key|too-big/,
  );
  for (const { message } of pending)
    assert.match(message, /Estimated reservations.*\$8\.00.*\$10\.00/);
  const reopened = restart();
  assert.deepEqual(reopened.pending(), pending);
  for (const { id } of pending) reopened.sent(id);
  const replay = restart();
  deny(replay);
  assert.deepEqual(replay.pending(), []);
  replay.reserve("last", 200);
  assert.equal(replay.status().daily.blocked, true);
  advance(1);
  assert.equal(replay.status().daily.period, "2026-12-02");
  assert.equal(replay.status().daily.denied, false);
  assert.equal(replay.status().daily.reservedCents, 0);
  assert.equal(replay.status().monthly.reservedCents, 1000);
  replay.reserve("next", 1000);
  deny(replay);
  // The second full day also reaches the monthly limit.
  assert.deepEqual(
    replay.pending().map(({ id }) => id),
    [
      "2026-12:50",
      "2026-12-02:50",
      "2026-12-02:80",
      "2026-12:80",
      "2026-12-02:blocked",
      "2026-12:blocked",
    ],
  );
});

test("monthly warnings and cap span UTC days and reset at the year boundary", (t) => {
  const { budget, advance } = setup(t);
  const day = 86_400_000;
  advance(28 * day);
  for (let i = 0; i < 2; i++) {
    budget.reserve("day-" + i, 1000);
    advance(day);
  }
  assert.equal(budget.status().daily.remainingCents, 1000);
  assert.equal(budget.status().monthly.remainingCents, 0);
  assert.equal(budget.status().monthly.blocked, true);
  assert.deepEqual(budget.status().monthly.warnings, [50, 80]);
  for (let i = 0; i < 2; i++) {
    assert.throws(() => budget.reserve("extra", 1), /SPENDING_LIMIT_REACHED/);
  }
  assert.equal(budget.status().monthly.denied, true);
  assert.equal(budget.status().daily.denied, false);
  const monthly = budget
    .pending()
    .filter(({ id }) => id.startsWith("2026-12:"));
  assert.deepEqual(
    monthly.map(({ id }) => id),
    ["2026-12:50", "2026-12:80", "2026-12:blocked"],
  );
  advance(1);
  assert.equal(budget.status().monthly.period, "2027-01");
  assert.equal(budget.status().monthly.remainingCents, 2000);
  assert.deepEqual(budget.status().monthly.warnings, []);
  assert.throws(() => budget.reserve("day-0", 1000), /DUPLICATE_ALLOCATION/);
  budget.reserve("new-year", 1);
  assert.equal(budget.status().monthly.reservedCents, 1);
});

test("independent processes compete for the same remaining cent", async (t) => {
  const { budget, file } = setup(t);
  budget.reserve("seed", 999);
  const script = `
    import { Budget } from "./src/budget.ts";
    const b = new Budget(process.argv[1], () => Date.UTC(2026, 11, 1));
    try {
      b.reserve(process.argv[2], 1);
      console.log("allowed");
    } catch (error) {
      console.log(error.message);
    } finally {
      b.close();
    }
  `;
  const outcomes = await Promise.all(
    ["alice", "bob"].map(async (id) => {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ["--import", "tsx", "--input-type=module", "-e", script, file, id],
        { cwd: new URL("../", import.meta.url) },
      );
      return stdout.trim();
    }),
  );
  assert.deepEqual(outcomes.sort(), ["SPENDING_LIMIT_REACHED", "allowed"]);
  assert.equal(budget.status().daily.reservedCents, 1000);
  assert.equal(budget.status().daily.denied, true);
});

test("a failed alert write rolls back the entire reservation", (t) => {
  const { file, budget, restart } = setup(t);
  const db = new DatabaseSync(file);
  try {
    db.exec(`
      CREATE TRIGGER fail_second_warning BEFORE INSERT ON alerts
      WHEN NEW.id LIKE '%:80'
      BEGIN SELECT RAISE(ABORT, 'outbox failure'); END;
    `);
    assert.throws(() => budget.reserve("one", 800), /outbox failure/);
    db.exec("DROP TRIGGER fail_second_warning");
  } finally {
    db.close();
  }
  const reopened = restart();
  assert.equal(reopened.status().monthly.reservedCents, 0);
  assert.deepEqual(reopened.pending(), []);
  reopened.reserve("one", 800);
  assert.equal(reopened.pending().length, 2);
});

test("no limit: bookings pass a full ledger and stay recorded", (t) => {
  const { file, budget } = setup(t);
  budget.reserve("old", 1000);
  const open = new Budget(file, () => Date.parse("2026-12-01T12:00:00Z"), null);
  t.after(() => open.close());
  open.reserve("large", 500_000);
  const { daily, monthly } = open.status();
  for (const window of [daily, monthly]) {
    assert.equal(window.limitCents, null);
    assert.equal(window.reservedCents, 501_000);
    assert.deepEqual([window.blocked, window.denied], [false, false]);
  }
});
