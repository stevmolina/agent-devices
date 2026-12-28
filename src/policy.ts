import { randomBytes } from "node:crypto";
import { closeSync, constants, fchmodSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Fault, requireThat, type Target } from "./provider.js";
import { digest } from "./store.js";

// One person's spending rules. Amounts are USD cents, days and months are UTC.
// `account` is the digest of the scoped subject. Studio and linked apps in
// the same organization share a policy. Other organizations have their own.

export const approvalMs = 10 * 60_000;
export const maxLimitCents = 1_000_000;

export type Binding = {
  quoteId: string;
  provider: string;
  target: Target;
  minutes: number;
};
// null: no limit. Stored as -1.
export type Limits = {
  dailyLimitCents: number | null;
  monthlyLimitCents: number | null;
};
export const noLimits: Limits = {
  dailyLimitCents: null,
  monthlyLimitCents: null,
};
const read = (value: unknown) => (Number(value) < 0 ? null : Number(value));

// Field order and capability order must not change what was approved.
function canonical({ quoteId, provider, target, minutes }: Binding) {
  return JSON.stringify([
    quoteId,
    provider,
    target.os,
    target.kind,
    target.model ?? null,
    target.browser ?? null,
    target.device ?? null,
    [...target.capabilities].sort(),
    minutes,
  ]);
}
const cents = (value: number) =>
  Number.isSafeInteger(value) && value >= 0 && value <= maxLimitCents;

export class Policy {
  private db: DatabaseSync;
  private forced: boolean;

  constructor(
    file: string,
    env: NodeJS.ProcessEnv = {},
    private now: () => number = Date.now,
  ) {
    const setting = env.DEVICES_EMERGENCY_STOP;
    requireThat(
      setting === undefined || setting === "0" || setting === "1",
      "DEVICES_EMERGENCY_STOP must be 0 or 1",
    );
    this.forced = setting === "1";
    requireThat(file && file !== ":memory:", "INVALID_POLICY_FILE");
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const fd = openSync(
      file,
      constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      fchmodSync(fd, 0o600);
    } finally {
      closeSync(fd);
    }
    this.db = new DatabaseSync(file, { timeout: 5000 });
    this.db.exec(`PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS limits(account TEXT PRIMARY KEY, daily INTEGER NOT NULL, monthly INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS flags(name TEXT PRIMARY KEY, value INTEGER NOT NULL, actor TEXT, at INTEGER);
 CREATE TABLE IF NOT EXISTS approvals(token TEXT PRIMARY KEY, account TEXT NOT NULL, binding TEXT NOT NULL, detail TEXT NOT NULL, max INTEGER NOT NULL, expires INTEGER NOT NULL, used INTEGER);
 CREATE TABLE IF NOT EXISTS ledger(allocation TEXT PRIMARY KEY, account TEXT NOT NULL, day TEXT NOT NULL, month TEXT NOT NULL, cents INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS ledger_account ON ledger(account, month);`);
  }
  close() {
    this.db.close();
  }

  stopped() {
    if (this.forced) return true;
    const row = this.db
      .prepare("SELECT value FROM flags WHERE name='stop'")
      .get();
    return Number(row?.value) === 1;
  }
  // The caller decides who may do this. The environment stop cannot be undone.
  setStopped(stopped: boolean, actor: string) {
    this.db
      .prepare(
        "INSERT INTO flags VALUES('stop',?,?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value, actor=excluded.actor, at=excluded.at",
      )
      .run(stopped ? 1 : 0, actor, this.now());
  }

  private row(account: string): Limits | undefined {
    const row = this.db
      .prepare("SELECT daily, monthly FROM limits WHERE account=?")
      .get(account);
    return (
      row && {
        dailyLimitCents: read(row.daily),
        monthlyLimitCents: read(row.monthly),
      }
    );
  }
  limits(account: string): Limits {
    return this.row(account) ?? { dailyLimitCents: 0, monthlyLimitCents: 0 };
  }
  // Only the person sets these, in Studio.
  setLimits(account: string, { dailyLimitCents, monthlyLimitCents }: Limits) {
    requireThat(
      (dailyLimitCents === null || cents(dailyLimitCents)) &&
        (monthlyLimitCents === null || cents(monthlyLimitCents)),
      "INVALID_LIMIT",
    );
    this.db
      .prepare(
        "INSERT INTO limits VALUES(?,?,?) ON CONFLICT(account) DO UPDATE SET daily=excluded.daily, monthly=excluded.monthly",
      )
      .run(account, dailyLimitCents ?? -1, monthlyLimitCents ?? -1);
  }

