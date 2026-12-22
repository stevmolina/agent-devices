import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { Connections } from "../src/connections.js";
import type { Account } from "../src/namespace.js";
import { Fault, KeyRejected } from "../src/provider.js";
import { digest, Store, type Lease, type Task } from "../src/store.js";
import { connectError, FakeAccount, FakeBox, KEY } from "./namespace-fake.js";

const secret = randomBytes(32).toString("base64");
const KEY_B = "nsc_other_KEY_zyxwvutsrqponmlkjihg";

type Rig = ReturnType<typeof rig>;
// One fake Namespace account per distinct key, as in real life.
function rig(t: TestContext, usedSecret = secret) {
  const dir = mkdtempSync(join(tmpdir(), "connections-"));
  const store = new Store(dir);
  const accounts = new Map<string, FakeAccount>();
  // Every client the code opened, so each one's close can be seen.
  const views: { key: string; closed: number }[] = [];
  const opened: string[] = [];
  const open = (key: string): Account => {
    opened.push(key);
    let a = accounts.get(key);
    if (!a) accounts.set(key, (a = new FakeAccount()));
    const base = a;
    const view = {
      key,
      closed: 0,
      create: (i: { name: string; label: string }) => base.create(i),
      find: (l: string) => base.find(l),
      get: (id: string) => base.get(id),
      close: () => void view.closed++,
    };
    views.push(view);
    return view;
  };
  const file = join(dir, "connections.sqlite");
  const connections = new Connections(file, usedSecret, store, open);
  t.after(() => {
    connections.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, file, store, accounts, opened, views, open, connections };
}
const acct = (r: Rig, key: string) => {
  const a = r.accounts.get(key) ?? new FakeAccount();
  r.accounts.set(key, a);
  return a;
};
// A running personal Mac for `owner`, bound to `tag`.
function mac(
  r: Rig,
  owner: string,
  tag: string,
  state: Lease["state"] = "ready",
) {
  const lease: Lease = {
    id: randomUUID(),
    key: randomUUID(),
    fingerprint: "f",
    provider: "namespace",
    target: { os: "macos", kind: "vm", capabilities: ["exec"] },
    until: Date.now() + 60_000,
    allocation: randomUUID(),
    accountTag: tag,
    personal: true,
    state,
  };
  const task: Task = {
    id: randomUUID(),
    owner,
    goal: "g",
    key: randomUUID(),
    leases: [lease],
    revision: 0,
    next: "files",
    files: {},
    inbox: { allowed: false, message: "", calls: 0 },
  };
  r.store.save(task);
  return { task, lease };
}
const opened = (r: Rig, key: string) => r.views.filter((v) => v.key === key);
const tagOf = (r: Rig, subject: string) => {
  const p = r.connections.provider(subject);
  return p?.accountTag;
};
const code = (c: string) => (e: unknown) =>
  e instanceof Fault && e.message === c && !JSON.stringify(e).includes(KEY);
// Open the file next to the live one, as an attacker or a bug could.
const edit = (r: Rig, sql: string, ...args: (string | Buffer)[]) => {
  const db = new DatabaseSync(r.file);
  try {
    db.prepare(sql).run(...args);
  } finally {
    db.close();
  }
};
const hash = (s: string) => digest(s);

test("the secret must be 32 bytes in base64 or base64url", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "connections-secret-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  t.after(() => store.close());
  const bytes = Buffer.from(Array.from({ length: 32 }, (_, i) => 250 - i));
  for (const ok of [bytes.toString("base64"), bytes.toString("base64url")])
    new Connections(join(dir, "a.sqlite"), ok, store).close();
  for (const bad of [
    "",
    "short",
    randomBytes(31).toString("base64"),
    randomBytes(33).toString("base64"),
    "!".repeat(44),
    randomBytes(32).toString("hex"),
  ])
    assert.throws(
      () => new Connections(join(dir, "b.sqlite"), bad, store),
      (e) =>
        e instanceof Fault &&
        e.message === "DEVICES_KEYS_SECRET must be 32 random bytes in base64",
    );
});

