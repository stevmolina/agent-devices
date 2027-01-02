import { planProvider } from "./plan.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  MAX_MINUTES,
  OWN_MAC_MINUTES,
  browser,
  Fault,
  mismatch,
  normalizedModel,
  requireThat,
  targetMatches,
  type Provider,
  type Target,
} from "./provider.js";

export const routingStrategies = [
  "cheapest",
  "fastest",
  "balanced",
  "private-only",
] as const;

export const rateSchema = z
  .strictObject({
    source: z.string().trim().min(1).max(256),
    centsPerMinute: z.number().nonnegative().optional(),
    fixedCents: z.number().nonnegative().optional(),
    minimumSeconds: z.int().nonnegative().optional(),
    incrementSeconds: z.int().positive().optional(),
    startupSeconds: z.number().nonnegative().optional(),
    billStartup: z.boolean().optional(),
    billIdle: z.boolean().optional(),
    validUntil: z.int().positive().optional(),
  })
  .refine(
    (rate) =>
      rate.fixedCents !== undefined || rate.centsPerMinute !== undefined,
  );

export type Rate = z.infer<typeof rateSchema>;
export type RoutingOptions = {
  owner?: string;
  // The signed-in person, for providers that only some may use.
  actor?: string;
  minutes?: number;
  strategy?: (typeof routingStrategies)[number];
  expectedProvider?: string;
  maxCents?: number;
  idleSeconds?: number;
  quoteId?: string;
  reuse?: {
    provider: string;
    target: Target;
    accountTag?: string;
    privateOwner?: string;
    lease: string;
  };
  allocation?: string;
  // The working time the caller expects, and the median from history.
  expectedSeconds?: number;
  typicalSeconds?: number;
  // Providers that refused this booking.
  exclude?: string[];
  // Only the caller's own connected provider may be used. The text is the
  // reason shown on every other offer.
  personalOnly?: string;
};
export type Offer = {
  provider: string;
  target: Target;
  reason: string | null;
  estimatedCents: number | null;
  reservationCents: number | null;
  // Fractional cents for the expected working time, not the whole booking.
  expectedCents: number | null;
  quoteId: string;
  reuseLease?: string;
  explanation: string;
  personal?: true;
  free?: true;
  priceSource?: string;
  startupMs?: number;
  reliability?: number;
};

// Why one offer was chosen, for agents and Studio. Cents here may be
// fractional. Never holds rates, credentials or another tenant's offers.
export type Decision = {
  provider: string;
  kind: "new" | "reuse";
  strategy: (typeof routingStrategies)[number];
  // One plain sentence.
  summary: string;
  // Expected extra cost of this task, and the most that is reserved for it.
  expectedCents: number;
  reservationCents: number;
  // The working time every offer was priced for.
  basis: { seconds: number; source: "caller" | "history" | "booked" };
  // Against the cheapest other offer that could also have run the task.
  // Negative when a faster or pinned choice costs more.
  savings: { cents: number; percent: number; versus: string } | null;
  alternatives: {
    provider: string;
    kind: string;
    expectedCents: number | null;
    reservationCents: number | null;
    // Why it was not usable. Null means it was usable but ranked lower.
    reason: string | null;
  }[];
  // Providers that refused before creating anything, oldest first.
  failedOver?: { provider: string; error: string }[];
};

export function rateKey(provider: string, target: Target) {
  return `${provider}/${target.os}/${target.kind}`;
}

const limrunRates: Record<string, number> = {
  "limrun/ios/simulator": 12,
  "limrun/macos/sandbox": 12,
  "limrun/android/emulator": 6,
};
const defaultRateExpiry = Date.UTC(2027, 2, 13);

