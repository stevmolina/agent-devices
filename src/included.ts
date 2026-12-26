import { randomBytes, createPublicKey } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { jwtVerify } from "jose";
import { z } from "zod";
import { restrictTargets } from "./spending.js";
import type { Caller } from "./access.js";
import { Registry, requireThat, type Target } from "./provider.js";
import { rateKey, quotePrice } from "./routing.js";
import { closed, digest, type Lease, type Task } from "./store.js";

export const includedOwner = (owner: string) => owner.startsWith("pb:");
const user = (owner: string) => owner.split(":")[1];
const count = z.int().min(0).max(1000000);
const reviewed = z.enum([
  "limrun/ios/simulator",
  "limrun/android/emulator",
  "limrun/macos/vm",
  "instabox/android/container",
]);
const config = z.strictObject({
  monthlyCents: count.default(50),
  // Reserved for planning. No issuer, endpoint or request can select it.
  futureMonthlyCents: count.default(1700),
  starts: count.default(3),
  maxMinutes: z.int().min(1).max(5).default(5),
  globalDailyCents: count.default(0),
  globalMonthlyCents: count.default(0),
  globalStarts: count.default(60),
  globalMonthlyStarts: count.default(600),
  active: count.default(1),
  stopped: z.boolean().default(false),
  // Operator-confirmed customer terms. The provider must guarantee this
  // all-in upper bound for the full lifetime INCLUDING retries and traffic.
  contracts: z
    .partialRecord(
      reviewed,
      z.strictObject({
        validUntil: z.int().positive(),
        maxCents: z.int().positive(),
        customerUse: z.literal(true),
        finalUsage: z.boolean().default(false),
      }),
    )
    .default({}),
});
const proofClaims = z.object({
  sub: z.string().min(1).max(256),
  workspace: z.string().min(1).max(256),
  jti: z.uuid(),
  iat: z.int(),
  exp: z.int(),
  verified: z.literal(true),
  tier: z.literal("free"),
  scope: z.literal("devices control replays"),
});
export class Included {
  readonly limits;
  private readonly key;
  constructor(
    private db: DatabaseSync,
    publicKey: string,
    settings: unknown = {},
    private now = Date.now,
  ) {
    this.limits = config.parse(settings);
    this.key = createPublicKey(publicKey.replaceAll("\\n", "\n"));
    requireThat(
      this.key.asymmetricKeyType === "ed25519",
      "INVALID_INCLUDED_KEY",
    );
    db.exec(`
      CREATE TABLE IF NOT EXISTS pb_tokens(nonce TEXT PRIMARY KEY, token TEXT UNIQUE, owner TEXT, expires INTEGER) STRICT;
      CREATE TABLE IF NOT EXISTS pb_tasks(id TEXT PRIMARY KEY, person TEXT, at INTEGER) STRICT;
      CREATE INDEX IF NOT EXISTS pb_tasks_person ON pb_tasks(person,at);
      CREATE TABLE IF NOT EXISTS pb_usage(allocation TEXT PRIMARY KEY, person TEXT, at INTEGER, reserved INTEGER, cost INTEGER, active INTEGER, finalUsage INTEGER) STRICT;
      CREATE INDEX IF NOT EXISTS pb_usage_period ON pb_usage(at);
      CREATE INDEX IF NOT EXISTS pb_usage_person ON pb_usage(person,active);
    `);
  }
  // A rollback may have swept a lease while the issuer was disabled.
  // Never reopen an unknown slot or refund an unverified charge.
  recover(tasks: Task[]) {
    for (const t of tasks)
      for (const l of t.leases)
        if (closed(l))
          this.db
            .prepare(
              "UPDATE pb_usage SET active=0 WHERE allocation=? AND active=1",
            )
            .run(l.allocation);
  }
  async exchange(proof: string) {
    const { payload } = await jwtVerify(proof, this.key, {
      algorithms: ["EdDSA"],
      issuer: "https://api.pokebots.xyz",
      audience: "shiply:included",
      maxTokenAge: 60,
      currentDate: new Date(this.now()),
    });
    const p = proofClaims.parse(payload);
    requireThat(
      p.exp > p.iat &&
        p.exp - p.iat <= 60 &&
        p.iat * 1000 <= this.now() &&
        p.exp * 1000 > this.now(),
      "UNAUTHORIZED",
    );
    const owner = "pb:" + digest(p.sub) + ":" + digest(p.workspace);
    const token = "pbi_" + randomBytes(32).toString("base64url");
    this.db.prepare("DELETE FROM pb_tokens WHERE expires<=?").run(this.now());
    const result = this.db
      .prepare("INSERT OR IGNORE INTO pb_tokens VALUES(?,?,?,?)")
      .run(p.jti, digest(token), owner, this.now() + 300000);
    requireThat(result.changes === 1, "UNAUTHORIZED");
    return { access_token: token, expires_in: 300, token_type: "Bearer" };
  }
  authenticate(token: string): Caller {
    const row = this.db
      .prepare("SELECT owner FROM pb_tokens WHERE token=? AND expires>?")
      .get(digest(token), this.now());
    requireThat(row, "TOKEN_EXPIRED");
    const subject = String(row.owner);
    return {
      subject,
      account: subject,
      role: "member",
      link: {
        id: digest(subject),
        scopes: new Set(["devices", "control", "replays"]),
      },
    };
  }
  // The cleanup registry retains adapters even after approval expires.
  registry(base: Registry, paid: boolean) {
    return new Registry(
      base
        .providers()
        .filter(
          (p) =>
            ["shiply-linux", "limrun", "instabox"].includes(p.id) &&
            !p.personal &&
            !p.privateOwner,
        )
        .map((p) => {
          if (p.id === "shiply-linux" && p.free)
            return { ...p, allows: includedOwner };
          const targets = p.targets.filter(
            (t) =>
              paid &&
              p.metered &&
              p.accountTag &&
              this.approved(
                p.id,
                t,
                this.limits.maxMinutes,
                quotePrice(p, t, this.limits.maxMinutes).reservationCents,
              ),
          );
          return restrictTargets(p, targets);
        }),
      {},
      !paid || base.bookingsDisabled,
    );
  }
  private contract(id: string, target: Target) {
    const key = reviewed.safeParse(rateKey(id, target));
    return key.success ? this.limits.contracts[key.data] : undefined;
  }
  approved(
    id: string,
    target: Target,
    minutes: number,
    cents: number | null | undefined,
  ) {
    const contract = this.contract(id, target);
    return !!(
      contract &&
      contract.validUntil > this.now() + (minutes + 6) * 60000 &&
      cents &&
      cents >= contract.maxCents &&
      !target.browser
    );
  }
  private totals(owner: string, now: number) {
    const date = new Date(now),
      y = date.getUTCFullYear(),
      m = date.getUTCMonth();
    const day = Date.UTC(y, m, date.getUTCDate());
    const row = this.db
      .prepare(
        `SELECT
      count(*) FILTER(WHERE person=? AND at>=?) starts,
      coalesce(sum(cost) FILTER(WHERE person=?),0) cost,
      count(*) FILTER(WHERE at>=?) daily,
      count(*) monthly, coalesce(sum(cost) FILTER(WHERE at>=?),0) dailyCost,
      coalesce(sum(cost),0) monthlyCost
      FROM pb_usage WHERE at>=?`,
      )
      .get(user(owner), day, user(owner), day, day, Date.UTC(y, m, 1))!;
    return {
      row,
      usage: {
        remainingCents: Math.max(
          0,
          this.limits.monthlyCents - Number(row.cost),
        ),
        remainingStarts: Math.max(0, this.limits.starts - Number(row.starts)),
        resetAt: Date.UTC(y, m + 1, 1),
        dailyResetAt: day + 86400000,
        maxMinutes: this.limits.maxMinutes,
      },
    };
  }
  usage(owner: string) {
    return this.totals(owner, this.now()).usage;
  }
  // Called in the task store's BEGIN IMMEDIATE transaction. A crash can
  // never leave a reservation without its cleanup record or vice versa.
  save(t: Task, previous?: Task) {
    const now = this.now(),
      person = user(t.owner);
    if (!previous) {
      const total = this.db
        .prepare("SELECT count(*) n FROM pb_tasks WHERE at>?")
        .get(now - 86400000)!;
      requireThat(Number(total.n) < 240, "INCLUDED_RATE");
      const tasks = this.db
        .prepare("SELECT count(*) n FROM pb_tasks WHERE person=? AND at>?")
        .get(person, now - 86400000)!;
      requireThat(Number(tasks.n) < 24, "INCLUDED_RATE");
      this.db
        .prepare("INSERT INTO pb_tasks VALUES(?,?,?)")
        .run(t.id, person, now);
    }
    const before = new Map(previous?.leases.map((l) => [l.allocation, l]));
    for (const l of t.leases) {
      const old = before.get(l.allocation);
      if (!old) this.reserve(person, t.owner, l, now);
      else if (
        closed(l) &&
        (!closed(old) || old.actualCents !== l.actualCents)
      ) {
        // Unknown/partial costs retain the upper bound. Never refund a
        // conflict or an unconfirmed release.
        // A provider can report no device after a billable startup.
        // Only a refusal before dispatch is known to have cost nothing.
        const preflight = l.state === "unbooked" && old.state === "checking";
        const cost = preflight
          ? 0
          : l.state === "released"
            ? l.actualCents
            : undefined;
        this.db
          .prepare(
            "UPDATE pb_usage SET active=0, cost=CASE WHEN ? OR finalUsage THEN coalesce(?,reserved) ELSE reserved END WHERE allocation=? AND person=?",
          )
          .run(Number(preflight), cost ?? null, l.allocation, person);
      }
    }
  }
  private reserve(person: string, owner: string, l: Lease, now: number) {
    const limits = this.limits;
    requireThat(!limits.stopped, "INCLUDED_DISABLED");
    const cents = l.reservationCents,
      minutes = Math.ceil((l.until - now) / 60000);
    requireThat(
      minutes > 0 && minutes <= limits.maxMinutes,
      "INCLUDED_DURATION",
    );
    requireThat(
      !l.personal &&
        !l.privateOwner &&
        (l.free
          ? l.provider === "shiply-linux" && l.target.browser && cents === 0
          : Number.isSafeInteger(cents) &&
            this.approved(l.provider, l.target, minutes, cents)),
      "INCLUDED_UNAVAILABLE",
    );
    this.check(owner, cents!, now);
    this.db
      .prepare("INSERT INTO pb_usage VALUES(?,?,?,?,?,1,?)")
      .run(
        l.allocation,
        person,
        now,
        cents!,
        cents!,
        Number(!!this.contract(l.provider, l.target)?.finalUsage),
      );
  }
  check(owner: string, cents: number, now = this.now()) {
    const limits = this.limits,
      person = user(owner);
    requireThat(!limits.stopped, "INCLUDED_DISABLED");
    const { usage, row } = this.totals(owner, now);
    const live = this.db
      .prepare(
        "SELECT count(*) n,count(*) FILTER(WHERE person=?) mine FROM pb_usage WHERE active=1",
      )
      .get(person)!;
    requireThat(!live.mine && Number(live.n) < limits.active, "INCLUDED_BUSY");
    const recent = this.db
      .prepare("SELECT count(*) n FROM pb_usage WHERE person=? AND at>?")
      .get(person, now - 60000)!;
    requireThat(Number(recent.n) < 2, "INCLUDED_RATE");
    requireThat(
      usage.remainingStarts > 0 && cents! <= usage.remainingCents,
      "INCLUDED_QUOTA",
    );
    requireThat(
      Number(row.daily) < limits.globalStarts &&
        Number(row.monthly) < limits.globalMonthlyStarts &&
        (!cents ||
          (Number(row.dailyCost) + cents <= limits.globalDailyCents &&
            Number(row.monthlyCost) + cents <= limits.globalMonthlyCents)),
      "INCLUDED_UNAVAILABLE",
    );
  }
}

export function includedHint(code: string) {
  switch (code) {
    case "INCLUDED_UNSUPPORTED":
      return "Choose a compatible device or link your own native device.";
    case "INCLUDED_RATE":
      return "Too many starts or requests. Wait before trying again.";
    case "INCLUDED_BUSY":
      return "Release your active device or wait for a free slot.";
    case "INCLUDED_DISABLED":
      return "New included sessions are paused. You can still release a device.";
    case "INCLUDED_DURATION":
      return "Choose a shorter session within the included time limit.";
    case "INCLUDED_QUOTA":
      return "Included usage is exhausted. Check the daily and monthly reset times.";
    default:
      return "No included device is available right now. Try later or link your own compatible device.";
  }
}