test("connect, status, provider and disconnect", async (t) => {
  const r = rig(t);
  const c = r.connections;
  assert.deepEqual(c.status("alice"), { connected: false, macs: 0 });
  assert.equal(c.connected("alice"), false);
  assert.equal(c.provider("alice"), undefined);
  await c.connect("alice", `  ${KEY}\n`);
  assert.equal(c.connected("alice"), true);
  const status = c.status("alice");
  assert.deepEqual(
    { ...status, since: typeof status.since },
    { connected: true, since: "number", macs: 0 },
  );
  assert(!JSON.stringify(status).includes(KEY));
  const p = c.provider("alice")!;
  assert.equal(p.id, "namespace");
  assert.equal(p.personal, true);
  assert.equal(p.accountTag, tagOf(r, "alice"));
  assert.match(p.accountTag!, /^[a-f0-9]{32}$/);
  assert.equal(c.provider("alice"), p, "cached");
  // The key reached Namespace only through the SDK entry point.
  assert.deepEqual([...new Set(r.opened)], [KEY]);
  c.disconnect("alice");
  assert.equal(c.connected("alice"), false);
  assert.equal(c.provider("alice"), undefined);
  assert(
    opened(r, KEY).every((v) => v.closed === 1),
    "client closed",
  );
  assert(opened(r, KEY).length >= 2);
  c.disconnect("alice");
  c.disconnect("nobody");
});

test("MCP and Studio logins of one person are one account", async (t) => {
  const r = rig(t);
  await r.connections.connect("alice", KEY);
  const studio = "org-scope:" + hash("alice") + ":acme";
  assert.equal(r.connections.connected(studio), true);
  assert.equal(r.connections.provider(studio)!.accountTag, tagOf(r, "alice"));
  r.connections.disconnect(studio);
  assert.equal(r.connections.connected("alice"), false);
});

test("two people never share a connection", async (t) => {
  const r = rig(t);
  await r.connections.connect("alice", KEY);
  await r.connections.connect("bob", KEY_B);
  const a = r.connections.provider("alice")!;
  const b = r.connections.provider("bob")!;
  assert.notEqual(a, b);
  assert.notEqual(a.accountTag, b.accountTag);
  assert.equal(r.connections.provider("carol"), undefined);
  assert.equal(r.connections.status("carol").connected, false);
  r.connections.disconnect("alice");
  assert.equal(r.connections.connected("bob"), true);
  assert.equal(r.connections.provider("bob"), b);
  // Bob's Mac is not Alice's.
  mac(r, "bob", b.accountTag!);
  assert.equal(r.connections.status("alice").macs, 0);
  assert.equal(r.connections.status("bob").macs, 1);
});

test("the key text is validated, and the CLI token file format works", async (t) => {
  const r = rig(t);
  const c = r.connections;
  for (const bad of [
    "",
    "short",
    "has a space inside the key text....",
    "ünïcode-key-0123456789abcdef",
    "x".repeat(4097),
    "a\tb" + "c".repeat(30),
    JSON.stringify({ other: KEY }),
    JSON.stringify({ bearer_token: 5 }),
    "{not json" + "x".repeat(30),
    "null",
  ])
    await assert.rejects(c.connect("alice", bad), code("INVALID_KEY"));
  assert.equal(r.opened.length, 0, "nothing reached Namespace");
  await c.connect("alice", JSON.stringify({ bearer_token: `  ${KEY}  ` }));
  assert.deepEqual([...new Set(r.opened)], [KEY]);
  assert.equal(c.connected("alice"), true);
});

test("a key that does not check out is never saved, and never echoed", async (t) => {
  for (const [err, expected] of [
    [connectError(16), "NAMESPACE_KEY_REJECTED"],
    [connectError(7), "NAMESPACE_KEY_TOO_LIMITED"],
    [connectError(14), "NAMESPACE_UNAVAILABLE"],
    [new Error(KEY), "NAMESPACE_UNAVAILABLE"],
  ] as const) {
    const r = rig(t);
    acct(r, KEY).findError = () => err;
    await assert.rejects(r.connections.connect("alice", KEY), code(expected));
    assert.equal(r.connections.connected("alice"), false);
    assert.deepEqual(
      opened(r, KEY).map((v) => v.closed),
      [1],
      "client closed",
    );
    // The slot is free again.
    acct(r, KEY).findError = undefined;
    await r.connections.connect("alice", KEY);
  }
});