  // The operator's standing approval, for the owner only. A limit the person
  // saved in Studio, even zero, always wins.
  defaultLimits(account: string, limits: Limits) {
    if (!this.row(account)) this.setLimits(account, limits);
  }

  private period() {
    const today = new Date(this.now()).toISOString().slice(0, 10);
    return { day: today, month: today.slice(0, 7) };
  }
  spent(account: string) {
    const { day, month } = this.period();
    const row = this.db
      .prepare(
        "SELECT coalesce(sum(CASE WHEN day=? THEN cents END),0) AS today, coalesce(sum(cents),0) AS month FROM ledger WHERE account=? AND month=?",
      )
      .get(day, account, month)!;
    return {
      spentTodayCents: Number(row.today),
      spentMonthCents: Number(row.month),
    };
  }
  private fits(account: string, limit: Limits, amount: number) {
    const spent = this.spent(account);
    return (
      spent.spentTodayCents + amount <= (limit.dailyLimitCents ?? Infinity) &&
      spent.spentMonthCents + amount <= (limit.monthlyLimitCents ?? Infinity)
    );
  }
  // Would a booking of this size pass on the person's own limit, without an
  // approval? Neither limit may be zero.
  covers(account: string, amount: number) {
    const limit = this.row(account);
    return (
      !!limit &&
      limit.dailyLimitCents !== 0 &&
      limit.monthlyLimitCents !== 0 &&
      this.fits(account, limit, amount)
    );
  }

  approve(account: string, binding: Binding, maxCents: number) {
    requireThat(cents(maxCents), "INVALID_COST_LIMIT");
    this.db.prepare("DELETE FROM approvals WHERE expires<=?").run(this.now());
    const approval = "sha_" + randomBytes(32).toString("base64url");
    const expiresAt = this.now() + approvalMs;
    this.db
      .prepare("INSERT INTO approvals VALUES(?,?,?,?,?,?,NULL)")
      .run(
        digest(approval),
        account,
        canonical(binding),
        JSON.stringify(binding),
        maxCents,
        expiresAt,
      );
    return { approval, expiresAt };
  }
  // What an approval is for, without using it.
  peek(account: string, approval: string) {
    const row = this.db
      .prepare("SELECT * FROM approvals WHERE token=?")
      .get(digest(approval));
    // Another person's approval looks like one that does not exist.
    requireThat(row && row.account === account, "APPROVAL_INVALID");
    requireThat(Number(row.expires) > this.now(), "APPROVAL_EXPIRED");
    requireThat(row.used === null, "APPROVAL_USED");
    return {
      binding: JSON.parse(String(row.detail)) as Binding,
      maxCents: Number(row.max),
      key: String(row.binding),
    };
  }

  // Reserved before the create call, in one transaction with the approval.
  //
  // - With an approval: it must match this booking. It may exceed the limit.
  // - strict (device_start and linked apps): otherwise the person's own limit,
  //   above zero, must cover it.
  // - not strict (device_acquire, task_resume, task_run with maxCents): a limit
  //   the person saved, even zero, applies. Without a saved limit nothing
  //   changes.
  reserve(
    account: string,
    allocation: string,
    amount: number,
    input: { strict?: boolean; approval?: string; binding: Binding },
  ) {
    requireThat(
      Number.isSafeInteger(amount) && amount >= 0,
      "INVALID_COST_LIMIT",
    );
    this.db.exec("BEGIN IMMEDIATE");
    try {
      requireThat(!this.stopped(), "BOOKINGS_STOPPED");
      if (input.approval !== undefined) {
        const approved = this.peek(account, input.approval);
        requireThat(
          approved.key === canonical(input.binding) &&
            amount <= approved.maxCents,
          "APPROVAL_MISMATCH",
        );
        this.db
          .prepare("UPDATE approvals SET used=? WHERE token=?")
          .run(this.now(), digest(input.approval));
      } else {
        const limit = this.row(account);
        if (
          input.strict &&
          (!limit ||
            limit.dailyLimitCents === 0 ||
            limit.monthlyLimitCents === 0)
        )
          throw new Fault("SPENDING_APPROVAL_REQUIRED");
        if (limit)
          requireThat(
            this.fits(account, limit, amount),
            "PERSONAL_LIMIT_REACHED",
          );
      }
      const { day, month } = this.period();
      this.db
        .prepare("INSERT INTO ledger VALUES(?,?,?,?,?)")
        .run(allocation, account, day, month, amount);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  // Only when it is certain that nothing was created.
  refund(allocation: string) {
    this.db.prepare("DELETE FROM ledger WHERE allocation=?").run(allocation);
  }
}
