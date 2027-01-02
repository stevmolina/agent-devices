import { Included, includedOwner } from "./included.js";
import type { FailoverRecovery } from "./recovery.js";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { requireThat, type Kind, type Target } from "./provider.js";
import type { Decision, Rate } from "./routing.js";
export const digest = (data: Buffer | string) =>
  createHash("sha256").update(data).digest("hex");
// An organization login gets its own namespace for the same person.
export function scopedSubject(sub: string, org?: string) {
  return org ? "org-scope:" + digest(sub) + ":" + org : sub;
}
// MCP and Studio logins of the same person share one account hash.
export function accountHash(owner: string) {
  return owner.startsWith("org-scope:") ? owner.split(":")[1] : digest(owner);
}
export type LeaseAlias = {
  key: string;
  fingerprint: string;
  quoteId: string;
  requestedQuoteId?: string;
  decision?: Decision;
};
export type Lease = {
  id: string;
  key: string;
  fingerprint: string;
  provider: string;
  target: Target;
  until: number;
  remote?: string;
  allocation: string;
  accountTag?: string;
  privateOwner?: string;
  // Booked on the person's own connected account, outside the shared budget.
  personal?: true;
  // Paid with the minutes of the person's plan.
  plan?: true;
  // Said on the receipt when cleanup could not be verified.
  releaseNote?: string;
  aliases?: LeaseAlias[];
  quoteId?: string;
  requestedQuoteId?: string;
  estimatedCents?: number | null;
  reservationCents?: number | null;
  actualCents?: number;
  lastActivityAt?: number;
  recording?: boolean;
  // A background command on an own Mac, and when its time limit ends.
  command?: { job: string; until: number };
  state:
    | "checking"
    | "unbooked"
    | "conflict"
    | "pending"
    | "ready"
    | "cleanup"
    | "released";
  releasedAt?: number;
  humanPaused?: boolean;
  // Costs nothing to anyone (see Provider.free).
  free?: true;
  startedAt?: number;
  // One short sentence for a person: why this device.
  reason?: string;
  endReason?: "released" | "idle" | "expired" | "failed" | "cancelled";
  replay?: "recording" | "saving" | "ready" | "none";
  replayId?: string;
  // When a lease that never ran was given up.
  endedAt?: number;
  // An app controller went away: the agent goes on after this time.
  resumeAt?: number;
  // The name of a device on a linked computer, kept for after it left.
  label?: { name: string; host: { id: string; name: string } };
  recovery?: FailoverRecovery;
  decision?: Decision;
  // The kind that was asked for, and the rate booked. The rate is never
  // returned to callers.
  requestedKind?: Kind;
  rate?: Rate;
  startupMs?: number;
  readyAt?: number;
  usedSeconds?: number;
  measuredCents?: number;
  open?: { app: "huerta" } | { url: string };
};
export function closed(l: Pick<Lease, "state">) {
  return (
    l.state === "released" || l.state === "unbooked" || l.state === "conflict"
  );
}
export type Task = {
  id: string;
  created?: number;
  owner: string;
  goal: string;
  key: string;
  leases: Lease[];
  revision: number;
  next: "files" | "build-ios" | "verify-ios" | "done";
  files: Record<string, string>;
  word?: string;
  verifiedStudioLease?: string;
  observed?: string;
  inbox: { allowed: boolean; message: string; calls: number };
  // Set on a task made by device_start.
  start?: {
    // Fingerprint of the request, without the approval.
    request: string;
    prefix: string;
    stages: { platform: string; native: boolean; why: string }[];
    stage: number;
    device?: string;
    browser?: string;
    minutes: number;
    open?: { app?: "huerta"; url?: string };
    // Infrastructure failures of the current stage.
    failures: number;
    failed: string[];
    // Why nothing more will be booked.
    halted?: string;
    // Answers of device_next, by its key.
    next: Record<string, { outcome: string; answer: unknown }>;
  };
};
export class Store {
  private db: DatabaseSync;
  included?: Included;
  enableIncluded(key: string, settings: unknown = {}, now = Date.now) {
    const tier = new Included(this.db, key, settings, now);
    tier.recover(
      this.db
        .prepare("SELECT body FROM tasks WHERE owner LIKE 'pb:%'")
        .all()
        .map((row) => JSON.parse(String(row.body)) as Task),
    );
    this.included = tier;
    return tier;
  }
  readonly busy = new Set<string>();
  // Who waits for which task, first come first served.
  readonly turns = new Map<string, symbol[]>();
  // Told after a committed change of a lease's state, control or replay.
  onChange?: (owner: string, task: string, lease: string) => void;
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    this.db = new DatabaseSync(join(dir, "tasks.sqlite"));
    // One local coordinator. Retain the exclusive file lock until close.
    this.db.exec(`PRAGMA locking_mode=EXCLUSIVE;
 PRAGMA synchronous=FULL;
 BEGIN EXCLUSIVE;
 CREATE TABLE IF NOT EXISTS tasks(owner TEXT, id TEXT, request TEXT, body TEXT NOT NULL,PRIMARY KEY(owner,id), UNIQUE(owner,request));
 CREATE TABLE IF NOT EXISTS blobs(owner TEXT, task TEXT, revision INTEGER, name TEXT, data BLOB NOT NULL, sha TEXT NOT NULL, PRIMARY KEY(owner,task,revision,name));
 CREATE TABLE IF NOT EXISTS replays(owner TEXT, id TEXT PRIMARY KEY, task TEXT, lease TEXT, mime TEXT, created INTEGER, body BLOB NOT NULL);
 COMMIT;`);
  }
  close() {
    this.db.close();
  }
  // Synchronous with task_create on the exclusive single writer. Existing
  // idempotency keys remain usable even when the shared store is full.
  checkFreeTask(owner: string, key: string) {
    if (this.find(owner, key)) return;
    const all = this.db.prepare("SELECT count(*) AS n FROM tasks").get()!;
    requireThat(Number(all.n) < 10000, "FREE_TASK_LIMIT");
  }
  find(owner: string, key: string) {
    const row = this.db
      .prepare("SELECT body FROM tasks WHERE owner=? AND request=?")
      .get(owner, key);
    return row ? (JSON.parse(String(row.body)) as Task) : undefined;
  }
  get(owner: string, id: string): Task {
    const row = this.db
      .prepare("SELECT body FROM tasks WHERE owner=? AND id=?")
      .get(owner, id);
    requireThat(row, "NOT_FOUND");
    return JSON.parse(String(row.body));
  }
  owned(owner: string) {
    return this.db
      .prepare("SELECT body FROM tasks WHERE owner=? ORDER BY rowid DESC")
      .all(owner)
      .map((row) => JSON.parse(String(row.body)) as Task);
  }
  active() {
    return this.db
      .prepare("SELECT body FROM tasks")
      .all()
      .map((r) => JSON.parse(String(r.body)) as Task)
      .filter((t) => t.leases.some((l) => !closed(l)));
  }
  // Null when the person's or the server's video space is used up.
  saveReplay(
    owner: string,
    task: string,
    lease: string,
    data: Buffer,
    mime: string,
  ) {
    const MB = 1024 * 1024;
    const used = this.db
      .prepare(
        "SELECT sum(length(body)) AS total,sum(CASE WHEN owner=? THEN length(body) ELSE 0 END) AS own FROM replays",
      )
      .get(owner)!;
    if (
      data.length > 64 * MB ||
      Number(used.own) + data.length > 256 * MB ||
      Number(used.total) + data.length > 4096 * MB
    )
      return null;
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO replays VALUES(?,?,?,?,?,?,?)")
      .run(owner, id, task, lease, mime, Date.now(), data);
    return id;
  }
  replays(owner: string) {
    return this.db
      .prepare(
        "SELECT task,lease,id,created FROM replays WHERE owner=? ORDER BY created DESC",
      )
      .all(owner) as {
      task: string;
      lease: string;
      id: string;
      created: number;
    }[];
  }
  replay(owner: string, id: string) {
    const row = this.db
      .prepare(
        "SELECT mime,length(body) AS size FROM replays WHERE owner=? AND id=?",
      )
      .get(owner, id);
    return row ? { mime: String(row.mime), size: Number(row.size) } : undefined;
  }
  replayBytes(owner: string, id: string, start: number, length: number) {
    const row = this.db
      .prepare(
        "SELECT substr(body,?,?) AS data FROM replays WHERE owner=? AND id=?",
      )
      .get(start + 1, length, owner, id);
    requireThat(row, "NOT_FOUND");
    return Buffer.from(row.data as Uint8Array);
  }
  save(t: Task, files?: Map<string, Buffer>) {
    const before =
      this.onChange || includedOwner(t.owner)
        ? this.db
            .prepare("SELECT body FROM tasks WHERE owner=? AND id=?")
            .get(t.owner, t.id)
        : undefined;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (includedOwner(t.owner)) {
        requireThat(this.included || before, "INCLUDED_DISABLED");
        this.included?.save(
          t,
          before ? (JSON.parse(String(before.body)) as Task) : undefined,
        );
      }
      if (files) {
        t.revision++;
        t.files = {};
        for (const [name, data] of files) {
          requireThat(
            data.length > 0 && data.length <= 32 * 1024 * 1024,
            "INVALID_ARTIFACT",
          );
          t.files[name] = digest(data);
          this.db
            .prepare("INSERT INTO blobs VALUES(?,?,?,?,?,?)")
            .run(t.owner, t.id, t.revision, name, data, t.files[name]);
        }
      }
      this.db
        .prepare(
          "INSERT INTO tasks VALUES(?,?,?,?) ON CONFLICT(owner,id) DO UPDATE SET body=excluded.body",
        )
        .run(t.owner, t.id, t.key, JSON.stringify(t));
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    if (!this.onChange) return;
    const shown = (l: Lease) =>
      JSON.stringify([l.state, l.humanPaused, l.replay, l.replayId]);
    const old = new Map(
      (before ? (JSON.parse(String(before.body)) as Task).leases : []).map(
        (l) => [l.id, shown(l)],
      ),
    );
    for (const l of t.leases)
      if (old.get(l.id) !== shown(l)) this.onChange(t.owner, t.id, l.id);
  }
  read(t: Task, revision: number, name: string) {
    const row = this.db
      .prepare(
        "SELECT data,sha FROM blobs WHERE owner=? AND task=? AND revision=? AND name=?",
      )
      .get(t.owner, t.id, revision, name);
    requireThat(row, "NOT_FOUND");
    const data = Buffer.from(row.data as Uint8Array);
    requireThat(
      digest(data) === row.sha &&
        (revision !== t.revision || t.files[name] === row.sha),
      "INTEGRITY_FAILURE",
    );
    return data;
  }
}
