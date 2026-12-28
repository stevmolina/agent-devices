import { type Budget } from "./budget.js";
import type { History } from "./history.js";
import {
  normalizedModel,
  type Provider,
  requireThat,
  type Target,
} from "./provider.js";
import { defaultRate, quotePrice, rateKey, type Rate } from "./routing.js";

// USD cents. Reserve for the whole provider lifetime, not elapsed client time.
// See docs/deploy.md for the pricing sources, CLI version and assumptions.
export function reserveCents(
  provider: string,
  target: Target,
  minutes: number,
) {
  requireThat(
    Number.isSafeInteger(minutes) && minutes >= 1 && minutes <= 15,
    "UNKNOWN_PRICE",
  );
  const { reservationCents } = quotePrice({ id: provider }, target, minutes);
  requireThat(reservationCents !== null, "UNKNOWN_PRICE");
  return reservationCents;
}

export function withRouting(
  provider: Provider,
  rates: Record<string, Rate> = {},
  history?: History,
): Provider {
  // A person's own account never enters or reads the shared history.
  const shared = provider.personal ? undefined : history;
  const observations = new Map<
    string,
    { runs: number; successes: number; startupMs: number }
  >();
  function key(target: Target) {
    const base = rateKey(provider.id, target);
    const model = normalizedModel(target);
    return [base, model, target.browser, target.device]
      .filter(Boolean)
      .join("/");
  }
  return {
    ...provider,
    rate(target) {
      return (
        rates[key(target)] ??
        rates[rateKey(provider.id, target)] ??
        (provider.rate
          ? provider.rate(target)
          : defaultRate(provider.id, target))
      );
    },
    observe(target, startupMs, success) {
      provider.observe?.(target, startupMs, success);
      if (!Number.isFinite(startupMs) || startupMs < 0) return;
      if (shared) return shared.start(provider.id, target, startupMs, success);
      const id = key(target);
      const previous = observations.get(id) ?? {
        runs: 0,
        successes: 0,
        startupMs: 0,
      };
      previous.runs++;
      if (success) {
        previous.successes++;
        previous.startupMs +=
          (startupMs - previous.startupMs) / previous.successes;
      }
      observations.set(id, previous);
    },
    observeUse(target, seconds) {
      provider.observeUse?.(target, seconds);
      shared?.used(provider.id, target, seconds);
    },
    metrics(target) {
      const supplied = provider.metrics?.(target);
      if (shared) {
        const past = shared.metrics(provider.id, target);
        return {
          ...supplied,
          ...past,
          ...(past.reliability === undefined ? {} : { runs: past.runs }),
        };
      }
      const observed = observations.get(key(target));
      if (!observed) return supplied ?? {};
      return {
        startupMs: observed.successes
          ? observed.startupMs
          : supplied?.startupMs,
        reliability: observed.successes / observed.runs,
        runs: observed.runs,
      };
    },
  };
}

const ledgers = new WeakMap<Provider, Budget>();
// Narrow an existing adapter without losing the association with the
// budget that its dispatch hook actually charges.
export function restrictTargets(
  provider: Provider,
  targets: Target[],
): Provider {
  const view = {
    ...provider,
    targets,
    refresh: targets.length ? provider.refresh : undefined,
  };
  const ledger = ledgers.get(provider);
  if (ledger) ledgers.set(view, ledger);
  return view;
}
export function billedTo(provider: Provider, budget: object | undefined) {
  return !!budget && ledgers.get(provider) === budget;
}
export function metered(provider: Provider, budget: Budget): Provider {
  const wrapped: Provider = {
    ...provider,
    metered: true,
    budgetRemainingCents() {
      const { daily, monthly } = budget.status();
      return Math.min(
        daily.remainingCents ?? Infinity,
        monthly.remainingCents ?? Infinity,
      );
    },
    noteBudgetDenial(allocation, cents) {
      budget.reserve(allocation, cents, true);
    },
    async acquire(input) {
      requireThat(provider.accountTag && input.dispatch, "UNMETERED_PROVIDER");
      requireThat(
        Number.isSafeInteger(input.minutes) &&
          input.minutes >= 1 &&
          input.minutes <= 15,
        "UNKNOWN_PRICE",
      );
      // Only the two reviewed live adapters support the synchronous pre-create hook.
      return provider.acquire({
        ...input,
        dispatch: () => {
          input.validateDispatch?.();
          const { reservationCents } = quotePrice(
            { ...provider, metered: true },
            input.target,
            input.minutes,
          );
          requireThat(reservationCents !== null, "UNKNOWN_PRICE");
          const cents = input.reservationCents ?? reservationCents;
          requireThat(
            Number.isSafeInteger(cents) && cents >= reservationCents,
            "ROUTE_CHANGED",
          );
          if (cents > 0) budget.reserve(input.key, cents);
          input.dispatch!();
        },
      });
    },
  };
  ledgers.set(wrapped, budget);
  return wrapped;
}

export function alertSender(budget: Budget, endpoint: string) {
  const url = URL.parse(endpoint);
  requireThat(
    url?.protocol === "https:" &&
      url.hostname.endsWith(".t3.codes") &&
      !url.username &&
      !url.password,
    "INVALID_SPENDING_WEBHOOK",
  );
  let running = false;
  return async () => {
    if (running) return;
    running = true;
    try {
      for (const alert of budget.pending()) {
        const res = await fetch(url, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(8000),
          headers: { "content-type": "application/json" },
          body: JSON.stringify(alert),
        });
        await res.body?.cancel();
        if (!res.ok) throw new Error();
        budget.sent(alert.id);
      }
    } catch {
      console.error("Spending alert not delivered. Will retry.");
    } finally {
      running = false;
    }
  };
}
