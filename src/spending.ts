import { type Budget } from "./budget.js";
import { Fault, type Provider, requireThat, type Target } from "./provider.js";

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
  const route = provider + "/" + target.os + "/" + target.kind;
  // The standard 2 vCPU / 8 GiB Linux machine has a 55 minute provider deadline.
  if (route === "agent-computer/linux/vm") return 25;
  // Allow one rounding minute and two possible SDK retries on creation.
  const attempts = 3;
  if (route === "limrun/ios/simulator" || route === "limrun/macos/sandbox")
    return attempts * 12 * (minutes + 1);
  if (route === "limrun/android/emulator") return attempts * 6 * (minutes + 1);
  throw new Fault("UNKNOWN_PRICE");
}

export function metered(provider: Provider, budget: Budget): Provider {
  return {
    ...provider,
    async acquire(input) {
      const cents = reserveCents(provider.id, input.target, input.minutes);
      requireThat(provider.accountTag && input.dispatch, "UNMETERED_PROVIDER");
      // Only the two reviewed live adapters support the synchronous pre-create hook.
      return provider.acquire({
        ...input,
        dispatch: () => {
          budget.reserve(input.key, cents);
          input.dispatch!();
        },
      });
    },
  };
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
