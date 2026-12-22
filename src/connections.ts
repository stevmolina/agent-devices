import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { closeSync, constants, fchmodSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { connectSdk, namespace, type Open } from "./namespace.js";
import { Fault, requireThat, type Provider } from "./provider.js";
import { withRouting } from "./spending.js";
import { accountHash, closed, type Store } from "./store.js";

const checkMs = 20_000;
const retireMs = 30_000;

type Row = { tag: string; iv: Buffer; box: Buffer; created: number };
type Built = {
  tag: string;
  fingerprint: string;
  raw: ReturnType<typeof namespace>;
  provider: Provider;
};

// A person's own Namespace key, encrypted at rest. The key is only ever
// decrypted to build a provider or to check a new key, and never leaves.
export class Connections {
  private db: DatabaseSync;
  private secret: Buffer;
  private built = new Map<string, Built>();
  private retired: { account: string; raw: Built["raw"] }[] = [];
  private sweeper?: NodeJS.Timeout;
  private pending = new Set<string>();
  private shut = false;

  constructor(
    file: string,
    secret: string,
    private store: Store,
    private open: Open = connectSdk,
  ) {
    const bytes = /^[A-Za-z0-9+/_-]+={0,2}$/.test(secret)
      ? Buffer.from(secret, "base64")
      : Buffer.alloc(0);
    requireThat(
      bytes.length === 32,
      "DEVICES_KEYS_SECRET must be 32 random bytes in base64",
    );
    this.secret = bytes;
    requireThat(file && file !== ":memory:", "INVALID_CONNECTIONS_FILE");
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
    // Deleted keys must not linger in free pages.
    this.db.exec(`PRAGMA secure_delete=ON;
 PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS connections(account TEXT PRIMARY KEY, tag TEXT, iv BLOB, box BLOB, created INTEGER);`);
  }

  close() {
    if (this.shut) return;
    this.shut = true;
    clearInterval(this.sweeper);
    for (const b of this.built.values()) b.raw.close();
    for (const r of this.retired) r.raw.close();
    this.built.clear();
    this.retired = [];
    this.db.close();
  }

  private row(account: string): Row | undefined {
    const r = this.db
      .prepare("SELECT tag, iv, box, created FROM connections WHERE account=?")
      .get(account);
    if (!r) return undefined;
    return {
      tag: String(r.tag),
      iv: Buffer.from(r.iv as Uint8Array),
      box: Buffer.from(r.box as Uint8Array),
      created: Number(r.created),
    };
  }
  // The row is bound to its account and tag, so moving or editing it fails.
  private aad = (account: string, tag: string) => `namespace:${account}:${tag}`;
  private decrypt(account: string, r: Row): string | undefined {
    try {
      const d = createDecipheriv("aes-256-gcm", this.secret, r.iv);
      d.setAAD(Buffer.from(this.aad(account, r.tag)));
      d.setAuthTag(r.box.subarray(-16));
      return Buffer.concat([
        d.update(r.box.subarray(0, -16)),
        d.final(),
      ]).toString("utf8");
    } catch {
      return undefined;
    }
  }
  private save(account: string, tag: string, key: string) {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.secret, iv);
    c.setAAD(Buffer.from(this.aad(account, tag)));
    const box = Buffer.concat([
      c.update(key, "utf8"),
      c.final(),
      c.getAuthTag(),
    ]);
    this.db
      .prepare(
        "INSERT INTO connections VALUES(?,?,?,?,?) ON CONFLICT(account) DO UPDATE SET tag=excluded.tag, iv=excluded.iv, box=excluded.box, created=excluded.created",
      )
      .run(account, tag, iv, box, Date.now());
  }

  // Open Namespace Macs of one person, across their MCP and Studio logins.
  private leases(account: string) {
    return this.store
      .active()
      .filter((t) => accountHash(t.owner) === account)
      .flatMap((t) => t.leases)
      .filter((l) => l.provider === "namespace" && !closed(l));
  }

  status(subject: string) {
    const account = accountHash(subject);
    const r = this.row(account);
    const macs = this.leases(account).length;
    if (!r) return { connected: false, macs };
    if (this.decrypt(account, r) === undefined)
      return { connected: false, since: r.created, needsKey: true, macs };
    return { connected: true, since: r.created, macs };
  }

  connected(subject: string) {
    const account = accountHash(subject);
    const r = this.row(account);
    return !!r && this.decrypt(account, r) !== undefined;
  }

  provider(subject: string): Provider | undefined {
    const account = accountHash(subject);
    const r = this.row(account);
    const key = r && this.decrypt(account, r);
    if (!r || key === undefined) {
      this.drop(account);
      return undefined;
    }
    const fingerprint = createHash("sha256").update(key).digest("hex");
    const have = this.built.get(account);
    if (have?.tag === r.tag && have.fingerprint === fingerprint)
      return have.provider;
    this.drop(account);
    const raw = namespace(key, r.tag, this.open);
    const built = { tag: r.tag, fingerprint, raw, provider: withRouting(raw) };
    this.built.set(account, built);
    return built.provider;
  }

  // Closes the client now, or once its last Mac is gone, because that client
  // still holds the timers that delete those Macs.
  private drop(account: string) {
    const have = this.built.get(account);
    if (!have) return;
    this.built.delete(account);
    if (!this.leases(account).length) return have.raw.close();
    this.retired.push({ account, raw: have.raw });
    this.sweeper ??= setInterval(() => {
      this.retired = this.retired.filter((r) => {
        if (this.leases(r.account).length) return true;
        r.raw.close();
        return false;
      });
      if (!this.retired.length) {
        clearInterval(this.sweeper);
        this.sweeper = undefined;
      }
    }, retireMs);
    this.sweeper.unref();
  }

  private static normalize(text: string) {
    let key = String(text).trim();
    if (key.startsWith("{")) {
      // The format of the Namespace CLI's token file.
      let parsed: unknown;
      try {
        parsed = JSON.parse(key);
      } catch {
        throw new Fault("INVALID_KEY");
      }
      const token = (parsed as { bearer_token?: unknown } | null)?.bearer_token;
      requireThat(typeof token === "string", "INVALID_KEY");
      key = token.trim();
    }
    requireThat(/^[\x21-\x7e]{20,4096}$/.test(key), "INVALID_KEY");
    return key;
  }

  async connect(subject: string, text: string) {
    const account = accountHash(subject);
    requireThat(!this.pending.has(account), "BUSY");
    this.pending.add(account);
    let candidate: ReturnType<typeof namespace> | undefined;
    try {
      const key = Connections.normalize(text);
      candidate = namespace(key, "check", this.open);
      await within(candidate.check(), checkMs);
      const before = this.leases(account);
      // A key for another Namespace account cannot take over running Macs.
      if (before.length) {
        const mine = await within(
          Promise.all(before.map((l) => candidate!.owns(l.allocation))),
          checkMs,
        );
        requireThat(mine.every(Boolean), "MAC_RUNNING");
      }
      // Nothing awaits from here to the save, so no booking can slip in.
      const now = this.leases(account);
      requireThat(
        now.length === before.length &&
          now.every((l) => before.some((b) => b.id === l.id)),
        "MAC_RUNNING",
      );
      let tag = randomBytes(16).toString("hex");
      if (now.length) {
        tag = now[0].accountTag ?? tag;
        requireThat(
          now.every((l) => l.accountTag === tag) &&
            this.row(account)?.tag === tag,
          "MAC_RUNNING",
        );
      }
      this.save(account, tag, key);
      this.drop(account);
    } finally {
      candidate?.close();
      this.pending.delete(account);
    }
  }

  disconnect(subject: string) {
    const account = accountHash(subject);
    requireThat(!this.pending.has(account), "BUSY");
    requireThat(!this.leases(account).length, "MAC_RUNNING");
    this.db.prepare("DELETE FROM connections WHERE account=?").run(account);
    this.drop(account);
  }
}

// A slow Namespace reply must not hold the connect slot for long.
function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Fault("NAMESPACE_UNAVAILABLE")), ms);
  });
  work.catch(() => undefined);
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
