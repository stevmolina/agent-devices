import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Budget } from "../src/budget.js";
import { offline } from "../src/offline.js";
import { Registry, type Provider, type Target } from "../src/provider.js";
import {
  decide,
  preflightSummary,
  quotePrice,
  rateSchema,
  type Rate,
} from "../src/routing.js";
import { metered, withRouting } from "../src/spending.js";

const linux: Target = { os: "linux", kind: "vm", capabilities: ["files"] };
const iphone: Target = {
  os: "ios",
  kind: "simulator",
  capabilities: ["screen"],
};
const ipad: Target = { ...iphone, model: "ipad" };
const priced = (
  id: string,
  rate: Omit<Rate, "source">,
  target = linux,
): Provider => ({
  ...offline(id),
  targets: [target],
  rate: () => ({ ...rate, source: "Test rate card" }),
});

test("prices billable startup, idle, time minimum and increments before sorting", () => {
  const slow = priced("slow", {
    centsPerMinute: 4,
    minimumSeconds: 180,
    incrementSeconds: 60,
    startupSeconds: 70,
  });
  const quick = priced("quick", {
    centsPerMinute: 6,
    incrementSeconds: 30,
    startupSeconds: 5,
  });
  const registry = new Registry([slow, quick]);
  const options = { minutes: 1, idleSeconds: 30 };
  const offers = registry.plan(linux, options);
  assert.deepEqual(
    offers.map(({ provider, estimatedCents }) => [provider, estimatedCents]),
    [
      ["quick", 12],
      ["slow", 12],
    ],
  );
  assert.equal(offers[0].startupMs, 5000);
  assert.equal(
    registry.select(linux, { ...options, idleSeconds: 120 }).provider,
    "slow",
  );
  assert.equal(
    registry.select(linux, {
      ...options,
      idleSeconds: 120,
      strategy: "fastest",
    }).provider,
    "quick",
  );

  const waivesIdle = priced("waived", {
    centsPerMinute: 4,
    startupSeconds: 60,
    billStartup: false,
    billIdle: false,
  });
  assert.equal(
    new Registry([waivesIdle]).select(linux, { minutes: 1, idleSeconds: 60 })
      .estimatedCents,
    4,
  );
});

test("tie breaking is deterministic and balanced strategy uses measured startup reliability", () => {
  const a = withRouting(priced("alpha", { fixedCents: 8 }));
  const b = withRouting(priced("beta", { fixedCents: 8 }));
  for (const registry of [new Registry([a, b]), new Registry([b, a])]) {
    assert.equal(registry.select(linux).provider, "alpha");
  }
  a.observe!(linux, 1000, true);
  a.observe!(linux, 50_000, false);
  b.observe!(linux, 3000, true);
  b.observe!(linux, 5000, true);
  const registry = new Registry([b, a]);
  assert.equal(
    registry.select(linux, { strategy: "fastest" }).provider,
    "alpha",
  );
  const balanced = registry.select(linux, { strategy: "balanced" });
  assert.equal(balanced.provider, "beta");
  assert.equal(balanced.startupMs, 4000);
  assert.equal(balanced.reliability, 1);
});

test("explicit pins and policy do not trade away device, model or capability", () => {
  const iphoneOnly = priced("iphone", { fixedCents: 1 }, iphone);
  const limited = priced("limited", { fixedCents: 2 }, ipad);
  const capable = priced(
    "capable",
    { fixedCents: 4 },
    { ...ipad, capabilities: ["screen", "tap"] },
  );
  const registry = new Registry([iphoneOnly, limited, capable]);
  const requested: Target = { ...ipad, capabilities: ["tap"] };
  assert.equal(registry.select(requested).provider, "capable");
  assert.equal(
    registry.plan(requested).find((offer) => offer.provider === "iphone")
      ?.reason,
    "wrong model",
  );
  assert.throws(
    () => registry.select(requested, { expectedProvider: "limited" }),
    /ROUTE_CHANGED/,
  );
  assert.throws(
    () =>
      new Registry([iphoneOnly, capable], { "ios.simulator": "iphone" }).select(
        requested,
      ),
    /UNSUPPORTED_TARGET/,
  );
});

