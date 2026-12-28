import { closeSync, constants, fchmodSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { requireThat } from "./provider.js";

// Shared by every person and provider, in USD cents. Also the standing approval
// of the owner with DEVICES_OWNER_PAID=1.
export const sharedLimits = { dailyLimitCents: 1000, monthlyLimitCents: 2000 };

const thresholds = [50, 80];
const usd = (cents: number) => "$" + (cents / 100).toFixed(2);

function periodStatus(
  period: string,
  limitCents: number | null,
  reservedCents: number,
  denied: boolean,
) {
  // No limit: nothing to warn about or to block.
  if (limitCents === null)
    return {
      period,
      limitCents,
      reservedCents,
      remainingCents: null,
      warnings: [],
      blocked: false,
      denied: false,
    };
  return {
    period,
    limitCents,
    reservedCents,
    remainingCents: limitCents - reservedCents,
    warnings: thresholds.filter(
      (pct) => reservedCents * 100 >= pct * limitCents,
    ),
    blocked: reservedCents >= limitCents,
    denied,
  };
}

// One ledger for every user and provider. Committed reservations survive failed
// provider requests, releases and process crashes. There is no refund path.
export class Budget {
  private db: DatabaseSync;

  constructor(
    file: string,
    private now: () => number = Date.now,
    // null: no daily and no monthly limit. The ledger still records.
    private dailyLimitCents: number | null = sharedLimits.dailyLimitCents,
  ) {
    requireThat(
      dailyLimitCents === null ||
        (Number.isSafeInteger(dailyLimitCents) &&
          dailyLimitCents >= 0 &&
          dailyLimitCents <= sharedLimits.dailyLimitCents),
      "INVALID_DAILY_LIMIT",
    );
    requireThat(file && file !== ":memory:", "INVALID_BUDGET_FILE");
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
    try {
      this.db.exec("PRAGMA synchronous=FULL");
      this.write(() => {
        const tables = this.db
          .prepare("PRAGMA main.table_list")
          .all()
          .filter(({ name }) => !String(name).startsWith("sqlite_"));
        if (tables.length) {
          requireThat(
            tables.length === 2 &&
              tables.some(({ name }) => name === "reservations") &&
              tables.some(({ name }) => name === "alerts"),
            "INVALID_BUDGET_FILE",
          );
          return;
        }
        this.db.exec(`
          CREATE TABLE reservations(
            allocation TEXT PRIMARY KEY,
            day TEXT NOT NULL,
            cents INTEGER NOT NULL CHECK(cents > 0)
          ) STRICT;
          CREATE INDEX reservations_day ON reservations(day);
          CREATE TABLE alerts(
            id TEXT PRIMARY KEY,
            message TEXT NOT NULL,
            sent INTEGER NOT NULL DEFAULT 0
          ) STRICT;
        `);
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private write<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  status() {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const month = day.slice(0, 7);
    // Read the totals and denied flags from the same SQLite snapshot.
    const row = this.db
      .prepare(
        `
      SELECT COALESCE(SUM(cents) FILTER (WHERE day = ?), 0) AS daily,
             COALESCE(SUM(cents), 0) AS monthly,
             EXISTS(SELECT 1 FROM alerts WHERE id = ?) AS dayDenied,
             EXISTS(SELECT 1 FROM alerts WHERE id = ?) AS monthDenied
      FROM reservations WHERE day BETWEEN ? AND ?
    `,
      )
      .get(
        day,
        day + ":blocked",
        month + ":blocked",
        month + "-01",
        month + "-31",
      )!;
    return {
      currency: "USD",
      basis: "estimated reservations",
      timezone: "UTC",
      daily: periodStatus(
        day,
        this.dailyLimitCents,
        Number(row.daily),
        Boolean(row.dayDenied),
      ),
      monthly: periodStatus(
        month,
        this.dailyLimitCents === null ? null : sharedLimits.monthlyLimitCents,
        Number(row.monthly),
        Boolean(row.monthDenied),
      ),
    };
  }

  reserve(allocation: string, cents: number, denyOnly = false): void {
    requireThat(Number.isSafeInteger(cents) && cents > 0, "UNKNOWN_PRICE");
    requireThat(allocation?.trim(), "INVALID_ALLOCATION");
    const allowed = this.write(() => {
      requireThat(
        !this.db
          .prepare("SELECT 1 FROM reservations WHERE allocation = ?")
          .get(allocation),
        "DUPLICATE_ALLOCATION",
      );
      const { daily, monthly } = this.status();
      const allow =
        (daily.remainingCents === null || cents <= daily.remainingCents) &&
        (monthly.remainingCents === null || cents <= monthly.remainingCents);
      if (allow && denyOnly) return true;
      if (allow) {
        this.db
          .prepare(
            "INSERT INTO reservations(allocation, day, cents) VALUES (?, ?, ?)",
          )
          .run(allocation, daily.period, cents);
      }
      const enqueue = this.db.prepare(
        "INSERT INTO alerts(id, message) VALUES (?, ?) ON CONFLICT(id) DO NOTHING",
      );
      for (const [name, window] of [
        ["daily", daily],
        ["monthly", monthly],
      ] as const) {
        const { period, reservedCents, remainingCents, limitCents } = window;
        if (limitCents === null || remainingCents === null) continue;
        const total = allow ? reservedCents + cents : reservedCents;
        const alert = (event: string, detail: string) =>
          enqueue.run(
            period + ":" + event,
            `Shiply ${name} budget for ${period} UTC. ${detail} Estimated reservations total ${usd(total)} of ${usd(limitCents)} USD. Actual provider invoices may differ.`,
          );
        if (cents > remainingCents) {
          alert(
            "blocked",
            `A booking estimated at ${usd(cents)} was blocked because it would exceed the limit.`,
          );
        } else if (allow) {
          for (const pct of thresholds) {
            const threshold = (limitCents * pct) / 100;
            if (reservedCents < threshold && total >= threshold)
              alert(String(pct), `Reservations reached ${pct}% of the limit.`);
          }
        }
      }
      return allow;
    });
    // A denial must commit its alert before propagating the fault.
    requireThat(allowed, "SPENDING_LIMIT_REACHED");
  }

  pending(): Array<{ id: string; message: string }> {
    return this.db
      .prepare("SELECT id, message FROM alerts WHERE sent = 0 ORDER BY rowid")
      .all()
      .map(({ id, message }) => ({ id: String(id), message: String(message) }));
  }

  sent(id: string): void {
    this.db.prepare("UPDATE alerts SET sent = 1 WHERE id = ?").run(id);
  }

  close(): void {
    this.db.close();
  }
}
