import { z } from "zod";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { requireThat } from "./provider.js";

export function verifyWith(
  issuer: string,
  audience: string,
  key: JWTVerifyGetKey,
) {
  return async (token: string) => {
    const { payload } = await jwtVerify(token, key, {
      issuer,
      audience,
      algorithms: ["RS256"],
      requiredClaims: ["sub", "exp"],
    });
    requireThat(
      typeof payload.sub === "string" &&
        payload.sub.trim() &&
        !payload.sub.startsWith("pokebots:") &&
        !payload.sub.startsWith("org-scope:"),
      "INVALID_SUBJECT",
    );
    const org = payload.org_id;
    requireThat(
      org === undefined ||
        (typeof org === "string" && /^org_[A-Za-z0-9_-]+$/.test(org)),
      "INVALID_ORGANIZATION",
    );
    return { subject: payload.sub, org };
  };
}
export async function verifiedEmail(
  issuer: string,
  token: string,
  subject: string,
) {
  const response = await fetch(issuer + "/oauth2/userinfo", {
    method: "GET",
    headers: { Authorization: "Bearer " + token },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });
  requireThat(response.ok, "USERINFO_FAILED");
  const user = await response.json();
  const email = z.email().safeParse(user?.email);
  requireThat(
    user?.sub === subject &&
      user.email_verified === true &&
      email.success &&
      !email.data.includes("*"),
    "UNAUTHORIZED",
  );
  return email.data.toLowerCase();
}

export async function workOS(issuer: string, audience: string) {
  const url = new URL(issuer);
  requireThat(
    url.protocol === "https:" && url.origin === issuer,
    "INVALID_ISSUER",
  );
  const res = await fetch(issuer + "/.well-known/oauth-authorization-server", {
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  requireThat(res.ok, "DISCOVERY_FAILED");
  const meta = await res.json();
  requireThat(
    meta.issuer === issuer && new URL(meta.jwks_uri).protocol === "https:",
    "INVALID_DISCOVERY",
  );
  return verifyWith(
    issuer,
    audience,
    createRemoteJWKSet(new URL(meta.jwks_uri)),
  );
}
