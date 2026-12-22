import type { Decision } from "./routing.js";

// How Shiply knew a refusal left nothing behind. Only these proofs ever
// allow a switch: the provider confirmed it created nothing, or the
// failure happened before a create was dispatched.
export type RefusalSafety = "not_created" | "preflight" | "proven_no_creation";

export type ProviderRefusal = {
  provider: string;
  // A short code only, never a raw provider message.
  error: string;
  safety: RefusalSafety;
  safetyReason: string;
  // Whether a create reached the provider. Only known at booking time.
  dispatched?: boolean;
  // The reservation quoted for that attempt, when it was priced.
  reservationCents: number | null;
};

export type FailoverRecovery = {
  refused: ProviderRefusal[];
  tookOver: string;
  tookOverReservationCents: number | null;
  // Sum of the refused reservations. Null when any refused price is
  // unknown, so a partial sum is never shown as the whole impact.
  refusedReservationCents: number | null;
  summary: string;
};

const safetyReasons: Record<RefusalSafety, string> = {
  not_created:
    "The provider confirmed it created nothing, so switching could not duplicate a device.",
  preflight:
    "It failed before a create was dispatched, so no device could have been created.",
  proven_no_creation:
    "Shiply only switches after proof that nothing was created, so switching could not duplicate a device.",
};

const providerId = /^[a-z0-9][a-z0-9-]{0,63}$/i;
const errorCode = /^[A-Z][A-Z0-9_]{1,63}$/;

function safeProvider(id: unknown): string {
  return typeof id === "string" && providerId.test(id) ? id : "unknown";
}

function safeCents(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

// Raw provider errors can carry account detail, so only a bare code is
// ever shown. Anything else becomes a generic code for its safety proof.
export function sanitizeRefusalError(
  error: unknown,
  safety: RefusalSafety = "proven_no_creation",
): string {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  if (errorCode.test(message)) return message;
  return safety === "preflight" ? "PREFLIGHT_FAILED" : "PROVIDER_REFUSED";
}

export function refusalSafetyReason(safety: RefusalSafety): string {
  return safetyReasons[safety];
}

export type RefusalInput = {
  provider: unknown;
  error: unknown;
  safety?: RefusalSafety;
  dispatched?: boolean;
  reservationCents?: unknown;
};

function toRefusal(input: RefusalInput): ProviderRefusal {
  const safety = input.safety ?? "proven_no_creation";
  return {
    provider: safeProvider(input.provider),
    error: sanitizeRefusalError(input.error, safety),
    safety,
    safetyReason: safetyReasons[safety],
    ...(typeof input.dispatched === "boolean"
      ? { dispatched: input.dispatched }
      : {}),
    reservationCents: safeCents(input.reservationCents),
  };
}

// The visible record of a switch, or null when no provider refused.
export function buildFailoverRecovery(
  refusals: readonly RefusalInput[],
  tookOver: unknown,
  tookOverReservationCents?: unknown,
): FailoverRecovery | null {
  if (!refusals.length) return null;
  const refused = refusals.map(toRefusal);
  const to = safeProvider(tookOver);
  const tookOverCents = safeCents(tookOverReservationCents);
  const refusedReservationCents = refused.some(
    (r) => r.reservationCents === null,
  )
    ? null
    : refused.reduce((sum, r) => sum + (r.reservationCents ?? 0), 0);
  const parts = refused.map(
    (r) => `${r.provider} refused (${r.error}). ${r.safetyReason}`,
  );
  parts.push(`${to} took over.`);
  if (refusedReservationCents !== null && tookOverCents !== null)
    parts.push(
      `Refused attempts reserved ${refusedReservationCents} ${refusedReservationCents === 1 ? "cent" : "cents"}. ${to} reserves ${tookOverCents} ${tookOverCents === 1 ? "cent" : "cents"}.`,
    );
  else if (tookOverCents !== null)
    parts.push(`${to} reserves ${tookOverCents} cents.`);
  return {
    refused,
    tookOver: to,
    tookOverReservationCents: tookOverCents,
    refusedReservationCents,
    summary: parts.join(" "),
  };
}

// Rebuilds the record from a stored decision, for leases booked before
// the richer booking-time record existed and for callers, such as the
// guided runner, that only see the lease receipt's decision.
export function recoveryFromFailedOver(
  failedOver: Decision["failedOver"] | undefined,
  tookOver: unknown,
  tookOverReservationCents?: unknown,
): FailoverRecovery | null {
  if (!failedOver?.length) return null;
  return buildFailoverRecovery(
    failedOver.map((f) => ({
      provider: f.provider,
      error: f.error,
      safety:
        f.error === "PREFLIGHT_FAILED"
          ? ("preflight" as const)
          : ("proven_no_creation" as const),
    })),
    tookOver,
    tookOverReservationCents,
  );
}
