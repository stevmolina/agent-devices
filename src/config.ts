import { z } from "zod";
import { isAbsolute } from "node:path";
import { requireThat } from "./provider.js";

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
      env.COMPUTER_API_KEY?.trim() || env.LIM_API_KEY?.trim(),
      "No provider credentials",
    );
  }

  const teamEmails = new Set<string>();
  const team = env.DEVICES_TEAM_EMAILS?.trim();
  if (team) {
    requireThat(owner, "DEVICES_TEAM_EMAILS requires a live owner");
    for (const entry of team.split(",")) {
      const email = entry.trim().toLowerCase();
      requireThat(
        !email.includes("*") && z.email().safeParse(email).success,
        "Invalid email in DEVICES_TEAM_EMAILS",
      );
      teamEmails.add(email);
    }
  }

  const bookingSetting = env.DEVICES_ALLOW_BOOKINGS;
  requireThat(
    bookingSetting === undefined ||
      bookingSetting === "0" ||
      bookingSetting === "1",
    "DEVICES_ALLOW_BOOKINGS must be 0 or 1",
  );
  const allowBookings =
    bookingSetting === undefined ? !publicBind : bookingSetting === "1";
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
    dataDir,
    allowBookings,
    revision,
  };
}
