import { createHmac, timingSafeEqual } from "node:crypto";
import { chmodSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { Fault, requireThat } from "./provider.js";

// The paid plan: US$20 a month for 500 phone minutes on Run Cloud. Polar takes
// the money and is the only source of truth. A webhook never carries the
// answer, it only says whose plan to read again.
//
// `account` is the digest of the scoped subject, like in the spending policy.
// It is also the customer's external id at Polar, so no name or email is sent.
// Polar knows a customer by email. Someone who already bought another product
// of the same Polar account keeps the old external id, so every subscription
// also carries the account in its metadata, and that is what counts.

export const planMinutes = 500;
export const planCents = 2000;
// The only provider the plan pays for.
export const planProvider = "run-cloud";
// Polar renews and tells us a little after the period ended.
const graceMs = 6 * 3_600_000;
const freshMs = 5_000;

const subscription = z.object({
  product_id: z.string(),
  status: z.enum(["active", "trialing"]),
  current_period_start: z.string(),
  current_period_end: z.string(),
  cancel_at_period_end: z.boolean(),
  metadata: z.object({ shiply_account: z.string() }),
});
const customerState = z.object({
  active_subscriptions: z.array(z.unknown()),
});
const checkoutPage = z.object({
  url: z.string().regex(/^https:\/\/([a-z-]+\.)*polar\.sh\//),
});
const event = z.object({
  type: z.string(),
  data: z.object({
    id: z.string(),
    customer_id: z.string().optional(),
    metadata: z.object({ shiply_account: z.string().optional() }).optional(),
  }),
});
const customerId = /^[A-Za-z0-9-]{1,100}$/;
const accountId = /^[a-f0-9]{64}$/;

export type Polar = {
  token: string;
  secret: string;
  product: string;
  // The name of the account in Polar's addresses.
  organization: string;
  sandbox: boolean;
  transport?: typeof fetch;
};

// Off unless the switch is on. On with a missing part never starts.
export function planConfig(env: NodeJS.ProcessEnv): Polar | undefined {
  const on = env.SHIPLY_BILLING ?? "0";
  requireThat(on === "0" || on === "1", "SHIPLY_BILLING must be 0 or 1");
  if (on === "0") return;
  const need = (key: string) => {
    const value = env[key]?.trim();
    requireThat(value, "SHIPLY_BILLING requires " + key);
    return value;
  };
  for (const key of ["RUN_CLOUD_API_KEY", "STUDIO_ORIGIN"]) need(key);
  const server = need("POLAR_SERVER");
  requireThat(
    server === "sandbox" || server === "production",
    "POLAR_SERVER must be sandbox or production",
  );
  const organization = need("POLAR_ORGANIZATION");
  requireThat(
    /^[a-z0-9][a-z0-9-]{0,80}$/.test(organization),
    "POLAR_ORGANIZATION must be the short name in Polar's address",
  );
  return {
    organization,
    token: need("POLAR_ACCESS_TOKEN"),
    secret: need("POLAR_WEBHOOK_SECRET"),
    product: need("POLAR_PRODUCT_ID"),
    sandbox: server === "sandbox",
  };
}

// Standard Webhooks. Secrets made before 2026-09-08 use the whole text as key.
export function signed(
  secret: string,
  headers: { id?: string; at?: string; signature?: string },
  body: Buffer,
  now = Date.now(),
) {
  const { id, at, signature } = headers;
  if (!id || !at || !signature || !/^\d{1,12}$/.test(at)) return false;
  if (Math.abs(now / 1000 - Number(at)) > 300) return false;
  const keys = [
    Buffer.from(secret.replace(/^whsec_/, ""), "base64"),
    Buffer.from(secret),
  ].filter((key) => key.length);
  const sent = signature
    .split(" ")
    .filter((s) => s.startsWith("v1,"))
    .map((s) => Buffer.from(s.slice(3), "base64"));
  return keys.some((key) => {
    const good = createHmac("sha256", key)
      .update(`${id}.${at}.`)
      .update(body)
      .digest();
    return sent.some(
      (s) => s.length === good.length && timingSafeEqual(s, good),
    );
  });
}

type Row = { starts: number; ends: number; ending: boolean };

export class Plans {
  private db: DatabaseSync;
  private asked = new Map<string, number>();
  private reading = new Map<string, Promise<void>>();

  constructor(
    file: string,
    private polar: Polar,
    private now: () => number = Date.now,
  ) {
    this.db = new DatabaseSync(file, { timeout: 5000 });
    chmodSync(file, 0o600);
    this.db.exec(`PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS plans(account TEXT PRIMARY KEY, starts INTEGER NOT NULL, ends INTEGER NOT NULL, ending INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS customers(account TEXT PRIMARY KEY, customer TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS usage(allocation TEXT PRIMARY KEY, account TEXT NOT NULL, at INTEGER NOT NULL, seconds INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS usage_account ON usage(account, at);`);
  }
  close() {
    this.db.close();
  }

  private row(account: string): Row | undefined {
    const row = this.db
      .prepare("SELECT starts, ends, ending FROM plans WHERE account=?")
      .get(account);
    if (!row || Number(row.ends) + graceMs <= this.now()) return;
    return {
      starts: Number(row.starts),
      ends: Number(row.ends),
      ending: Number(row.ending) === 1,
    };
  }
  active(account: string) {
    return !!this.row(account);
  }
  private used(account: string, since: number) {
    const row = this.db
      .prepare(
        "SELECT coalesce(sum(seconds),0) AS s FROM usage WHERE account=? AND at>=?",
      )
      .get(account, since)!;
    return Number(row.s);
  }
  // Whole minutes that can still be booked.
  minutesLeft(account: string) {
    const row = this.row(account);
    if (!row) return 0;
    const left = planMinutes * 60 - this.used(account, row.starts);
    return Math.max(0, Math.floor(left / 60));
  }

  // The whole booking is held before the device exists, then corrected to
  // what was used. Two bookings at once can never pass the limit.
  reserve(account: string, allocation: string, minutes: number) {
    requireThat(Number.isSafeInteger(minutes) && minutes > 0, "INVALID_INPUT");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      requireThat(this.active(account), "PLAN_REQUIRED");
      requireThat(
        this.minutesLeft(account) >= minutes,
        "PLAN_MINUTES_EXHAUSTED",
      );
      this.db
        .prepare("INSERT INTO usage VALUES(?,?,?,?)")
        .run(allocation, account, this.now(), minutes * 60);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  // Safe to repeat, and never more than what was held.
  settle(allocation: string, seconds: number) {
    this.db
      .prepare("UPDATE usage SET seconds=min(seconds,?) WHERE allocation=?")
      .run(Math.max(0, Math.ceil(seconds)), allocation);
  }

  status(account: string) {
    const row = this.row(account);
    return {
      active: !!row,
      minutes: planMinutes,
      minutesLeft: this.minutesLeft(account),
      cents: planCents,
      renewsAt: row && !row.ending ? row.ends : null,
      endsAt: row?.ending ? row.ends : null,
      test: this.polar.sandbox,
    };
  }

  private async call(path: string, body?: object) {
    const { token, sandbox, transport = fetch } = this.polar;
    const host = sandbox ? "sandbox-api.polar.sh" : "api.polar.sh";
    try {
      const res = await transport(`https://${host}/v1/${path}`, {
        method: body ? "POST" : "GET",
        redirect: "error",
        signal: AbortSignal.timeout(8_000),
        headers: {
          authorization: "Bearer " + token,
          accept: "application/json",
          // Removed by Polar in its April 2027 release. Move it before then.
          "polar-version": "2026-10",
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (res.status === 404 && !body) return;
      if (!res.ok) throw new Error();
      return (await res.json()) as unknown;
    } catch {
      // The reply can hold customer data. Report only that it failed.
      throw new Fault("BILLING_UNAVAILABLE");
    }
  }

  // One read at a time per person, so an old answer never replaces a new one.
  async refresh(account: string) {
    const before = this.reading.get(account);
    const mine = (before ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => this.read(account));
    this.reading.set(account, mine);
    try {
      await mine;
    } finally {
      if (this.reading.get(account) === mine) this.reading.delete(account);
    }
  }
  // Keeps exactly what Polar says.
  private customer(account: string) {
    const row = this.db
      .prepare("SELECT customer FROM customers WHERE account=?")
      .get(account);
    return row && String(row.customer);
  }
  private async read(account: string) {
    requireThat(accountId.test(account), "INVALID_INPUT");
    this.asked.set(account, this.now());
    const known = this.customer(account);
    const raw = await this.call(
      `customers/${known ?? "external/" + account}/state`,
    );
    let best: Row | undefined;
    if (raw !== undefined) {
      const state = customerState.safeParse(raw);
      requireThat(state.success, "BILLING_UNAVAILABLE");
      for (const item of state.data.active_subscriptions) {
        const sub = subscription.safeParse(item);
        if (
          !sub.success ||
          sub.data.product_id !== this.polar.product ||
          sub.data.metadata.shiply_account !== account
        )
          continue;
        const starts = Date.parse(sub.data.current_period_start);
        const ends = Date.parse(sub.data.current_period_end);
        if (!(ends > starts) || (best && best.ends >= ends)) continue;
        best = { starts, ends, ending: sub.data.cancel_at_period_end };
      }
    }
    if (best)
      this.db
        .prepare(
          "INSERT INTO plans VALUES(?,?,?,?) ON CONFLICT(account) DO UPDATE SET starts=excluded.starts, ends=excluded.ends, ending=excluded.ending",
        )
        .run(account, best.starts, best.ends, best.ending ? 1 : 0);
    else this.db.prepare("DELETE FROM plans WHERE account=?").run(account);
  }
  // For the page a person returns to after paying. The webhook may be later.
  async current(account: string) {
    const last = this.asked.get(account) ?? 0;
    if (!this.active(account) && this.now() - last > freshMs)
      await this.refresh(account).catch(() => undefined);
    return this.status(account);
  }

  // Answers whether the message is from Polar. Throws when Polar must retry.
  async webhook(
    headers: { id?: string; at?: string; signature?: string },
    body: Buffer,
  ) {
    if (!signed(this.polar.secret, headers, body, this.now())) return false;
    let parsed;
    try {
      parsed = event.safeParse(JSON.parse(body.toString()));
    } catch {
      return true;
    }
    if (!parsed.success) return true;
    const { type, data } = parsed.data;
    if (!type.startsWith("subscription.") && !type.startsWith("customer."))
      return true;
    const buyer = type.startsWith("customer.") ? data.id : data.customer_id;
    if (!buyer || !customerId.test(buyer)) return true;
    const account = data.metadata?.shiply_account;
    if (account && accountId.test(account))
      this.db
        .prepare(
          "INSERT INTO customers VALUES(?,?) ON CONFLICT(account) DO UPDATE SET customer=excluded.customer",
        )
        .run(account, buyer);
    // Nobody here for customers of other products of the same Polar account.
    const accounts = this.db
      .prepare("SELECT account FROM customers WHERE customer=?")
      .all(buyer);
    for (const row of accounts) await this.refresh(String(row.account));
    return true;
  }

  async checkout(account: string, page: { done: string; back: string }) {
    // Another tab may have paid already.
    await this.refresh(account);
    requireThat(!this.active(account), "PLAN_ACTIVE");
    const opened = checkoutPage.safeParse(
      await this.call("checkouts/", {
        products: [this.polar.product],
        external_customer_id: account,
        metadata: { shiply_account: account },
        success_url: page.done,
        return_url: page.back,
      }),
    );
    requireThat(opened.success, "BILLING_UNAVAILABLE");
    return opened.data.url;
  }
  // Polar's own page: card, invoices and cancelling. It sends a code to the
  // buyer's email first. Shiply must not open it for them: whoever pays may
  // type someone else's email, and would then see that person's invoices.
  portal() {
    const { sandbox, organization } = this.polar;
    return `https://${sandbox ? "sandbox." : ""}polar.sh/${organization}/portal`;
  }
}