test("a slow check gives up after 20 seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const r = rig(t);
  acct(r, KEY).find = () => new Promise(() => undefined);
  const pending = r.connections.connect("alice", KEY);
  const settled = assert.rejects(pending, code("NAMESPACE_UNAVAILABLE"));
  await new Promise((done) => setImmediate(done));
  t.mock.timers.tick(20_000);
  await settled;
  assert.equal(r.connections.connected("alice"), false);
  await assert.rejects(
    r.connections.connect("alice", "bad"),
    code("INVALID_KEY"),
  );
});

test("only one connect per person at a time", async (t) => {
  const r = rig(t);
  let release!: () => void;
  const gate = new Promise<void>((done) => (release = done));
  const a = acct(r, KEY);
  const find = a.find.bind(a);
  a.find = async (label) => {
    await gate;
    return find(label);
  };
  const first = r.connections.connect("alice", KEY);
  await assert.rejects(r.connections.connect("alice", KEY_B), code("BUSY"));
  assert.throws(() => r.connections.disconnect("alice"), code("BUSY"));
  // Another person is not held up.
  await r.connections.connect("bob", KEY_B);
  release();
  await first;
  assert.equal(r.connections.connected("alice"), true);
  assert.equal(r.opened.filter((k) => k === KEY_B).length, 1);
});

test("the file never holds the key, even after replace and disconnect", async (t) => {
  const r = rig(t);
  const everything = () =>
    readdirSync(r.dir)
      .filter((f) => f.startsWith("connections"))
      .map((f) => readFileSync(join(r.dir, f)))
      .reduce((all, b) => Buffer.concat([all, b]), Buffer.alloc(0));
  assert.equal(statSync(r.file).mode & 0o777, 0o600);
  await r.connections.connect("alice", KEY);
  assert(!everything().includes(KEY));
  assert(!everything().includes(Buffer.from(KEY).subarray(0, 12)));
  const first = readFileSync(r.file);
  await r.connections.connect("alice", KEY);
  await r.connections.connect("alice", KEY_B);
  assert(!everything().includes(KEY_B));
  // A fresh iv for every save, so equal keys never give equal ciphertext.
  const rows = new DatabaseSync(r.file);
  const row = rows.prepare("SELECT iv, box FROM connections").get()!;
  rows.close();
  assert.equal((row.iv as Uint8Array).length, 12);
  assert.equal((row.box as Uint8Array).length, KEY_B.length + 16);
  assert.notDeepEqual(first, readFileSync(r.file));
  r.connections.disconnect("alice");
  assert(!everything().includes(KEY), "old key gone");
  assert(!everything().includes(KEY_B), "deleted key overwritten");
});

test("the same key encrypts differently every time", async (t) => {
  const r = rig(t);
  const seen = new Set<string>();
  for (let i = 0; i < 5; i++) {
    await r.connections.connect("alice", KEY);
    const db = new DatabaseSync(r.file);
    const row = db.prepare("SELECT iv, box FROM connections").get()!;
    db.close();
    seen.add(Buffer.from(row.iv as Uint8Array).toString("hex"));
    seen.add(Buffer.from(row.box as Uint8Array).toString("hex"));
  }
  assert.equal(seen.size, 10);
});

test("a tampered or moved row fails to decrypt and is not connected", async (t) => {
  const r = rig(t);
  await r.connections.connect("alice", KEY);
  await r.connections.connect("bob", KEY_B);
  const ha = hash("alice");
  const hb = hash("bob");
  const row = (account: string) => {
    const db = new DatabaseSync(r.file);
    const v = db
      .prepare("SELECT * FROM connections WHERE account=?")
      .get(account)!;
    db.close();
    return v;
  };
  const a = row(ha);
  const b = row(hb);

  // Flip a bit of the ciphertext.
  const flipped = Buffer.from(a.box as Uint8Array);
  flipped[0] ^= 1;
  edit(r, "UPDATE connections SET box=? WHERE account=?", flipped, ha);
  assert.equal(r.connections.connected("alice"), false);
  assert.equal(r.connections.provider("alice"), undefined);
  const broken = r.connections.status("alice");
  assert.equal(broken.connected, false);
  assert.equal(broken.needsKey, true);
  assert.equal(r.connections.connected("bob"), true);
  // Reconnecting repairs it.
  await r.connections.connect("alice", KEY);
  assert.equal(r.connections.connected("alice"), true);

  // Swap the two people's ciphertexts.
  const fresh = row(ha);
  edit(
    r,
    "UPDATE connections SET iv=?, box=? WHERE account=?",
    Buffer.from(b.iv as Uint8Array),
    Buffer.from(b.box as Uint8Array),
    ha,
  );
  edit(
    r,
    "UPDATE connections SET iv=?, box=? WHERE account=?",
    Buffer.from(fresh.iv as Uint8Array),
    Buffer.from(fresh.box as Uint8Array),
    hb,
  );
  assert.equal(r.connections.connected("alice"), false);
  assert.equal(r.connections.connected("bob"), false);
  assert.equal(r.connections.provider("alice"), undefined);
});

