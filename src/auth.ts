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
        !payload.sub.startsWith("pokebots:"),
      "INVALID_SUBJECT",
    );
    return payload.sub;
  };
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
