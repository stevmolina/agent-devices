import { zeroCost } from "./config.js";
import { z } from "zod";
import type { Budget } from "./budget.js";
import type { History } from "./history.js";
import { Registry, requireThat, type Provider } from "./provider.js";
import { rateSchema } from "./routing.js";
import { metered, withRouting } from "./spending.js";

export function catalogs(
  providers: Provider[],
  env: NodeJS.ProcessEnv,
  budget?: Budget,
  history?: History,
) {
  const routes = z
    .record(z.string(), z.string().min(1))
    .parse(JSON.parse(env.DEVICES_ROUTES ?? "{}"));
  const rates = z
    .record(z.string(), rateSchema)
    .parse(JSON.parse(env.DEVICES_RATES ?? "{}"));
  const idleTimeoutMs =
    z.coerce
      .number()
      .int()
      .min(30)
      .max(900)
      .parse(env.DEVICES_IDLE_SECONDS ?? "180") * 1000;
  const blocked = zeroCost(env);
  const configured = providers.map((provider) => {
    if (provider.id === "private") {
      requireThat(
        env.DEVICES_OWNER?.trim() &&
          (!provider.privateOwner ||
            provider.privateOwner === env.DEVICES_OWNER),
        "PRIVATE_OWNER_REQUIRED",
      );
      provider = { ...provider, privateOwner: env.DEVICES_OWNER };
    }
    // Keep quotes and release available. Never call even preflight on the real adapter.
    // A free provider is never blocked or metered.
    if (blocked && !provider.free)
      provider = {
        ...provider,
        refresh: undefined,
        async acquire(): Promise<never> {
          requireThat(false, "BOOKINGS_DISABLED");
        },
      };
    const priced = withRouting(provider, rates, history);
    return budget && !provider.free ? metered(priced, budget) : priced;
  });
  // Public planning must not disclose negotiated terms, private runners,
  // account activity, or how much the admins can still spend.
  const publicProviders = providers
    .filter((p) => !p.privateOwner && p.id !== "private")
    .map(({ id, targets, free, allows }) => ({
      id,
      targets,
      free,
      allows,
      async acquire(): Promise<never> {
        throw Error("Read only");
      },
      async act(): Promise<never> {
        throw Error("Read only");
      },
      async release(): Promise<never> {
        throw Error("Read only");
      },
    }));
  const registry = new Registry(configured, routes, blocked, history);
  const publicCatalog = new Registry(publicProviders, routes, blocked);
  return {
    registry,
    publicCatalog,
    idleTimeoutMs,
    // The person's provider stays outside the shared ledger. Preserve the
    // switch on each catalog so linked-app bookings can enforce it too.
    person(own: Provider | undefined) {
      return {
        registry: own
          ? new Registry([...configured, own], routes, blocked, history)
          : registry,
        restricted: own
          ? new Registry([...publicProviders, own], routes, blocked)
          : publicCatalog,
        alone: own ? new Registry([own], routes, blocked) : undefined,
      };
    },
  };
}