test("a changed tag, a changed iv or a truncated box all fail", async (t) => {
  const r = rig(t);
  const h = hash("alice");
  for (const sql of [
    "UPDATE connections SET tag='another' WHERE account=?",
    "UPDATE connections SET iv=zeroblob(12) WHERE account=?",
    "UPDATE connections SET box=zeroblob(3) WHERE account=?",
    "UPDATE connections SET box=x'' WHERE account=?",
  ]) {
    await r.connections.connect("alice", KEY);
    edit(r, sql, h);
    assert.equal(r.connections.connected("alice"), false, sql);
    assert.equal(r.connections.provider("alice"), undefined);
  }
});

test("a restart reopens the connection, and the wrong secret cannot read it", async (t) => {
  const r = rig(t);
  await r.connections.connect("alice", KEY);
  const tag = tagOf(r, "alice");
  r.connections.close();
  const again = new Connections(r.file, secret, r.store, r.open);
  t.after(() => again.close());
  assert.equal(again.connected("alice"), true);
  assert.equal(again.provider("alice")!.accountTag, tag);
  assert(r.opened.every((k) => k === KEY));
  again.close();
  const wrong = new Connections(
    r.file,
    randomBytes(32).toString("base64"),
    r.store,
    r.open,
  );
  t.after(() => wrong.close());
  assert.equal(wrong.connected("alice"), false);
  assert.equal(wrong.status("alice").needsKey, true);
  assert.equal(wrong.provider("alice"), undefined);
});

test("replacing a key with no Mac running starts a new binding", async (t) => {
  const r = rig(t);
  await r.connections.connect("alice", KEY);
  const old = r.connections.provider("alice")!;
  await r.connections.connect("alice", KEY_B);
  const now = r.connections.provider("alice")!;
  assert.notEqual(now, old);
  assert.notEqual(now.accountTag, old.accountTag);
  assert(
    opened(r, KEY).every((v) => v.closed === 1),
    "old client closed",
  );
  assert.deepEqual(
    opened(r, KEY_B).map((v) => v.closed),
    [1, 0],
    "check copy closed, live client open",
  );
});

test("a Mac blocks disconnect, and closed Macs do not", async (t) => {
  const r = rig(t);
  await r.connections.connect("alice", KEY);
  const tag = tagOf(r, "alice")!;
  const { task, lease } = mac(r, "alice", tag);
  assert.equal(r.connections.status("alice").macs, 1);
  assert.throws(() => r.connections.disconnect("alice"), code("MAC_RUNNING"));
  assert.equal(r.connections.connected("alice"), true);
  // Cleanup still counts: the Mac may exist.
  lease.state = "cleanup";
  r.store.save(task);
  assert.throws(() => r.connections.disconnect("alice"), code("MAC_RUNNING"));
  for (const state of ["released", "unbooked", "conflict"] as const) {
    lease.state = state;
    r.store.save(task);
    assert.equal(r.connections.status("alice").macs, 0, state);
  }
  r.connections.disconnect("alice");
  assert.equal(r.connections.connected("alice"), false);
  // Someone else's Mac, and a shared provider's lease, do not block.
  await r.connections.connect("alice", KEY);
  mac(r, "bob", "x");
  const shared = mac(r, "alice", "y");
  shared.lease.provider = "agent-computer";
  r.store.save(shared.task);
  r.connections.disconnect("alice");
});