export function defaultRate(
  provider: string,
  target: Target,
): Rate | undefined {
  const key = rateKey(provider, target);
  if (key === "agent-computer/linux/vm") {
    return {
      centsPerMinute: 0.384,
      source: "E2B standard compute rate proxy, verified 2026-12-13",
      validUntil: defaultRateExpiry,
    };
  }
  if (key === "instabox/linux/vm" || key === "instabox/android/container") {
    // 4 vCPU at $0.004 and 8 GiB at $0.00225 an hour, billed by the second.
    return {
      centsPerMinute: 3.4 / 60,
      // Linux starting time is free. The machine runs while Android boots.
      ...(target.os === "android"
        ? { startupSeconds: 20, billStartup: true }
        : { billStartup: false }),
      source: "InstaBox list price, verified 2026-12-22",
      validUntil: Date.UTC(2027, 2, 22),
    };
  }
  if (key === "namespace/macos/vm") {
    // An estimate of the person's own bill, so it has no expiry.
    return {
      centsPerMinute: 6,
      incrementSeconds: 60,
      billStartup: true,
      startupSeconds: 60,
      // The Mac is deleted at the booked time, so idle time adds nothing.
      billIdle: false,
      source: "Namespace macOS M list price, verified 2026-12-21",
    };
  }
  if (key === "limrun/macos/vm") {
    // Usage analytics: 4 credits/runtime minute on Mac, 1 on Android.
    // Trial overage is billed per credit. Ignore promotional balances.
    return {
      centsPerMinute: 4 * 6,
      incrementSeconds: 60,
      billStartup: false,
      source:
        "Limrun trial estimate, 4 credits/min at $0.06/credit, 2026-12-22",
      validUntil: Date.UTC(2027, 2, 22),
    };
  }
  if (key === "run-cloud/ios/simulator" || key === "run-cloud/android/emulator")
    // Billed per second from create to release. Starting takes about 2 seconds.
    return {
      centsPerMinute: 2,
      startupSeconds: 2,
      source: "Run Cloud list price, verified 2027-01-02",
      validUntil: Date.UTC(2027, 3, 2),
    };
  const centsPerMinute = limrunRates[key];
  if (centsPerMinute !== undefined) {
    return {
      centsPerMinute,
      incrementSeconds: 60,
      billStartup: false,
      source: "Limrun trial overage, verified 2026-12-13",
      validUntil: defaultRateExpiry,
    };
  }
}

function exact(rate: Rate, seconds: number) {
  const increment = rate.incrementSeconds ?? 1;
  const billedSeconds =
    Math.ceil(Math.max(seconds, rate.minimumSeconds ?? 0) / increment) *
    increment;
  return (
    (rate.fixedCents ?? 0) + (billedSeconds / 60) * (rate.centsPerMinute ?? 0)
  );
}

function amount(rate: Rate, seconds: number) {
  return Math.ceil(exact(rate, seconds));
}

function fraction(cents: number) {
  return Math.round(cents * 10_000) / 10_000;
}

export function listedRate(
  provider: Pick<Provider, "id" | "rate">,
  target: Target,
) {
  return rateSchema.safeParse(
    provider.rate ? provider.rate(target) : defaultRate(provider.id, target),
  ).data;
}

// A finished lease: the real time used, at the rate it was booked with.
export function measuredPrice(
  rate: Rate,
  usedSeconds: number,
  startupSeconds: number,
  listed: boolean,
) {
  const startup = rate.billStartup === false ? 0 : startupSeconds;
  const cents = exact(rate, usedSeconds + startup);
  // Members see this too, and fractions would give away a negotiated rate.
  return listed ? fraction(cents) : Math.ceil(cents);
}

