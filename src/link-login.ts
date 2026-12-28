import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { requireThat } from "./provider.js";

// A sign-in for agents on a machine without a browser. The person approves it
// once in Studio, from any device. It has no `spend` scope, so it can only book
// a paid device inside the limits of that person.
export const linkFile = () =>
  process.env.SHIPLY_LINK_FILE ??
  join(homedir(), ".config", "shiply", "link.json");
type Saved = { url: string; access: string; refresh: string; expires: number };

function read(): Saved | undefined {
  try {
    return JSON.parse(readFileSync(linkFile(), "utf8")) as Saved;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
}
function save(value: Saved) {
  const file = linkFile();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const next = file + "." + randomUUID();
  writeFileSync(next, JSON.stringify(value), { mode: 0o600 });
  renameSync(next, file);
}
async function post(url: string, path: string, body: object, timeout = 20_000) {
  const response = await fetch(new URL(path, url), {
    method: "POST",
    redirect: "error",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  return (await response.json()) as Record<string, unknown>;
}
function keep(url: string, answer: Record<string, unknown>) {
  requireThat(
    typeof answer.access_token === "string" &&
      typeof answer.refresh_token === "string",
    "LINK_FAILED",
  );
  const saved = {
    url,
    access: answer.access_token,
    refresh: answer.refresh_token,
    expires: Date.now() + Number(answer.expires_in) * 1000,
  };
  save(saved);
  return saved;
}

export const linkedUrl = () => read()?.url;

/** The access token of this machine's link, or undefined without a link. */
export async function linkToken(url: string) {
  const fresh = () => {
    const saved = read();
    if (!saved || saved.url !== url) return undefined;
    return saved.expires - Date.now() > 60_000 ? saved.access : saved;
  };
  const first = fresh();
  if (typeof first !== "object") return first;
  // A refresh token changes on each use, so one process refreshes at a time.
  const lock = linkFile() + ".lock";
  for (let tries = 0; ; tries++) {
    try {
      mkdirSync(lock);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      // A process that died left it behind.
      try {
        if (Date.now() - statSync(lock).mtimeMs > 45_000) rmdirSync(lock);
      } catch {}
      requireThat(tries < 200, "LINK_BUSY");
      await sleep(250);
    }
  }
  try {
    const saved = fresh();
    if (typeof saved !== "object") return saved;
    const refresh = () =>
      post(
        url,
        "/link/token",
        { grant_type: "refresh_token", refresh_token: saved.refresh },
        10_000,
      );
    // The server takes the old token again for 60 seconds after a lost answer.
    // Three tries end inside that time and inside the lock above.
    const answer = await refresh()
      .catch(() => sleep(2_000).then(refresh))
      .catch(() => sleep(3_000).then(refresh));
    // The person removed the link, or it was idle for 90 days.
    requireThat(answer.error !== "invalid_grant", "LINK_REVOKED");
    return keep(url, answer).access;
  } finally {
    rmdirSync(lock);
  }
}

export async function linkLogin(url: string) {
  const answer = await post(url, "/link/device_authorization", {
    client: {
      app: "Shiply CLI",
      name: "Agents on " + hostname().slice(0, 60),
      instance: hostname().slice(0, 100),
    },
    scopes: ["devices", "replays", "control"],
  });
  requireThat(
    typeof answer.device_code === "string" &&
      typeof answer.verification_uri_complete === "string",
    "LINK_FAILED",
  );
  console.log(
    `Open ${answer.verification_uri_complete}\nCode ${answer.user_code}. Waiting for approval.`,
  );
  const end = Date.now() + Number(answer.expires_in) * 1000;
  let wait = Number(answer.interval) || 5;
  while (Date.now() < end) {
    await sleep(wait * 1000);
    const result = await post(url, "/link/token", {
      grant_type: "device_code",
      device_code: answer.device_code,
    });
    if (result.error === "authorization_pending") continue;
    if (result.error === "slow_down") {
      wait += 5;
      continue;
    }
    keep(url, result);
    console.log("Linked.");
    return;
  }
  requireThat(false, "LINK_EXPIRED");
}