test("replacing the key while a Mac runs needs the same Namespace account", async (t) => {
  const r = rig(t);
  await r.connections.connect("alice", KEY);
  const tag = tagOf(r, "alice")!;
  const old = r.connections.provider("alice")!;
  const { lease } = mac(r, "alice", tag);

  // A key for a different Namespace account cannot see the Mac.
  await assert.rejects(
    r.connections.connect("alice", KEY_B),
    code("MAC_RUNNING"),
  );
  assert.equal(r.connections.provider("alice"), old, "nothing changed");
  assert.equal(tagOf(r, "alice"), tag);

  // Another key that does own it: saved, and the binding is kept.
  const owner = acct(r, KEY_B);
  owner.make = (id, label) => new FakeBox(id, label, () => undefined);
  await owner.create({ name: "n", label: createLabel(lease.allocation) });
  await r.connections.connect("alice", KEY_B);
  const now = r.connections.provider("alice")!;
  assert.notEqual(now, old, "new key is in use");
  assert.equal(now.accountTag, tag, "leases stay bound");
  // The old client stays open while its Mac may still need its timers.
  assert(opened(r, KEY).some((v) => v.closed === 0));
});

const createLabel = digestLabel;
function digestLabel(allocation: string) {
  return createHash("sha256").update(allocation).digest("hex").slice(0, 32);
}

test("the old client closes once its last Mac is gone", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const r = rig(t);
  await r.connections.connect("alice", KEY);
  const tag = tagOf(r, "alice")!;
  const { task, lease } = mac(r, "alice", tag);
  const owner = acct(r, KEY_B);
  owner.make = (id, label) => new FakeBox(id, label, () => undefined);
  await owner.create({ name: "n", label: digestLabel(lease.allocation) });
  await r.connections.connect("alice", KEY_B);
  t.mock.timers.tick(30_000);
  assert(opened(r, KEY).some((v) => v.closed === 0));
  lease.state = "released";
  r.store.save(task);
  t.mock.timers.tick(30_000);
  assert(opened(r, KEY).every((v) => v.closed === 1));
});

test("a Mac booked while the key is being checked blocks the replace", async (t) => {
  const r = rig(t);
  await r.connections.connect("alice", KEY);
  const tag = tagOf(r, "alice")!;
  const a = acct(r, KEY_B);
  const find = a.find.bind(a);
  a.find = async (label) => {
    // Alice books a Mac while her new key is still being checked.
    mac(r, "alice", tag, "checking");
    return find(label);
  };
  await assert.rejects(
    r.connections.connect("alice", KEY_B),
    code("MAC_RUNNING"),
  );
  assert.equal(tagOf(r, "alice"), tag);
  assert.equal(r.connections.provider("alice")!.accountTag, tag);
  assert(opened(r, KEY).some((v) => v.closed === 0));
});

test("a Mac booked while ownership is being checked blocks the replace", async (t) => {
  const r = rig(t);
  await r.connections.connect("alice", KEY);
  const tag = tagOf(r, "alice")!;
  const first = mac(r, "alice", tag);
  const a = acct(r, KEY_B);
  a.make = (id, label) => new FakeBox(id, label, () => undefined);
  await a.create({ name: "n", label: digestLabel(first.lease.allocation) });
  const find = a.find.bind(a);
  let calls = 0;
  a.find = async (label) => {
    // The second lookup is the ownership check: a new Mac appears meanwhile.
    if (++calls === 2) mac(r, "alice", tag, "pending");
    return find(label);
  };
  await assert.rejects(
    r.connections.connect("alice", KEY_B),
    code("MAC_RUNNING"),
  );
  assert.equal(r.connections.provider("alice")!.accountTag, tag);
});

test("a Mac whose key was cancelled still blocks disconnect and replace", async (t) => {
  const r = rig(t);
  await r.connections.connect("alice", KEY);
  const tag = tagOf(r, "alice")!;
  mac(r, "alice", tag);
  edit(
    r,
    "UPDATE connections SET box=zeroblob(20) WHERE account=?",
    hash("alice"),
  );
  assert.equal(r.connections.connected("alice"), false);
  assert.throws(() => r.connections.disconnect("alice"), code("MAC_RUNNING"));
  await assert.rejects(
    r.connections.connect("alice", KEY_B),
    code("MAC_RUNNING"),
  );
});

test("provider errors from a rejected key stay typed", async (t) => {
  const r = rig(t);
  await r.connections.connect("alice", KEY);
  const p = r.connections.provider("alice")!;
  acct(r, KEY).getError = () => connectError(16);
  await assert.rejects(
    p.release!("mac:box1:" + "a".repeat(32)),
    (e) => e instanceof KeyRejected,
  );
});
