import { z } from "zod";
import type { Budget } from "./budget.js";
import { Registry, requireThat, type Provider } from "./provider.js";
import { rateSchema } from "./routing.js";
import { metered, withRouting } from "./spending.js";

export function catalogs(
  providers: Provider[],
  env: NodeJS.ProcessEnv,
  budget?: Budget,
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
    const priced = withRouting(provider, rates);
    return budget ? metered(priced, budget) : priced;
  });
  // Public planning must not disclose negotiated terms, private runners,
  // account activity, or how much the admins can still spend.
  const publicProviders = providers
    .filter((p) => !p.privateOwner && p.id !== "private")
    .map(({ id, targets }) => ({
      id,
      targets,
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
  return {
    registry: new Registry(configured, routes),
    publicCatalog: new Registry(publicProviders, routes),
    idleTimeoutMs,
  };
}