test("owner-private capacity and credential changes never leak to a cloud fallback", () => {
  const cloud = priced("cloud", { fixedCents: 1 });
  const local = priced("workstation", { fixedCents: 0 });
  local.privateOwner = "alice";
  local.accountTag = "new-key";
  local.availability = () => "saturated";
  const registry = new Registry([cloud, local]);
  assert.deepEqual(
    registry.plan(linux, { owner: "bob" }).map((offer) => offer.provider),
    ["cloud"],
  );
  assert.throws(
    () => registry.select(linux, { owner: "alice" }),
    /UNSUPPORTED_TARGET/,
  );
  assert.equal(
    registry.select(linux, { owner: "alice", expectedProvider: "cloud" })
      .provider,
    "cloud",
  );
  assert.throws(
    () =>
      registry.select(linux, {
        owner: "alice",
        strategy: "private-only",
        expectedProvider: "cloud",
      }),
    /ROUTE_CHANGED/,
  );
  const reuse = {
    provider: "workstation",
    target: linux,
    accountTag: "new-key",
    lease: "active-lease",
  };
  const selected = registry.select(linux, {
    owner: "alice",
    reuse,
    maxCents: 0,
  });
  assert.equal(selected.reuseLease, "active-lease");
  assert.equal(selected.reservationCents, 0);
  assert.throws(
    () =>
      registry.select(linux, {
        owner: "alice",
        reuse: { ...reuse, accountTag: "old-key" },
      }),
    /UNSUPPORTED_TARGET/,
  );
  assert.throws(
    () =>
      registry.select(linux, {
        owner: "bob",
        reuse,
        quoteId: selected.quoteId,
      }),
    /ROUTE_CHANGED/,
  );
});

test("the private adapter requires an explicit fresh booking request", () => {
  const provider = priced("private", { fixedCents: 0 });
  provider.privateOwner = "alice";
  const registry = new Registry([provider, priced("cloud", { fixedCents: 2 })]);
  assert.throws(
    () => registry.select(linux, { owner: "alice" }),
    /PRIVATE_ONLY/,
  );
  assert.equal(
    registry.select(linux, { owner: "alice", expectedProvider: "private" })
      .provider,
    "private",
  );
  assert.equal(
    registry.select(linux, { owner: "alice", strategy: "private-only" })
      .provider,
    "private",
  );
  provider.availability = () => "unavailable";
  assert.throws(
    () =>
      registry.select(linux, { owner: "alice", expectedProvider: "private" }),
    /OFFLINE/,
  );
});

test("quotes bind billing inputs, rate and provider identity without exposing credentials", () => {
  const p = priced("cloud", { fixedCents: 5 });
  p.accountTag = "credential-fingerprint";
  const registry = new Registry([p]);
  const quote = registry.select(linux, { owner: "alice" });
  assert.match(quote.quoteId, /^[0-9a-f]{64}$/);
  assert(!JSON.stringify(quote).includes(p.accountTag));
  assert.equal(
    registry.select(linux, { owner: "bob", quoteId: quote.quoteId }).quoteId,
    quote.quoteId,
  );
  assert.throws(
    () => registry.select(linux, { quoteId: quote.quoteId, minutes: 6 }),
    /ROUTE_CHANGED/,
  );
  assert.throws(
    () => registry.select(linux, { quoteId: quote.quoteId, idleSeconds: 10 }),
    /ROUTE_CHANGED/,
  );
  p.rate = () => ({ source: "Updated settings", fixedCents: 5 });
  assert.throws(
    () => registry.select(linux, { quoteId: quote.quoteId }),
    /ROUTE_CHANGED/,
  );
});

