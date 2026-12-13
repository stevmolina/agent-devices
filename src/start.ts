import { privateFleet } from "./private.js";
import { googlePipes } from "./google.js";
import { z } from "zod";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Budget } from "./budget.js";
import { metered, alertSender } from "./spending.js";
import { workOS } from "./auth.js";
import { computer } from "./computer.js";
import { serverConfig } from "./config.js";
import { http } from "./http.js";
import { installedLimrun } from "./limrun.js";
import { offline } from "./offline.js";
import { Operations } from "./operations.js";
import { Fault, Registry, requireThat, type Provider } from "./provider.js";
import { Store, digest } from "./store.js";

async function main() {
  const env = process.env;
  const {
    port,
    bind,
    origin,
    live,
    issuer: configuredIssuer,
    owner,
    teamEmails,
    adminEmails,
    publicAccess,
    dataDir,
    allowBookings,
    revision,
  } = serverConfig(env);
  const resource = origin + "/mcp";
  let issuer = configuredIssuer;
  // Only the local, no-compute demo can discover the project's public issuer.
  // A live deployment must explicitly pin its own trust root.
  if (!issuer && !live && origin === "http://127.0.0.1:8787") {
    const response = await fetch(
      "https://computer.mcpbox.dev/.well-known/oauth-protected-resource/mcp",
      { redirect: "error", signal: AbortSignal.timeout(10000) },
    );
    requireThat(response.ok, "DISCOVERY_FAILED");
    const meta = await response.json();
    issuer = meta.authorization_servers?.[0];
    requireThat(
      typeof issuer === "string" &&
        new URL(issuer).hostname.endsWith(".authkit.app"),
      "INVALID_ISSUER",
    );
  }
  requireThat(issuer, "Set WORKOS_ISSUER to your AuthKit issuer");
  const verify = await workOS(issuer, resource);
  const providers: Provider[] = [];
  const db = new Store(
    resolve(dataDir, live ? "live" : "fixture", digest(issuer)),
  );
  const fleet =
    env.DEVICES_PRIVATE_RUNNERS !== undefined
      ? privateFleet(env.DEVICES_PRIVATE_RUNNERS, db)
      : undefined;
  if (fleet) {
    requireThat(
      live &&
        owner &&
        !publicAccess &&
        !teamEmails.size &&
        !adminEmails.size &&
        !env.LIM_API_KEY &&
        !env.COMPUTER_API_KEY,
      "PRIVATE_ONLY",
    );
    providers.push(fleet.provider);
  } else if (live) {
    if (env.COMPUTER_API_KEY) providers.push(computer(env.COMPUTER_API_KEY));
    if (env.LIM_API_KEY) providers.push(await installedLimrun(env.LIM_API_KEY));
  } else providers.push(offline());
  // A rollback to private access must not reset the budget, prevent cleanup
  // of an existing admin's lease or strand an undelivered notice.
  const file = resolve(dataDir, "spending.sqlite");
  const budget =
    live && !fleet && (publicAccess || adminEmails.size > 0 || existsSync(file))
      ? new Budget(file)
      : undefined;
  const webhook = env.DEVICES_SPENDING_WEBHOOK;
  if (budget && webhook) {
    const deliver = alertSender(budget, webhook);
    void deliver();
    setInterval(deliver, 30_000).unref();
  }
  const registry = new Registry(
    budget ? providers.map((provider) => metered(provider, budget)) : providers,
    z
      .record(z.string(), z.string().min(1))
      .parse(JSON.parse(env.DEVICES_ROUTES ?? "{}")),
  );

  const ops = new Operations(
    db,
    (subject) => {
      // Only authenticated admins reach this registry. Cleanup remains possible
      // for revoked admins, subject to the lease's provider credential binding.
      requireThat(!live || subject === owner || budget, "PROVIDER_UNAVAILABLE");
      return registry;
    },
    registry,
  );
  const restrictedOps = new Operations(
    db,
    () => {
      throw new Fault("PROVIDER_UNAVAILABLE");
    },
    registry,
  );
  const app = http(ops, {
    fleet,
    google:
      live && env.DEVICES_GOOGLE_PIPES === "1" && env.WORKOS_API_KEY
        ? googlePipes(env.WORKOS_API_KEY)
        : undefined,
    budget,
    restrictedOps,
    checkFreeTask: (subject, key) => db.checkFreeTask(subject, key),
    issuer,
    resource,
    verify,
    allowedOwner: owner,
    teamEmails,
    adminEmails,
    publicAccess,
    allowBookings: allowBookings && (!budget || !!webhook),
    revision,
  });
  const sweep = () =>
    ops
      .sweep()
      .catch(() =>
        console.error("Cleanup failed. Check the coordinator store."),
      );
  await sweep();
  setInterval(sweep, 15000).unref();
  app.listen(port, bind, () =>
    console.log("Agent Devices ready (" + (live ? "live" : "fixture") + ")"),
  );
}
main().catch((e) => {
  console.error(
    e instanceof Fault ? e.message : "Could not start Agent Devices",
  );
  process.exitCode = 1;
});
