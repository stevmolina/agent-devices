import { createHash } from "node:crypto";
import { z } from "zod";
import {
  browser,
  Fault,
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
  quoteId: string;
  reuseLease?: string;
  explanation: string;
  personal?: true;
  free?: true;
  priceSource?: string;
  startupMs?: number;
  reliability?: number;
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

function amount(rate: Rate, seconds: number) {
  const increment = rate.incrementSeconds ?? 1;
  const billedSeconds =
    Math.ceil(Math.max(seconds, rate.minimumSeconds ?? 0) / increment) *
    increment;
  return Math.ceil(
    (rate.fixedCents ?? 0) + (billedSeconds / 60) * (rate.centsPerMinute ?? 0),
  );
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
) {
  const listed = provider.rate
    ? provider.rate(target)
    : defaultRate(provider.id, target);
  const rate = rateSchema.safeParse(listed).data;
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
  };
  const unpriced = {
    rate,
    ...metrics,
    estimatedCents: null,
    reservationCents: null,
    stale: false,
  };
  if (provider.free)
    return {
      ...unpriced,
      rate: undefined,
      estimatedCents: 0,
      reservationCents: 0,
    };
  const standard = defaultRate(provider.id, target);
  if (!rate || (provider.metered && !standard)) return unpriced;
  if (rate.validUntil !== undefined && rate.validUntil <= now)
    return { ...unpriced, stale: true };

  const startup = rate.billStartup === false ? 0 : (startupMs ?? 0) / 1000;
  const idle = rate.billIdle === false ? 0 : idleSeconds;
  const seconds = minutes * 60 + startup + idle;
  if (!Number.isSafeInteger(Math.ceil(seconds + 60))) return unpriced;
  const estimatedCents = amount(rate, seconds);
  let reservationCents = estimatedCents;
  if (standard && provider.id === "limrun") {
    // Keep the standard price floor and cover rounding and two SDK retries.
    reservationCents =
      3 * Math.max(amount(standard, seconds + 60), amount(rate, seconds + 60));
  } else if (standard && provider.id === "namespace") {
    reservationCents = amount(rate, seconds + 60);
  } else if (standard && provider.id === "agent-computer") {
    reservationCents = Math.max(25, amount(rate, Math.max(seconds, 55 * 60)));
  }
  if (
    !Number.isSafeInteger(estimatedCents) ||
    !Number.isSafeInteger(reservationCents)
  )
    return unpriced;
  return { rate, ...metrics, estimatedCents, reservationCents, stale: false };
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

function rank(offer: Offer, strategy: RoutingOptions["strategy"]) {
  const cost = offer.estimatedCents ?? Infinity;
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
  return [cost, startupMs, -reliability];
}

const budgetReason = "shared spending limit";
const capReason = "reservation exceeds your cost limit";
const priceReason = "unknown price";
const stalePriceReason = "stale price";

// Why a shared offer is closed to a caller who only has their own provider,
// and the error that reports it when nothing else is left.
export const personalReasons = {
  "shared bookings are disabled": "BOOKINGS_DISABLED",
  "member action restricted": "MEMBER_ACTION_RESTRICTED",
  "shared budget unavailable": "BUDGET_UNAVAILABLE",
} as const;
const notTheTarget = new Set([
  "wrong OS or kind",
  "wrong model",
  "wrong browser",
  "wrong device",
  "missing capability",
  "private device required",
]);

const strategyDetail = {
  cheapest: "Ranks by estimated total cost.",
  fastest: "Ranks by expected startup time.",
  balanced: "Ranks by cost, startup time and successful starts.",
  "private-only": "Ranks eligible private devices by estimated total cost.",
};

export function planOffers(
  providers: Map<string, Provider>,
  requested: Target,
  route: string | undefined,
  options: RoutingOptions,
): Offer[] {
  const { minutes = 5, idleSeconds = 0, owner, strategy, reuse } = options;
  requireThat(
    Number.isSafeInteger(minutes) && minutes >= 1 && minutes <= 15,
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
    targetMatches(requested, reuse.target);
  const pinned = options.expectedProvider ?? route;
  const ownerHasPrivateTarget =
    owner !== undefined &&
    [...providers.values()].some(
      (provider) =>
        provider.privateOwner === owner &&
        provider.targets.some((target) => targetMatches(requested, target)),
    );
  const requirePrivate =
    strategy === "private-only" ||
    privateReuse ||
    (!pinned && ownerHasPrivateTarget);
  const now = Date.now();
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
      !provider.personal &&
      !provider.free;
    const remaining = closed ? undefined : provider.budgetRemainingCents?.();
    for (const target of provider.targets) {
      let reason: string | null = null;
      if (closed) reason = options.personalOnly!;
      else if (target.os !== requested.os || target.kind !== requested.kind)
        reason = "wrong OS or kind";
      else if (
        requested.browser !== undefined &&
        requested.browser !== target.browser
      )
        reason = "wrong browser";
      else if (
        requested.device !== undefined &&
        requested.device !== target.device
      )
        reason = "wrong device";
      else if (!targetMatches(requested, target)) reason = "wrong model";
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
      else if (
        options.expectedProvider &&
        provider.id !== options.expectedProvider
      )
        reason = "provider is pinned";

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
      const price = quotePrice(provider, target, minutes, idleSeconds, now);
      const estimatedCents = reused ? 0 : price.estimatedCents;
      const reservationCents = reused ? 0 : price.reservationCents;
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
            estimatedCents,
            reservationCents,
            reused ? reuse.lease : undefined,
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

      offers.push({
        provider: provider.id,
        target,
        reason,
        estimatedCents,
        reservationCents,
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
              : `Estimated ${estimatedCents}¢ for ${minutes} min, reserving ${reservationCents}¢. ${strategyDetail[strategy ?? "cheapest"]}${availability === undefined ? " Live capacity has not been checked." : " Capacity is available."}`),
      });
    }
  }
  return offers.sort((a, b) => {
    if (Boolean(a.reason) !== Boolean(b.reason)) return a.reason ? 1 : -1;
    if (Boolean(a.reuseLease) !== Boolean(b.reuseLease))
      return a.reuseLease ? -1 : 1;
    const aRank = rank(a, strategy);
    const bRank = rank(b, strategy);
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
  });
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