test("unknown, expired and invalid prices never become free offers", () => {
  const unknown = { ...priced("unknown", {}), rate: undefined };
  const expired = priced("expired", { fixedCents: 0, validUntil: 1 });
  const registry = new Registry([unknown, expired]);
  assert.equal(
    registry.plan(linux).find((offer) => offer.provider === "unknown")?.reason,
    "unknown price",
  );
  assert.equal(
    registry.plan(linux).find((offer) => offer.provider === "expired")?.reason,
    "stale price",
  );
  assert(registry.plan(linux).every((offer) => offer.estimatedCents === null));
  assert.throws(() => registry.select(linux), /UNKNOWN_PRICE/);
  assert.equal(
    quotePrice({ id: "limrun" }, iphone, 1, 0, Date.UTC(2027, 2, 13)).stale,
    true,
  );
  assert(!rateSchema.safeParse({ fixedCents: 0 }).success);
  assert(!rateSchema.safeParse({ source: "empty price" }).success);
  assert.equal(new Registry([offline()]).select(linux).estimatedCents, 0);
  const computerPrice = quotePrice({ id: "agent-computer" }, linux, 5);
  assert.equal(computerPrice.estimatedCents, 2);
  assert.equal(computerPrice.reservationCents, 25);
  const simulatorPrice = quotePrice(
    { id: "limrun", metrics: () => ({ startupMs: 1 }) },
    iphone,
    5,
  );
  assert.equal(simulatorPrice.startupMs, 1);
  assert.equal(simulatorPrice.reservationCents, 216);
});

test("configured model rates appear in the estimate and enforce a higher pre-create reservation", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "routing-meter-"));
  const budget = new Budget(join(dir, "budget.db"));
  t.after(() => {
    budget.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const provider = priced("limrun", { centsPerMinute: 12 }, ipad);
  delete provider.rate;
  provider.accountTag = "test";
  let dispatches = 0;
  provider.acquire = async ({ dispatch }) => {
    dispatch?.();
    dispatches++;
    return "remote";
  };
  const limrun = metered(
    withRouting(provider, {
      "limrun/ios/simulator": { centsPerMinute: 9, source: "Base rate" },
      "limrun/ios/simulator/ipad": {
        centsPerMinute: 20,
        incrementSeconds: 60,
        source: "Account rate",
      },
    }),
    budget,
  );
  const registry = new Registry([limrun]);
  const offer = registry.select(ipad, { minutes: 1, idleSeconds: 60 });
  assert.equal(offer.priceSource, "Account rate");
  assert.equal(offer.estimatedCents, 40);
  assert.equal(offer.reservationCents, 180);
  assert.throws(
    () => registry.select(ipad, { minutes: 1, idleSeconds: 60, maxCents: 179 }),
    /MAX_COST_EXCEEDED/,
  );
  await assert.rejects(
    () =>
      limrun.acquire({
        target: ipad,
        minutes: 1,
        key: "under",
        reservationCents: 72,
        dispatch() {},
      }),
    /ROUTE_CHANGED/,
  );
  assert.equal(dispatches, 0);
  await limrun.acquire({
    target: ipad,
    minutes: 1,
    key: "book",
    reservationCents: offer.reservationCents!,
    dispatch() {},
  });
  assert.equal(dispatches, 1);
  assert.equal(budget.status().daily.reservedCents, 180);
  const mac: Target = { os: "macos", kind: "vm", capabilities: ["screen"] };
  assert.equal(quotePrice(limrun, mac, 1).estimatedCents, 24);
  assert.equal(
    quotePrice(limrun, mac, 5, 0, Date.UTC(2027, 2, 22)).stale,
    true,
  );
  const target: Target = {
    ...mac,
    capabilities: ["exec", "files", "screen", "input", "install"],
  };
  const pool = new Registry([{ ...limrun, targets: [target] }]);
  const desktop = pool.select(target, { minutes: 5, maxCents: 432 });
  assert.equal(desktop.provider, "limrun");
  assert.equal(desktop.estimatedCents, 120);
  assert.equal(desktop.reservationCents, 432);
  assert.throws(
    () => pool.select(target, { minutes: 5, maxCents: 431 }),
    /MAX_COST_EXCEEDED/,
  );
  assert.equal(dispatches, 1);
});

