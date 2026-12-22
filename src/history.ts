import { closeSync, constants, fchmodSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  normalizedModel,
  type OS,
  type Kind,
  type Target,
} from "./provider.js";

const day = 24 * 60 * 60_000;
const recent = 20;

// What recent bookings on the shared providers did: how long they took to
// start, whether they started, and how long they were used. Only a hint for
// ranking, so every method swallows its errors and the file is safe to lose.
export class History {
  private db: DatabaseSync;

  constructor(
    file: string,
    private now: () => number = Date.now,
  ) {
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
    this.db = new DatabaseSync(file, { timeout: 1000 });
    try {
      // A start has ok set. A finished lease has used_seconds set.
      this.db.exec(`
        PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS events(
          provider TEXT NOT NULL,
          os TEXT NOT NULL,
          kind TEXT NOT NULL,
          model TEXT NOT NULL,
          at INTEGER NOT NULL,
          startup_ms INTEGER,
          ok INTEGER,
          used_seconds INTEGER
        ) STRICT;
        CREATE INDEX IF NOT EXISTS events_target ON events(os, kind, provider, at);
      `);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private safe<T>(run: () => T, fallback: T): T {
    try {
      return run();
    } catch {
      return fallback;
    }
  }

  private add(
    provider: string,
    target: Target,
    startupMs: number | null,
    ok: number | null,
    usedSeconds: number | null,
  ) {
    this.safe(() => {
      this.db
        .prepare("DELETE FROM events WHERE at < ?")
        .run(this.now() - 30 * day);
      this.db
        .prepare("INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(
          provider,
          target.os,
          target.kind,
          normalizedModel(target) ?? "",
          this.now(),
          startupMs,
          ok,
          usedSeconds,
        );
    }, undefined);
  }

  start(provider: string, target: Target, startupMs: number, ok: boolean) {
    this.add(provider, target, Math.round(startupMs), ok ? 1 : 0, null);
  }

  used(provider: string, target: Target, seconds: number) {
    this.add(provider, target, null, null, Math.round(seconds));
  }

  // Reliability looks at one day only, so a provider that failed can recover.
  metrics(
    provider: string,
    target: Target,
  ): { startupMs?: number; reliability?: number; runs?: number } {
    return this.safe(() => {
      const starts = this.db
        .prepare(
          `SELECT at, startup_ms, ok FROM events
           WHERE os = ? AND kind = ? AND provider = ? AND model = ?
             AND ok IS NOT NULL AND at > ?
           ORDER BY at DESC, rowid DESC LIMIT ?`,
        )
        .all(
          target.os,
          target.kind,
          provider,
          normalizedModel(target) ?? "",
          this.now() - 7 * day,
          recent,
        );
      const good = starts.filter((s) => s.ok === 1);
      const today = starts.filter((s) => Number(s.at) > this.now() - day);
      return {
        ...(good.length
          ? {
              startupMs:
                good.reduce((sum, s) => sum + Number(s.startup_ms), 0) /
                good.length,
            }
          : {}),
        ...(today.length
          ? {
              reliability:
                today.filter((s) => s.ok === 1).length / today.length,
              runs: today.length,
            }
          : {}),
      };
    }, {});
  }

  // The median real use, once there is enough of it to mean something.
  typicalSeconds(os: OS, kind: Kind): number | undefined {
    return this.safe(() => {
      const used = this.db
        .prepare(
          `SELECT used_seconds FROM events
           WHERE os = ? AND kind = ? AND used_seconds IS NOT NULL AND at > ?
           ORDER BY at DESC, rowid DESC LIMIT 100`,
        )
        .all(os, kind, this.now() - 30 * day)
        .map((row) => Number(row.used_seconds))
        .sort((a, b) => a - b);
      if (used.length < 5) return undefined;
      const half = Math.floor(used.length / 2);
      const median =
        used.length % 2 ? used[half] : (used[half - 1] + used[half]) / 2;
      return Math.max(1, Math.round(median));
    }, undefined);
  }

  close() {
    this.safe(() => this.db.close(), undefined);
  }
}