function nonnegative(value: number | undefined) {
  return value !== undefined && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

export function quotePrice(
  provider: Pick<Provider, "id" | "rate" | "metrics" | "metered" | "free">,
  target: Target,
  minutes: number,
  idleSeconds = 0,
  now = Date.now(),
  workSeconds = minutes * 60,
) {
  const rate = listedRate(provider, target);
  const observed = provider.metrics?.(target);
  const startupMs =
    nonnegative(observed?.startupMs) ??
    (rate?.startupSeconds === undefined
      ? undefined
      : rate.startupSeconds * 1000);
  const reliability = nonnegative(observed?.reliability);
  const metrics = {
    startupMs,
    reliability:
      reliability !== undefined && reliability <= 1 ? reliability : undefined,
    runs: nonnegative(observed?.runs),
  };
  const unpriced = {
    rate,
    ...metrics,
    estimatedCents: null,
    reservationCents: null,
    expectedCents: null,
    quoted: [null, null],
    stale: false,
  };
  if (provider.free)
    return {
      ...unpriced,
      rate: undefined,
      estimatedCents: 0,
      reservationCents: 0,
      expectedCents: 0,
      quoted: [0, 0],
    };
  const standard = defaultRate(provider.id, target);
  if (!rate || (provider.metered && !standard)) return unpriced;
  if (rate.validUntil !== undefined && rate.validUntil <= now)
    return { ...unpriced, stale: true };

  const idle = rate.billIdle === false ? 0 : idleSeconds;
  const startupSeconds = (ms: number | undefined) =>
    rate.billStartup === false ? 0 : (ms ?? 0) / 1000;
  // The whole booking, with the given startup time.
  const booking = (startup: number) => {
    const seconds = minutes * 60 + startup + idle;
    if (!Number.isSafeInteger(Math.ceil(seconds + 300))) return;
    const estimatedCents = amount(rate, seconds);
    let reservationCents = estimatedCents;
    if (standard && provider.id === "limrun") {
      // Keep the standard price floor and cover rounding and two SDK retries.
      reservationCents =
        3 *
        Math.max(amount(standard, seconds + 60), amount(rate, seconds + 60));
    } else if (standard && provider.id === "run-cloud") {
      // It deletes itself at the booked time. One create, never repeated.
      reservationCents = Math.max(1, amount(rate, seconds + 60));
    } else if (standard && provider.id === "namespace") {
      reservationCents = amount(rate, seconds + 60);
    } else if (standard && provider.id === "agent-computer") {
      reservationCents = Math.max(25, amount(rate, Math.max(seconds, 55 * 60)));
    } else if (standard && provider.id === "instabox") {
      // Five minutes until it deletes itself. The floor also covers one paid
      // extra start and some traffic.
      reservationCents = Math.max(10, amount(rate, seconds + 300));
    }
    if (
      !Number.isSafeInteger(estimatedCents) ||
      !Number.isSafeInteger(reservationCents)
    )
      return;
    return { estimatedCents, reservationCents };
  };
  const booked = booking(startupSeconds(startupMs));
  // A quote binds what is really reserved. Its estimate uses the listed startup
  // time, so new history alone does not make it stale.
  const listed = booking(startupSeconds((rate.startupSeconds ?? 0) * 1000));
  if (!booked || !listed) return unpriced;
  return {
    rate,
    ...metrics,
    ...booked,
    expectedCents: fraction(
      exact(rate, workSeconds + startupSeconds(startupMs) + idle),
    ),
    quoted: [listed.estimatedCents, booked.reservationCents],
    stale: false,
  };
}

// The working time every offer is priced for, capped at the booking.
export function workingTime({
  minutes = 5,
  expectedSeconds,
  typicalSeconds,
}: RoutingOptions): Decision["basis"] {
  const booked = minutes * 60;
  if (expectedSeconds !== undefined)
    return { seconds: Math.min(expectedSeconds, booked), source: "caller" };
  if (typicalSeconds !== undefined)
    return { seconds: Math.min(typicalSeconds, booked), source: "history" };
  return { seconds: booked, source: "booked" };
}

function targetIdentity(target: Target) {
  return [
    target.os,
    target.kind,
    normalizedModel(target),
    [...new Set(target.capabilities)].sort(),
    // Only when named, so older quotes keep their identity.
    ...(target.browser || target.device
      ? [target.browser ?? null, target.device ?? null]
      : []),
  ];
}

function browserRank(target: Target) {
  return target.browser ? browser.options.indexOf(target.browser) : 0;
}

function compare(x: string, y: string) {
  return x < y ? -1 : x > y ? 1 : 0;
}

// How often it starts, leaning on "usually works" until there is real data,
// and whether most of its recent starts failed.
type Starts = { rate: number; unreliable: boolean };

function starts(reliability?: number, runs?: number): Starts {
  if (runs === undefined || reliability === undefined)
    return {
      rate: Math.max(reliability ?? 0.9, 0.01),
      unreliable: false,
    };
  return {
    rate: (reliability * runs + 9) / (runs + 10),
    unreliable: runs >= 3 && reliability < 0.5,
  };
}

function rank(
  offer: Offer,
  strategy: RoutingOptions["strategy"],
  history: Starts,
) {
  const cost = offer.expectedCents ?? Infinity;
  const startupMs = offer.startupMs ?? Infinity;
  const reliability = offer.reliability ?? 0;
  if (strategy === "fastest") return [startupMs, cost, -reliability];
  if (strategy === "balanced") {
    // One cent per 30 seconds of startup, plus the estimated cost at risk of a failed start.
    return [
      cost * (2 - (offer.reliability ?? 0.5)) +
        (offer.startupMs ?? 30_000) / 30_000,
      cost,
      startupMs,
    ];
  }
  return [
    Number(history.unreliable),
    cost / history.rate,
    startupMs,
    -reliability,
  ];
}

const budgetReason = "shared spending limit";
const capReason = "reservation exceeds your cost limit";
const durationReason = "booking is too long for this provider";
const priceReason = "unknown price";
const stalePriceReason = "stale price";

// Why a shared offer is closed to a caller who only has their own provider,
// and the error that reports it when nothing else is left.
export const personalReasons = {
  "shared bookings are disabled": "BOOKINGS_DISABLED",
  "member action restricted": "MEMBER_ACTION_RESTRICTED",
  "shared budget unavailable": "BUDGET_UNAVAILABLE",
  "paid devices are for the owner": "PAID_DEVICES_RESTRICTED",
  "your plan covers phones only": "PLAN_COVERS_PHONES",
} as const;
// The same gate for someone with a plan. It opens one provider only.
export const planReason = "your plan covers phones only";
export const opensWith = (reason: string | undefined, provider: string) =>
  reason === planReason && provider === planProvider;
const notTheTarget = new Set([
  "wrong OS or kind",
  "wrong model",
  "wrong browser",
  "wrong device",
  "missing capability",
  "private device required",
  "app needs not declared",
  "app needs Google Play services",
  "app has no build for this processor",
]);
const androidReasons = new Set([
  "app needs not declared",
  "app needs Google Play services",
  "app has no build for this processor",
]);
export const unreliableNote = " Most of its recent starts failed.";
const needsHint =
  "Declare android.nativeAbis and android.playServices to consider it.";

const strategyDetail = {
  cheapest: "Ranks by expected cost per successful start.",
  fastest: "Ranks by expected startup time.",
  balanced: "Ranks by cost, startup time and successful starts.",
  "private-only":
    "Ranks eligible private devices by expected cost per successful start.",
};

export function planOffers(
  providers: Map<string, Provider>,
  requested: Target,
  route: string | undefined,
  options: RoutingOptions,
): Offer[] {
  const { minutes = 5, idleSeconds = 0, owner, strategy, reuse } = options;
  requireThat(
    Number.isSafeInteger(minutes) && minutes >= 1 && minutes <= OWN_MAC_MINUTES,
    "INVALID_DURATION",
  );
  requireThat(
    Number.isSafeInteger(idleSeconds) && idleSeconds >= 0,
    "INVALID_IDLE_DURATION",
  );
  requireThat(
    options.maxCents === undefined ||
      (Number.isSafeInteger(options.maxCents) && options.maxCents >= 0),
    "INVALID_COST_LIMIT",
  );
  const reuseProvider = reuse && providers.get(reuse.provider);
  const privateReuse =
    reuseProvider?.privateOwner !== undefined &&
    reuse &&
    !mismatch(requested, reuse.target);
  const pinned = options.expectedProvider ?? route;
  const ownerHasPrivateTarget =
    owner !== undefined &&
    [...providers.values()].some(
      (provider) =>
        provider.privateOwner === owner &&
        provider.targets.some((target) => !mismatch(requested, target)),
    );
  const requirePrivate =
    strategy === "private-only" ||
    privateReuse ||
    (!pinned && ownerHasPrivateTarget);
  const now = Date.now();
  const work = workingTime(options).seconds;
  const offers: Offer[] = [];
  for (const provider of providers.values()) {
    // Other tenants must not learn which private routes or models are configured.
    if (provider.id === "private" && !provider.privateOwner) continue;
    if (provider.privateOwner !== undefined && provider.privateOwner !== owner)
      continue;
    if (
      provider.allows &&
      !(options.actor !== undefined && provider.allows(options.actor))
    )
      continue;
    // Closed offers never read the shared budget, so a broken budget cannot
    // stop a booking on the person's own account.
    const closed =
      options.personalOnly !== undefined &&
      !opensWith(options.personalOnly, provider.id) &&
      !provider.personal &&
      !provider.free;
    const remaining = closed ? undefined : provider.budgetRemainingCents?.();
    for (const target of provider.targets) {
      let reason: string | null = null;
      const unfit = mismatch(requested, target);
      if (closed) reason = options.personalOnly!;
      else if (
        unfit === "wrong OS or kind" ||
        unfit === "wrong browser" ||
        unfit === "wrong device" ||
        unfit === "wrong model"
      )
        reason = unfit;
      else if (options.exclude?.includes(provider.id))
        reason = "refused this booking";
      else if (route && provider.id !== route && !provider.personal)
        reason = "disabled by route";
      else if (
        requested.capabilities.some(
          (capability) => !target.capabilities.includes(capability),
        )
      )
        reason = "missing capability";
      else if (requirePrivate && provider.privateOwner === undefined)
        reason = "private device required";
      else if (unfit) reason = unfit;
      else if (
        options.expectedProvider &&
        provider.id !== options.expectedProvider
      )
        reason = "provider is pinned";
      else if (minutes > (provider.maxMinutes ?? MAX_MINUTES))
        reason = durationReason;

      const reused =
        !reason &&
        reuse &&
        reuse.provider === provider.id &&
        provider.accountTag === reuse.accountTag &&
        (reuse.privateOwner === undefined ||
          reuse.privateOwner === provider.privateOwner) &&
        targetMatches(reuse.target, target) &&
        requested.capabilities.every((capability) =>
          reuse.target.capabilities.includes(capability),
        );
      if (
        !reason &&
        provider.id === "private" &&
        !reused &&
        options.expectedProvider !== "private" &&
        strategy !== "private-only"
      ) {
        reason = "private device requires explicit selection";
      }
      const availability = !reason
        ? provider.availability?.(target, options.allocation)
        : undefined;
      const price = quotePrice(
        provider,
        target,
        minutes,
        idleSeconds,
        now,
        work,
      );
      const estimatedCents = reused ? 0 : price.estimatedCents;
      const reservationCents = reused ? 0 : price.reservationCents;
      const android = requested.android;
      // Added only when given, so other quotes stay what they were.
      const declared =
        android || options.expectedSeconds !== undefined
          ? [
              android && [
                [...new Set(android.nativeAbis)].sort(),
                android.playServices,
              ],
              options.expectedSeconds,
            ]
          : [];
      const quoteId = createHash("sha256")
        .update(
          JSON.stringify([
            provider.id,
            provider.accountTag,
            provider.privateOwner,
            provider.privateOwner !== undefined || reused ? owner : undefined,
            targetIdentity(requested),
            targetIdentity(target),
            minutes,
            idleSeconds,
            price.rate,
            ...(reused ? [0, 0] : price.quoted),
            reused ? reuse.lease : undefined,
            ...declared,
          ]),
        )
        .digest("hex");

      if (!reason) {
        if (options.quoteId && quoteId !== options.quoteId)
          reason = "quote is pinned";
        else if (availability === "unavailable")
          reason = "provider is unavailable";
        else if (availability === "unknown" && !reused)
          reason = "provider availability is unknown";
        else if (availability === "saturated" && !reused)
          reason = "provider is at capacity";
        else if (reservationCents === null)
          reason = price.stale ? stalePriceReason : priceReason;
        else if (
          options.maxCents !== undefined &&
          reservationCents > options.maxCents
        )
          reason = capReason;
        else if (
          remaining !== undefined &&
          reservationCents > 0 &&
          reservationCents > remaining
        )
          reason = budgetReason;
      }

      const past = starts(price.reliability, price.runs);
      const offer: Offer = {
        provider: provider.id,
        target,
        reason,
        estimatedCents,
        reservationCents,
        expectedCents: reused ? 0 : price.expectedCents,
        quoteId,
        ...(provider.personal ? { personal: true as const } : {}),
        ...(provider.free ? { free: true as const } : {}),
        ...(reused
          ? { reuseLease: reuse.lease, startupMs: 0 }
          : price.startupMs !== undefined
            ? { startupMs: price.startupMs }
            : {}),
        ...(price.reliability !== undefined
          ? { reliability: price.reliability }
          : {}),
        ...(price.rate ? { priceSource: price.rate.source } : {}),
        explanation:
          reason ??
          (reused
            ? "Reuse the existing device with no additional reservation."
            : provider.free
              ? "Free. Nothing is charged."
              : `Estimated ${estimatedCents}¢ for ${minutes} min, reserving ${reservationCents}¢. ${strategyDetail[strategy ?? "cheapest"]}${availability === undefined ? " Live capacity has not been checked." : " Capacity is available."}${past.unreliable ? unreliableNote : ""}`),
      };
      startsOf.set(offer, past);
      offers.push(offer);
    }
  }
  const cheapest = Math.min(
    ...offers.filter((o) => !o.reason).map((o) => o.expectedCents ?? Infinity),
  );
  for (const offer of offers)
    if (
      offer.reason === "app needs not declared" &&
      (offer.expectedCents ?? Infinity) < cheapest
    )
      offer.explanation = `${offer.reason}. ${needsHint}`;
  return offers.sort((a, b) => compareOffers(a, b, strategy));
}

const startsOf = new WeakMap<Offer, Starts>();

// The one ranking. device_start uses it too, across different kinds of device.
export function compareOffers(
  a: Offer,
  b: Offer,
  strategy?: RoutingOptions["strategy"],
): number {
  if (Boolean(a.reason) !== Boolean(b.reason)) return a.reason ? 1 : -1;
  if (Boolean(a.reuseLease) !== Boolean(b.reuseLease))
    return a.reuseLease ? -1 : 1;
  // A free device comes before a paid one, however often either one starts.
  if (Boolean(a.free) !== Boolean(b.free)) return a.free ? -1 : 1;
  const aRank = rank(a, strategy, startsOf.get(a) ?? starts());
  const bRank = rank(b, strategy, startsOf.get(b) ?? starts());
  for (const [index, value] of aRank.entries()) {
    if (value !== bRank[index]) return value < bRank[index] ? -1 : 1;
  }
  return (
    compare(a.provider, b.provider) ||
    // Chromium first.
    browserRank(a.target) - browserRank(b.target) ||
    compare(
      JSON.stringify(targetIdentity(a.target)),
      JSON.stringify(targetIdentity(b.target)),
    )
  );
}

export function selectOffer(
  providers: Map<string, Provider>,
  offers: Offer[],
  options: RoutingOptions,
): Offer {
  const match = offers.find((offer) => !offer.reason);
  if (match) return match;
  const blocked = offers.find((offer) => offer.reason === budgetReason);
  if (blocked) {
    if (options.allocation)
      providers
        .get(blocked.provider)
        ?.noteBudgetDenial?.(options.allocation, blocked.reservationCents!);
    throw new Fault("SPENDING_LIMIT_REACHED");
  }
  if (offers.some((offer) => offer.reason === capReason))
    throw new Fault("MAX_COST_EXCEEDED");
  if (offers.some((offer) => offer.reason === durationReason))
    throw new Fault("INVALID_DURATION");
  const closedBy = options.personalOnly as keyof typeof personalReasons;
  if (
    Object.hasOwn(personalReasons, closedBy) &&
    // An own offer that fits the request but failed for another reason
    // (a changed quote, say) is reported by the generic codes below.
    !offers.some(
      (offer) =>
        (offer.personal || offer.free) &&
        offer.reason &&
        !notTheTarget.has(offer.reason),
    )
  )
    throw new Fault(personalReasons[closedBy]);
  if (
    offers.some(
      (o) => o.reason === "private device requires explicit selection",
    )
  )
    throw new Fault("PRIVATE_ONLY");
  if (
    options.expectedProvider === "private" &&
    offers.some(
      (o) => o.provider === "private" && o.reason === "provider is unavailable",
    )
  )
    throw new Fault("OFFLINE");
  if (options.quoteId || options.expectedProvider)
    throw new Fault("ROUTE_CHANGED");
  if (
    offers.some(
      (offer) =>
        offer.reason === priceReason || offer.reason === stalePriceReason,
    )
  )
    throw new Fault("UNKNOWN_PRICE");
  throw new Fault("UNSUPPORTED_TARGET");
}

// What a member may see of an offer that is not on their own account.
export function masked(offer: Offer): Offer {
  if (offer.personal) return offer;
  const { priceSource, startupMs, reliability, ...shown } = offer;
  const listed =
    priceSource === defaultRate(offer.provider, offer.target)?.source;
  return {
    ...shown,
    // Fractions of a cent would give away a negotiated rate.
    expectedCents:
      listed || shown.expectedCents === null
        ? shown.expectedCents
        : Math.ceil(shown.expectedCents),
    explanation: shown.explanation.replace(unreliableNote, ""),
  };
}

const names: Record<string, string> = {
  "shiply-linux": "Shiply Linux",
  instabox: "InstaBox",
  limrun: "Limrun",
  "run-cloud": "Run Cloud",
  "agent-computer": "Agent Computer",
  namespace: "Namespace",
};
const nameOf = (id: string) => (Object.hasOwn(names, id) ? names[id] : id);

function dollars(cents: number) {
  const value = Math.abs(cents) / 100;
  if (value === 0) return "$0";
  return "$" + value.toFixed(value >= 0.1 ? 2 : value >= 0.001 ? 3 : 5);
}

function duration(seconds: number) {
  if (seconds % 60) return `${seconds} seconds`;
  return seconds === 60 ? "1 minute" : `${seconds / 60} minutes`;
}

function sameOffer(a: Offer, b: Offer) {
  return (
    a.provider === b.provider &&
    JSON.stringify(targetIdentity(a.target)) ===
      JSON.stringify(targetIdentity(b.target))
  );
}

// Why this offer, in numbers and one sentence. Give it only offers the caller
// may see: it says nothing that is not in them.
export function decide(
  offers: Offer[],
  selected: Offer | null | undefined,
  options: RoutingOptions,
): Decision | null {
  if (
    !selected ||
    selected.expectedCents === null ||
    selected.reservationCents === null
  )
    return null;
  const cost = selected.expectedCents;
  const reuse = selected.reuseLease !== undefined;
  const others = offers.filter((offer) => !sameOffer(offer, selected));
  const usable = others
    .filter(
      (offer) =>
        !offer.reason && !offer.reuseLease && offer.expectedCents !== null,
    )
    .sort((a, b) => a.expectedCents! - b.expectedCents!);
  const another = (offer: Offer) =>
    reuse || offer.provider !== selected.provider;
  // Only the cost limit rules these out, so they still show what was saved.
  const overCap = others
    .filter(
      (offer) => offer.reason === capReason && offer.expectedCents !== null,
    )
    .sort((a, b) => a.expectedCents! - b.expectedCents!);
  const other =
    usable.find(another) ??
    overCap.find((offer) => another(offer) && offer.expectedCents! >= cost);
  const savings = other
    ? {
        cents: fraction(other.expectedCents! - cost),
        percent: other.expectedCents
          ? Math.round((1 - cost / other.expectedCents) * 100)
          : 0,
        versus: other.provider,
      }
    : null;

  const name = nameOf(selected.provider);
  const price = `about ${dollars(cost)} for ${duration(workingTime(options).seconds)}`;
  const against =
    savings && other
      ? savings.cents === 0
        ? `, the same as ${nameOf(other.provider)}`
        : `, ${dollars(savings.cents)} ${savings.cents > 0 ? "less" : "more"} than ${nameOf(other.provider)} (${Math.abs(savings.percent)}%)`
      : "";
  const pinned =
    options.expectedProvider !== undefined ||
    offers.some((offer) => offer.reason === "disabled by route");
  let summary: string;
  if (reuse)
    summary = `Reusing the running ${name} device costs nothing extra${
      savings && other && savings.cents > 0
        ? `, ${dollars(savings.cents)} less than a new ${nameOf(other.provider)} device`
        : ""
    }.`;
  // A pin on what would have won anyway needs no mention.
  else if (
    pinned &&
    (!other ||
      other.expectedCents! < cost ||
      options.strategy === "fastest" ||
      options.strategy === "balanced")
  )
    summary = `${name} was used because it is pinned: ${price}${against}.`;
  else if (!other)
    summary = overCap.some(another)
      ? `${name} is the only provider within the cost limit: ${price}.`
      : `${name} is the only provider that can run this task now: ${price}.`;
  else if (options.strategy === "fastest")
    summary = `${name} was chosen as the fastest to start: ${price}${against}.`;
  else if (options.strategy === "balanced")
    summary = `${name} was chosen as the best balance of cost and startup time: ${price}${against}.`;
  else if (other.expectedCents! >= cost)
    summary = `${name} is the cheapest ${
      options.strategy === "private-only" ? "private device " : ""
    }that fits: ${price}${against}.`;
  else if (other.explanation.includes(unreliableNote))
    summary = `${name} was chosen: ${price}. ${nameOf(other.provider)} is cheaper, but most of its recent starts failed.`;
  else if (other.reliability !== undefined)
    summary = `${name} was chosen: ${price}. ${nameOf(other.provider)} is cheaper per try, but fails to start more often.`;
  else summary = `${name} ranks first for this task: ${price}.`;

  const blocked = others.filter(
    (offer) =>
      offer.reason &&
      (!notTheTarget.has(offer.reason) || androidReasons.has(offer.reason)),
  );
  return {
    provider: selected.provider,
    kind: reuse ? "reuse" : "new",
    strategy: options.strategy ?? "cheapest",
    summary,
    expectedCents: cost,
    reservationCents: selected.reservationCents,
    basis: workingTime(options),
    savings,
    alternatives: [...usable, ...blocked].slice(0, 8).map((offer) => ({
      provider: offer.provider,
      kind: offer.target.kind,
      expectedCents: offer.expectedCents,
      reservationCents: offer.reservationCents,
      reason: offer.reason,
    })),
  };
}

function excludedList(offers: Offer[], limit = 4) {
  const seen = new Set<string>();
  const items: string[] = [];
  for (const offer of offers) {
    if (!offer.reason) continue;
    const key = `${offer.provider}\0${offer.reason}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(`${nameOf(offer.provider)} — ${offer.reason}`);
  }
  if (!items.length) return "";
  const shown = items.slice(0, limit).join("; ");
  return items.length > limit
    ? `${shown}; +${items.length - limit} more`
    : shown;
}

function unknownList(offers: Offer[]) {
  const names = [
    ...new Set(
      offers
        .filter(
          (offer) =>
            offer.reason === priceReason || offer.reason === stalePriceReason,
        )
        .map((offer) => `${nameOf(offer.provider)} (${offer.reason})`),
    ),
  ];
  return names.join(", ");
}

// One concise human-readable preflight for CLI and MCP. It only restates
// offers the caller may already see, so it carries no new price or tenant
// detail. Structured offers, selected and decision stay unchanged.
export function preflightSummary(
  offers: Offer[],
  selected: Offer | null | undefined,
  options: RoutingOptions,
  decision?: Decision | null,
): string {
  const minutes = options.minutes ?? 5;
  const span = duration(minutes * 60);
  const excluded = excludedList(
    selected ? offers.filter((offer) => !sameOffer(offer, selected)) : offers,
  );
  const unknown = unknownList(offers);
  if (!selected) {
    const parts = [`No device matches for ${span}.`];
    if (!offers.length)
      parts.push("No providers are configured for this target.");
    else if (excluded) parts.push(`Excluded: ${excluded}.`);
    if (unknown)
      parts.push(
        `Price unknown for ${unknown}: a current rate is needed before booking.`,
      );
    else if (
      options.maxCents !== undefined &&
      offers.some((offer) => offer.reason === capReason)
    )
      parts.push(
        `At least one reservation exceeds your ${dollars(options.maxCents)} limit.`,
      );
    return parts.join(" ");
  }
  const name = nameOf(selected.provider);
  const target = `${selected.target.os} ${selected.target.kind}`;
  const cost =
    selected.estimatedCents === null || selected.reservationCents === null
      ? "price unknown (no estimated total or reservation)"
      : `estimated ${dollars(selected.estimatedCents)} total, ${dollars(selected.reservationCents)} reservation if booked`;
  const why =
    decision?.summary ??
    decide(offers, selected, options)?.summary ??
    (selected.reuseLease
      ? `Reusing the running ${name} device costs nothing extra.`
      : `${name} ranks first for this task.`);
  const parts = [`Preflight: ${name} (${target}) for ${span} — ${cost}.`, why];
  const lower = offers.filter(
    (offer) =>
      !sameOffer(offer, selected) && !offer.reason && !offer.reuseLease,
  );
  if (lower.length)
    parts.push(
      `Also eligible but ranked lower: ${lower
        .slice(0, 3)
        .map((offer) => nameOf(offer.provider))
        .join(", ")}.`,
    );
  if (excluded) parts.push(`Excluded: ${excluded}.`);
  if (unknown) parts.push(`Price unknown for ${unknown}.`);
  return parts.join(" ");
}