test("planning checks reservation budget without writing, selection records denial without a charge", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "routing-denial-"));
  const budget = new Budget(join(dir, "budget.db"));
  t.after(() => {
    budget.close();
    rmSync(dir, { recursive: true, force: true });
  });
  budget.reserve("prior", 976);
  const provider = metered(
    priced("agent-computer", { fixedCents: 25 }),
    budget,
  );
  const registry = new Registry([provider]);
  assert.equal(
    registry.plan(linux, { allocation: "probe" })[0].reason,
    "shared spending limit",
  );
  const alternative = priced("fallback", { fixedCents: 30 });
  assert.equal(
    new Registry([provider, alternative]).select(linux).provider,
    "fallback",
  );
  assert.equal(budget.status().daily.denied, false);
  assert.throws(
    () => registry.select(linux, { allocation: "attempt" }),
    /SPENDING_LIMIT_REACHED/,
  );
  assert.equal(budget.status().daily.denied, true);
  assert.equal(budget.status().daily.reservedCents, 976);
  budget.reserve("still-free", 24, true);
  assert.equal(budget.status().daily.reservedCents, 976);
});

test("preflight summary names provider, duration, total, reservation, why and exclusions", () => {
  const cheap = priced("cheap", { fixedCents: 7 });
  const dear = priced("dear", { fixedCents: 25 });
  const wrong = priced("wrong", { fixedCents: 1 }, iphone);
  const registry = new Registry([dear, cheap, wrong]);
  const options = { minutes: 3 };
  const offers = registry.plan(linux, options);
  const selected = offers.find((o) => !o.reason)!;
  const summary = preflightSummary(
    offers,
    selected,
    options,
    decide(offers, selected, options),
  );
  assert.match(summary, /^Preflight: cheap \(linux vm\) for 3 minutes/);
  assert.match(
    summary,
    /estimated \$0\.070 total, \$0\.070 reservation if booked/,
  );
  assert.match(summary, /cheapest that fits/);
  assert.match(summary, /Also eligible but ranked lower: dear/);
  assert.match(summary, /Excluded: wrong — wrong OS or kind/);
  // Structured fields are untouched by building the summary.
  assert.equal(selected.provider, "cheap");
  assert.equal(selected.estimatedCents, 7);
  assert.equal(selected.reservationCents, 7);
});

test("preflight summary covers no-match, cost cap and unknown or stale prices", () => {
  const unknown = { ...priced("unknown", {}), rate: undefined };
  const expired = priced("expired", { fixedCents: 0, validUntil: 1 });
  const registry = new Registry([unknown, expired]);
  const offers = registry.plan(linux, { minutes: 2 });
  const none = preflightSummary(offers, null, { minutes: 2 });
  assert.match(none, /^No device matches for 2 minutes\./);
  assert.match(none, /unknown — unknown price/);
  assert.match(none, /expired — stale price/);
  assert.match(
    none,
    /Price unknown for .*unknown \(unknown price\).*expired \(stale price\)|Price unknown for .*expired \(stale price\).*unknown \(unknown price\)/,
  );

  const capped = new Registry([priced("dear", { fixedCents: 25 })]);
  const capOffers = capped.plan(linux, { minutes: 5, maxCents: 5 });
  const capSummary = preflightSummary(capOffers, null, {
    minutes: 5,
    maxCents: 5,
  });
  assert.match(capSummary, /No device matches for 5 minutes/);
  assert.match(capSummary, /reservation exceeds your cost limit/);

  assert.equal(
    preflightSummary([], null, {}),
    "No device matches for 5 minutes. No providers are configured for this target.",
  );
});

test("preflight summary handles an unpriced selection and reuse wording via decision", () => {
  const registry = new Registry([priced("solo", { fixedCents: 4 })]);
  const offers = registry.plan(linux, { minutes: 1 });
  const selected = offers[0];
  const unpriced = {
    ...selected,
    estimatedCents: null,
    reservationCents: null,
  };
  assert.match(
    preflightSummary([unpriced], unpriced, { minutes: 1 }, null),
    /price unknown \(no estimated total or reservation\)/,
  );
  const summary = preflightSummary(offers, selected, { minutes: 1 });
  assert.match(summary, /solo \(linux vm\) for 1 minute/);
  assert.match(
    summary,
    /estimated \$0\.040 total, \$0\.040 reservation if booked/,
  );
});
