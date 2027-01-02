import { includedOwner } from "./included.js";
import { connect } from "node:net";
import { isolated } from "./qa/isolated.js";
import { studioApi } from "./studio-api.js";
import { authKit } from "./studio-auth.js";
import { planConfig, Plans } from "./plan.js";
import { noLimits, Policy } from "./policy.js";
import { privateFleet } from "./private.js";
import { Events } from "./events.js";
import { HostFleet } from "./hosts.js";
import { googlePipes } from "./google.js";
import { catalogs } from "./catalog.js";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Budget, sharedLimits } from "./budget.js";
import { Connections } from "./connections.js";
import { Links } from "./links.js";
import { alertSender } from "./spending.js";
import { workOS } from "./auth.js";
import { computer } from "./computer.js";
import { browserSessionConfig, serverConfig } from "./config.js";
import { http } from "./http.js";
import { installedLimrun } from "./limrun.js";
import { runCloud } from "./run-cloud.js";
import { instabox } from "./instabox.js";
import { History } from "./history.js";
import { linuxFromSocket } from "./linux-browser.js";
import { offline } from "./offline.js";
import { Operations } from "./operations.js";
import { Fault, requireThat, type Provider } from "./provider.js";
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
    executorEmails,
    executorOrg,
    adminEmails,
    publicAccess,
    dataDir,
    allowBookings,
    ownerPaid,
    noLimit,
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
        !executorEmails.size &&
        !teamEmails.size &&
        !adminEmails.size &&
        !env.LIM_API_KEY &&
        !env.INSTABOX_API_KEY &&
        !env.RUN_CLOUD_API_KEY &&
        !env.COMPUTER_API_KEY &&
        !env.DEVICES_KEYS_SECRET,
      "PRIVATE_ONLY",
    );
    providers.push(fleet.provider);
  } else if (live) {
    if (env.COMPUTER_API_KEY) providers.push(computer(env.COMPUTER_API_KEY));
    if (env.LIM_API_KEY) providers.push(await installedLimrun(env.LIM_API_KEY));
    if (env.RUN_CLOUD_API_KEY) providers.push(runCloud(env.RUN_CLOUD_API_KEY));
    if (env.INSTABOX_API_KEY) providers.push(instabox(env.INSTABOX_API_KEY));
  } else providers.push(offline());
  // The free Linux browser, for the owner and the admins only. http() tells it
  // each caller's current role, so a removed admin loses it on the next call.
  const browserSession = !fleet && browserSessionConfig(env, Boolean(owner));
  const linux = browserSession
    ? linuxFromSocket(browserSession.socket, {
        // Pages may not reach this server through its own public names.
        blocked: [origin, env.STUDIO_ORIGIN ?? ""]
          .flatMap((url) => URL.parse(url)?.hostname ?? [])
          .concat(browserSession.blocked),
      })
    : undefined;
  if (linux) {
    if (owner) linux.permit(owner);
    providers.push(linux);
  }
  // A rollback to private access must not reset the budget, prevent cleanup
  // of an existing admin's lease or strand an undelivered notice.
  const file = resolve(dataDir, "spending.sqlite");
  const budget =
    live &&
    !fleet &&
    (publicAccess ||
      adminEmails.size > 0 ||
      executorEmails.size > 0 ||
      existsSync(file))
      ? new Budget(file, Date.now, noLimit ? null : undefined)
      : undefined;
  const webhook = env.DEVICES_SPENDING_WEBHOOK;
  if (budget && webhook) {
    const deliver = alertSender(budget, webhook);
    void deliver();
    setInterval(deliver, 30_000).unref();
  }
  // People connect their own Namespace account. Never with a private fleet.
  const connections =
    live && !fleet && env.DEVICES_KEYS_SECRET
      ? new Connections(
          resolve(dataDir, "connections.sqlite"),
          env.DEVICES_KEYS_SECRET,
          db,
        )
      : undefined;
  // Only a ranking hint, so the server starts without it.
  let history: History | undefined;
  if (live)
    try {
      history = new History(resolve(dataDir, "routing.sqlite"));
    } catch {
      console.error("Routing history unavailable. Ranking without it.");
    }
  const { idleTimeoutMs, person, registry } = catalogs(
    providers,
    env,
    budget,
    history,
  );
  const included =
    live && !fleet && env.POKEBOTS_PUBLIC_KEY
      ? db.enableIncluded(
          env.POKEBOTS_PUBLIC_KEY,
          JSON.parse(env.POKEBOTS_LIMITS ?? "{}"),
        )
      : undefined;
  const includedRegistry = included?.registry(
    registry,
    !!budget &&
      !!webhook &&
      allowBookings &&
      !ownerPaid &&
      env.DEVICES_ALLOW_BOOKINGS === "1",
  );
  const events = new Events();
  const studioAuth =
    live && env.STUDIO_ORIGIN
      ? authKit(env.WORKOS_CLIENT_ID ?? "", env.WORKOS_API_KEY ?? "", {
          owner,
          teamEmails,
          executorEmails,
          executorOrg,
          adminEmails,
          publicAccess,
        })
      : undefined;
  // Apps are approved in Studio, so links need it.
  const links = studioAuth
    ? new Links(resolve(dataDir, "links.sqlite"), {
        origin: env.STUDIO_ORIGIN!,
        person: studioAuth.person!,
      })
    : undefined;
  // Linked computers. Never with a private fleet.
  const hosts = fleet
    ? undefined
    : new HostFleet(
        resolve(
          dataDir,
          live ? "live" : "fixture",
          digest(issuer),
          "hosts.sqlite",
        ),
        db,
        events,
        {},
        (id) => links?.active(id) ?? false,
      );
  // A person's own providers: their Namespace account and their computers.
  const mineOf = (subject: string) =>
    person(connections?.provider(subject), hosts?.provider(subject));

  const ops = new Operations(
    db,
    (subject) => {
      if (includedOwner(subject)) return includedRegistry ?? registry;
      const mine = mineOf(subject);
      // Only authorized callers reach the shared registry. Cleanup remains
      // possible for revoked admins, subject to the lease's provider
      // credential binding. Everyone keeps their own account.
      if (!live || subject === owner || budget || linux?.allows(subject))
        return mine.registry;
      requireThat(mine.alone, "PROVIDER_UNAVAILABLE");
      return mine.alone;
    },
    (subject) =>
      includedOwner(subject) && includedRegistry
        ? includedRegistry
        : mineOf(subject).registry,
    idleTimeoutMs,
  );
  const restrictedOps = new Operations(
    db,
    (subject) => {
      const mine = mineOf(subject).alone;
      if (!mine) throw new Fault("PROVIDER_UNAVAILABLE");
      return mine;
    },
    (subject) => mineOf(subject).restricted,
  );
  // Personal limits and the emergency stop.
  const policy = new Policy(resolve(dataDir, "policy.sqlite"), env);
  ops.policy = policy;
  restrictedOps.policy = policy;
  restrictedOps.health = ops.health;
  // Paid plans, off unless SHIPLY_BILLING=1. They open paid devices that
  // DEVICES_OWNER_PAID keeps for the owner, so that gate must be on.
  const billing = planConfig(env);
  if (billing) {
    requireThat(
      live && !fleet && ownerPaid && publicAccess,
      "SHIPLY_BILLING requires a live public server with DEVICES_OWNER_PAID=1",
    );
    ops.subscriptions = new Plans(resolve(dataDir, "plan.sqlite"), billing);
  }
  const audit = live
    ? (event: Record<string, unknown>) => console.info(JSON.stringify(event))
    : undefined;
  const studio = studioAuth
    ? studioApi(
        env.STUDIO_ORIGIN!,
        resolve(dataDir, "studio.sqlite"),
        studioAuth,
        db,
        undefined,
        env.SHIPLY_QA_SOCKET
          ? (input, live) =>
              isolated(input, live, () => connect(env.SHIPLY_QA_SOCKET!))
          : undefined,
        owner,
        connections,
        audit,
        links,
        policy,
        ops.subscriptions,
      )
    : undefined;
  const app = http(ops, {
    links,
    studio,
    seen(caller) {
      if (ownerPaid && caller.account === owner)
        policy.defaultLimits(
          digest(caller.subject),
          noLimit ? noLimits : sharedLimits,
        );
      studio?.seen(caller.subject, caller.account, caller.org);
      linux?.permit(
        caller.subject,
        caller.role === "owner" || caller.role === "admin",
      );
    },
    fleet,
    google:
      live && env.DEVICES_GOOGLE_PIPES === "1" && env.WORKOS_API_KEY
        ? googlePipes(env.WORKOS_API_KEY)
        : undefined,
    budget,
    connections,
    hosts,
    events,
    studioOrigin: env.STUDIO_ORIGIN,
    audit,
    restrictedOps,
    checkFreeTask: (subject, key) => db.checkFreeTask(subject, key),
    issuer,
    resource,
    verify,
    allowedOwner: owner,
    teamEmails,
    executorEmails,
    executorOrg,
    adminEmails,
    publicAccess,
    allowBookings: allowBookings && (!budget || !!webhook),
    ownerPaid,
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
    console.log("Shiply ready (" + (live ? "live" : "fixture") + ")"),
  );
}
main().catch((e) => {
  console.error(e instanceof Fault ? e.message : "Could not start Shiply");
  process.exitCode = 1;
});
