import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { closeSync, constants, fchmodSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { linkScopes, type Caller, type LinkScope } from "./access.js";
import { Fault, requireThat } from "./provider.js";
import { scopedSubject } from "./store.js";
import type { Member } from "./studio-auth.js";

const second = 1000;
const day = 86_400 * second;
const codeMs = 600 * second;
const accessMs = 3600 * second;
const refreshMs = 90 * day;
const graceMs = 60 * second;
const personMs = 60 * second;
const touchMs = 30 * second;
const interval = 5;
const pendingTotal = 500;
const pendingPerAddress = 10;
const wrongCodes = 10;
// No 0, O, 1, I or L: a person compares this code by eye.
const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const userCode = /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/;

const hash = (value: string) =>
  createHash("sha256").update(value).digest("base64url");
const secret = (prefix: string) =>
  prefix + randomBytes(32).toString("base64url");
const newCode = () => {
  const c = Array.from(
    { length: 8 },
    () => alphabet[randomInt(alphabet.length)],
  ).join("");
  return c.slice(0, 4) + "-" + c.slice(4);
};

/** A WorkOS token passes for devices and replays. A link has what it was given. */
export function requireScope(caller: Caller, scope: LinkScope) {
  requireThat(
    caller.link
      ? caller.link.scopes.has(scope)
      : scope === "devices" || scope === "replays",
    "SCOPE_REQUIRED",
  );
}

export type Person = { email: string; role: Member["role"] };
export type Client = { app: string; name: string; instance: string };
type LinkRow = {
  id: string;
  account: string;
  subject: string;
  org: string;
  email: string;
  app: string;
  name: string;
  scopes: string;
  created: number;
  used: number | null;
  expires: number;
  revoked: number | null;
  current: string | null;
  previous: string | null;
  grace: number | null;
};
type PendingRow = {
  device: string;
  app: string;
  name: string;
  instance: string;
  scopes: string;
  expires: number;
  interval: number;
  polled: number | null;
  state: "pending" | "approved" | "denied" | "used";
  link: string | null;
};
export type OAuthError =
  | "authorization_pending"
  | "slow_down"
  | "access_denied"
  | "expired_token"
  | "invalid_grant";

/** Apps a person connected to their account. Only hashes of secrets are kept. */
export class Links {
  private db: DatabaseSync;
  private now: () => number;
  private people = new Map<string, { at: number; person: Person }>();
  private misses = new Map<string, number[]>();
  private lookup: (subject: string, org: string) => Promise<Person | null>;
  readonly origin: string;

  constructor(
    file: string,
    options: {
      /** Where Studio runs. The person approves there. */
      origin: string;
      person: (subject: string, org: string) => Promise<Person | null>;
      now?: () => number;
    },
  ) {
    this.origin = options.origin;
    this.lookup = options.person;
    this.now = options.now ?? Date.now;
    requireThat(file && file !== ":memory:", "INVALID_LINKS_FILE");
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
    this.db.exec(`PRAGMA secure_delete=ON;
 PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS pending(device TEXT PRIMARY KEY, code TEXT UNIQUE, address TEXT, app TEXT, name TEXT, instance TEXT, scopes TEXT, expires INTEGER, interval INTEGER, polled INTEGER, state TEXT, link TEXT);
 CREATE TABLE IF NOT EXISTS links(id TEXT PRIMARY KEY, account TEXT, subject TEXT, org TEXT, email TEXT, app TEXT, name TEXT, instance TEXT, scopes TEXT, created INTEGER, used INTEGER, expires INTEGER, revoked INTEGER, current TEXT, previous TEXT, grace INTEGER);
 CREATE TABLE IF NOT EXISTS access(token TEXT PRIMARY KEY, link TEXT, expires INTEGER);
 CREATE TABLE IF NOT EXISTS refresh(token TEXT PRIMARY KEY, link TEXT, created INTEGER);`);
  }

  close() {
    this.db.close();
  }

  private write<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private link(id: string) {
    return this.db.prepare("SELECT * FROM links WHERE id=?").get(id) as
      LinkRow | undefined;
  }

  active(id: string) {
    const row = this.link(id);
    return !!row && row.revoked === null && row.expires > this.now();
  }

  private prune() {
    const now = this.now();
    // Expired codes stay a day, so Studio can say "expired" and not "unknown".
    this.db.prepare("DELETE FROM pending WHERE expires<=?").run(now - day);
    this.db.prepare("DELETE FROM access WHERE expires<=?").run(now - day);
    this.db
      .prepare("DELETE FROM refresh WHERE created<=?")
      .run(now - refreshMs);
    // Approved, but the app never came for its tokens.
    this.db
      .prepare("DELETE FROM links WHERE current IS NULL AND created<=?")
      .run(now - codeMs);
    this.db
      .prepare("DELETE FROM links WHERE expires<=? OR revoked<=?")
      .run(now - day, now - refreshMs);
  }

  /** Null when the caller has too many codes open. */
  authorize(client: Client, scopes: LinkScope[], address: string) {
    this.prune();
    const now = this.now();
    const open = this.db
      .prepare(
        "SELECT count(*) AS total, coalesce(sum(address=?),0) AS mine FROM pending WHERE state='pending' AND expires>?",
      )
      .get(hash(address), now)!;
    if (
      Number(open.total) >= pendingTotal ||
      Number(open.mine) >= pendingPerAddress
    )
      return null;
    const device = secret("shd_");
    let code = newCode();
    while (
      this.db.prepare("SELECT 1 FROM pending WHERE code=?").get(hash(code))
    )
      code = newCode();
    this.db
      .prepare("INSERT INTO pending VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(
        hash(device),
        hash(code),
        hash(address),
        client.app,
        client.name,
        client.instance,
        linkScopes.filter((s) => scopes.includes(s)).join(" "),
        now + codeMs,
        interval,
        null,
        "pending",
        null,
      );
    const page = this.origin + "/dashboard";
    return {
      device_code: device,
      user_code: code,
      verification_uri: page,
      verification_uri_complete: page + "?link=" + code + "#connections",
      expires_in: codeMs / second,
      interval,
    };
  }

  // The person behind a link, asked again at least once a minute. An answer of
  // "no such person" is final. Not getting an answer is not.
  private async person(subject: string, org: string): Promise<Person | null> {
    const key = JSON.stringify([subject, org]);
    const at = this.now();
    const hit = this.people.get(key);
    if (hit && at - hit.at < personMs) return hit.person;
    this.people.delete(key);
    let person: Person | null;
    try {
      person = await this.lookup(subject, org);
    } catch {
      throw new Fault("IDENTITY_UNAVAILABLE");
    }
    if (person) this.people.set(key, { at, person });
    return person;
  }

  private revoke(id: string) {
    this.db
      .prepare("UPDATE links SET revoked=? WHERE id=? AND revoked IS NULL")
      .run(this.now(), id);
  }

  private issue(row: LinkRow, previous: string | null, grace: number | null) {
    const now = this.now();
    const access = secret("shl_");
    const refresh = secret("shr_");
    this.db
      .prepare("INSERT INTO access VALUES(?,?,?)")
      .run(hash(access), row.id, now + accessMs);
    this.db
      .prepare("INSERT INTO refresh VALUES(?,?,?)")
      .run(hash(refresh), row.id, now);
    this.db
      .prepare(
        "UPDATE links SET current=?, previous=?, grace=?, expires=? WHERE id=?",
      )
      .run(hash(refresh), previous, grace, now + refreshMs, row.id);
    return {
      access_token: access,
      refresh_token: refresh,
      token_type: "Bearer" as const,
      expires_in: accessMs / second,
      scope: row.scopes,
      link: { id: row.id, name: row.name, email: row.email },
    };
  }

  async deviceToken(deviceCode: string) {
    const device = hash(deviceCode);
    const read = () =>
      this.db.prepare("SELECT * FROM pending WHERE device=?").get(device) as
        PendingRow | undefined;
    const error = (e: OAuthError) => ({ error: e });
    const row = read();
    const now = this.now();
    if (!row || row.state === "used" || row.expires <= now)
      return error("expired_token");
    if (row.state === "denied") return error("access_denied");
    if (row.state === "pending") {
      const early =
        row.polled !== null && now - row.polled < row.interval * 1e3;
      this.db
        .prepare("UPDATE pending SET polled=?, interval=? WHERE device=?")
        .run(now, row.interval + (early ? 5 : 0), device);
      return error(early ? "slow_down" : "authorization_pending");
    }
    const approved = this.link(row.link!);
    if (!approved || approved.revoked) return error("access_denied");
    const person = await this.person(approved.subject, approved.org);
    return this.write(() => {
      const link = this.link(approved.id);
      if (read()?.state !== "approved") return error("expired_token");
      if (!person || !link || link.revoked) {
        this.revoke(approved.id);
        return error("access_denied");
      }
      this.db
        .prepare("UPDATE pending SET state='used' WHERE device=?")
        .run(device);
      return this.issue(link, null, null);
    });
  }

  async refreshToken(token: string) {
    const used = hash(token);
    const invalid = { error: "invalid_grant" as OAuthError };
    const find = () =>
      this.db
        .prepare(
          "SELECT links.* FROM refresh JOIN links ON links.id=refresh.link WHERE refresh.token=?",
        )
        .get(used) as LinkRow | undefined;
    const found = find();
    if (!found || found.revoked || found.expires <= this.now()) return invalid;
    // Ask before rotating: an outage must leave the token as it was.
    const person = await this.person(found.subject, found.org);
    return this.write(() => {
      const row = find();
      const now = this.now();
      if (!row || row.revoked || row.expires <= now) return invalid;
      const lostAnswer = row.previous === used && now < (row.grace ?? 0);
      if (!person || (row.current !== used && !lostAnswer)) {
        this.revoke(row.id);
        return invalid;
      }
      this.db
        .prepare("UPDATE links SET email=?, used=? WHERE id=?")
        .run(person.email, now, row.id);
      return this.issue(
        { ...row, email: person.email },
        used,
        lostAnswer ? row.grace : now + graceMs,
      );
    });
  }

  /** Takes an access or a refresh token. Unknown tokens are ignored. */
  revokeToken(token: string) {
    const row = this.db
      .prepare(
        "SELECT link FROM access WHERE token=?1 UNION SELECT link FROM refresh WHERE token=?1",
      )
      .get(hash(token));
    if (row) this.revoke(String(row.link));
  }

  /** The person and scopes behind an access token. */
  async authenticate(token: string) {
    const access = this.db
      .prepare("SELECT link, expires FROM access WHERE token=?")
      .get(hash(token));
    // Not knowing a token is no reason for an app to drop its link. Refreshing
    // tells it for sure.
    requireThat(access, "TOKEN_EXPIRED");
    const usable = () => {
      const row = this.link(String(access.link));
      requireThat(row && !row.revoked, "LINK_REVOKED");
      requireThat(Number(access.expires) > this.now(), "TOKEN_EXPIRED");
      return row;
    };
    const before = usable();
    const person = await this.person(before.subject, before.org);
    if (!person) {
      this.revoke(before.id);
      throw new Fault("LINK_REVOKED");
    }
    // Removed while WorkOS was answering.
    const row = usable();
    const now = this.now();
    if (now - (row.used ?? 0) >= touchMs)
      this.db.prepare("UPDATE links SET used=? WHERE id=?").run(now, row.id);
    return {
      id: row.id,
      subject: row.subject,
      org: row.org,
      ...person,
      scopes: new Set(row.scopes.split(" ") as LinkScope[]),
    };
  }

  // The calls below are for the signed-in person in Studio.

  private account(subject: string, org: string) {
    return scopedSubject(subject, org || undefined);
  }

  // Guessing codes is limited per person, across their sessions.
  private code(subject: string, code: string) {
    const now = this.now();
    for (const [who, times] of this.misses)
      if (times.at(-1)! <= now - codeMs) this.misses.delete(who);
    const misses = (this.misses.get(subject) ?? []).filter(
      (at) => at > now - codeMs,
    );
    requireThat(misses.length < wrongCodes, "TOO_MANY_ATTEMPTS");
    const row = userCode.test(code)
      ? (this.db
          .prepare("SELECT * FROM pending WHERE code=?")
          .get(hash(code)) as PendingRow | undefined)
      : undefined;
    if (!row) {
      this.misses.set(subject, [...misses, now]);
      throw new Fault("CODE_UNKNOWN");
    }
    requireThat(row.state === "pending", "CODE_USED");
    requireThat(row.expires > now, "CODE_EXPIRED");
    return row;
  }

  pending(subject: string, code: string) {
    const row = this.code(subject, code);
    return {
      app: row.app,
      name: row.name,
      scopes: row.scopes.split(" ") as LinkScope[],
      expiresAt: row.expires,
    };
  }

  approve(subject: string, org: string, email: string, code: string) {
    requireThat(
      subject.trim() &&
        !subject.startsWith("pokebots:") &&
        !subject.startsWith("org-scope:"),
      "INVALID_SUBJECT",
    );
    return this.write(() => {
      const row = this.code(subject, code);
      const id = randomUUID();
      const now = this.now();
      this.db
        .prepare("INSERT INTO links VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(
          id,
          this.account(subject, org),
          subject,
          org,
          email,
          row.app,
          row.name,
          row.instance,
          row.scopes,
          now,
          null,
          now + refreshMs,
          null,
          null,
          null,
          null,
        );
      this.db
        .prepare("UPDATE pending SET state='approved', link=? WHERE device=?")
        .run(id, row.device);
      return { id, app: row.app, name: row.name };
    });
  }

  deny(subject: string, code: string) {
    const row = this.code(subject, code);
    this.db
      .prepare("UPDATE pending SET state='denied' WHERE device=?")
      .run(row.device);
  }

  list(subject: string, org: string) {
    return this.db
      .prepare(
        "SELECT * FROM links WHERE account=? AND revoked IS NULL AND expires>? ORDER BY created DESC",
      )
      .all(this.account(subject, org), this.now())
      .map((r) => {
        const row = r as LinkRow;
        return {
          id: row.id,
          app: row.app,
          name: row.name,
          scopes: row.scopes.split(" ") as LinkScope[],
          createdAt: row.created,
          lastUsedAt: row.used,
        };
      });
  }

  /** False when the link is not this person's. */
  remove(subject: string, org: string, id: string) {
    const row = this.link(id);
    if (!row || row.revoked || row.account !== this.account(subject, org))
      return false;
    this.revoke(id);
    return true;
  }
}
