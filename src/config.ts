import { readFileSync, statSync } from "node:fs";
import { isIP } from "node:net";
import { z } from "zod";
import { isAbsolute } from "node:path";
import { requireThat } from "./provider.js";

export function zeroCost(env: NodeJS.ProcessEnv) {
  const setting = env.DEVICES_ZERO_COST;
  requireThat(
    setting === undefined || setting === "0" || setting === "1",
    "DEVICES_ZERO_COST must be 0 or 1",
  );
  return setting === "1";
}

function originURL(value: string | undefined) {
  const url = value && URL.parse(value);
  return url && url.origin === value ? url : undefined;
}

export function serverConfig(env: NodeJS.ProcessEnv) {
  const port = Number(env.PORT ?? 8787);
  const bind = env.DEVICES_BIND ?? "127.0.0.1";
  requireThat(
    bind === "127.0.0.1" || bind === "0.0.0.0",
    "DEVICES_BIND must be 127.0.0.1 or 0.0.0.0",
  );
  const publicBind = bind === "0.0.0.0";
  const origin = env.DEVICES_URL ?? "http://127.0.0.1:" + port;
  const url = originURL(origin);
  requireThat(
    url && (url.protocol === "https:" || url.hostname === "127.0.0.1"),
    "INVALID_URL",
  );

  const live = env.DEVICES_LIVE === "1";
  const issuer = env.WORKOS_ISSUER;
  const owner = live ? env.DEVICES_OWNER : undefined;
  const dataDir = env.DEVICES_DATA ?? ".devices";
  if (publicBind) {
    requireThat(live, "Public bind requires DEVICES_LIVE=1");
    requireThat(
      env.DEVICES_URL && url.protocol === "https:",
      "Public bind requires an HTTPS DEVICES_URL",
    );
    requireThat(
      originURL(issuer)?.protocol === "https:",
      "Public bind requires an HTTPS WORKOS_ISSUER",
    );
    requireThat(
      isAbsolute(dataDir),
      "Public bind requires an absolute DEVICES_DATA path",
    );
  }
  if (live) {
    requireThat(
      owner?.trim(),
      "Set DEVICES_OWNER to the WorkOS subject that owns these provider keys",
    );
    requireThat(
      env.COMPUTER_API_KEY?.trim() ||
        env.LIM_API_KEY?.trim() ||
        env.INSTABOX_API_KEY?.trim() ||
        env.RUN_CLOUD_API_KEY?.trim() ||
        env.DEVICES_KEYS_SECRET?.trim() ||
        env.DEVICES_PRIVATE_RUNNERS,
      "No provider credentials",
    );
  }

  function emailList(
    key:
      | "DEVICES_TEAM_EMAILS"
      | "DEVICES_ADMIN_EMAILS"
      | "DEVICES_EXECUTOR_EMAILS",
  ) {
    const emails = new Set<string>();
    const list = env[key]?.trim();
    if (!list) return emails;
    requireThat(owner, key + " requires a live owner");
    for (const entry of list.split(",")) {
      const email = entry.trim().toLowerCase();
      requireThat(
        !email.includes("*") && z.email().safeParse(email).success,
        "Invalid email in " + key,
      );
      emails.add(email);
    }
    return emails;
  }
  const teamEmails = emailList("DEVICES_TEAM_EMAILS");
  const adminEmails = emailList("DEVICES_ADMIN_EMAILS");
  // With public access off, only exact executor grants upgrade team access.
  const executorEmails = emailList("DEVICES_EXECUTOR_EMAILS");
  const executorOrg = env.DEVICES_EXECUTOR_ORG_ID;
  requireThat(
    executorOrg === undefined || /^org_[A-Za-z0-9_-]+$/.test(executorOrg),
    "INVALID_EXECUTOR_ORG",
  );
  const accessSetting = env.DEVICES_PUBLIC_ACCESS ?? "0";
  requireThat(
    accessSetting === "0" || accessSetting === "1",
    "DEVICES_PUBLIC_ACCESS must be 0 or 1",
  );
  const publicAccess = accessSetting === "1";
  requireThat(
    !publicAccess || owner,
    "DEVICES_PUBLIC_ACCESS requires a live owner",
  );

  const bookingSetting = env.DEVICES_ALLOW_BOOKINGS;
  requireThat(
    bookingSetting === undefined ||
      bookingSetting === "0" ||
      bookingSetting === "1",
    "DEVICES_ALLOW_BOOKINGS must be 0 or 1",
  );
  const allowBookings =
    bookingSetting === undefined
      ? !publicBind &&
        !publicAccess &&
        adminEmails.size === 0 &&
        executorEmails.size === 0
      : bookingSetting === "1";
  const ownerPaidSetting = env.DEVICES_OWNER_PAID ?? "0";
  requireThat(
    ownerPaidSetting === "0" || ownerPaidSetting === "1",
    "DEVICES_OWNER_PAID must be 0 or 1",
  );
  const ownerPaid = ownerPaidSetting === "1";
  requireThat(!ownerPaid || owner, "DEVICES_OWNER_PAID requires a live owner");
  const noLimitSetting = env.DEVICES_NO_LIMIT ?? "0";
  requireThat(
    noLimitSetting === "0" || noLimitSetting === "1",
    "DEVICES_NO_LIMIT must be 0 or 1",
  );
  const noLimit = noLimitSetting === "1";
  // Without the owner gate, everyone with access could spend with no limit.
  requireThat(
    !noLimit || ownerPaid,
    "DEVICES_NO_LIMIT requires DEVICES_OWNER_PAID=1",
  );
  const revision = env.DEVICES_REVISION;
  requireThat(
    revision === undefined || /^[0-9a-f]{40}$/i.test(revision),
    "DEVICES_REVISION must be a full Git SHA",
  );
  return {
    port,
    bind,
    origin,
    live,
    issuer,
    owner,
    teamEmails,
    executorEmails,
    executorOrg,
    adminEmails,
    publicAccess,
    dataDir,
    allowBookings: !zeroCost(env) && allowBookings,
    ownerPaid,
    noLimit,
    revision,
  };
}

// The mounted host directory is the only source for the redeploy fallback.
export function browserSessionConfig(
  env: NodeJS.ProcessEnv,
  fallbackAllowed: boolean,
  directory = "/run/shiply-qa",
) {
  const blocked = (env.SHIPLY_TUNNEL_BLOCK ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const configuredSocket = env.SHIPLY_SESSION_SOCKET;
  if (configuredSocket !== undefined) {
    if (!configuredSocket || configuredSocket === "0") return;
    return { socket: configuredSocket, blocked };
  }
  if (!fallbackAllowed || !zeroCost(env) || env.DEVICES_ALLOW_BOOKINGS !== "0")
    return;
  const socket = directory + "/session.sock";
  const blockFile = directory + "/session-block.txt";
  try {
    if (!statSync(socket).isSocket() || !statSync(blockFile).isFile()) return;
    const addresses = readFileSync(blockFile, "utf8")
      .trim()
      .split(",")
      .map((entry) => entry.trim());
    if (!addresses.every((entry) => isIP(entry) !== 0)) return;
    return { socket, blocked: [...blocked, ...addresses] };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error("Host browser session configuration could not be read.");
    }
  }
}
