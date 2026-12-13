import { decodeJwt } from "jose";
import { z } from "zod";

export type Identity = {
  subject: string;
  sid: string;
  org: string;
  expires: number;
};
export type Member = {
  email: string;
  role: "owner" | "admin" | "member" | "viewer";
};
export interface AuthKit {
  client: string;
  exchange(code: string, verifier: string): Promise<Identity>;
  member(identity: Identity): Promise<Member | null>;
  revoke(sid: string): Promise<void>;
}

export function authKit(
  client: string,
  key: string,
  policy: {
    owner?: string;
    publicAccess: boolean;
    adminEmails: ReadonlySet<string>;
    executorOrg?: string;
    executorEmails?: ReadonlySet<string>;
    teamEmails: ReadonlySet<string>;
  },
): AuthKit {
  if (!/^client_\w+$/.test(client) || !key || !policy.owner)
    throw Error("Missing Studio credentials");
  async function api(path: string, body?: object) {
    const res = await fetch("https://api.workos.com/user_management/" + path, {
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
      },
      method: body ? "POST" : "GET",
      body: JSON.stringify(body),
    });
    if (!res.ok) throw Error("WorkOS unavailable");
    return path === "sessions/revoke" || res.status === 204 ? null : res.json();
  }
  return {
    client,
    async exchange(code, verifier) {
      const response = await api("authenticate", {
        grant_type: "authorization_code",
        client_id: client,
        client_secret: key,
        code,
        code_verifier: verifier,
      });
      // Only decode the direct TLS response from the pinned token endpoint.
      // No client-supplied JWTs. Recheck the session and user on every request.
      const { sid, sub, org_id } = decodeJwt(response.access_token);
      if (
        !response.user.email_verified ||
        !sub ||
        sub !== response.user.id ||
        typeof sid !== "string" ||
        (org_id ?? null) !== (response.organization_id ?? null)
      )
        throw Error("Invalid identity");
      return {
        subject: sub,
        sid,
        org: String(org_id ?? ""),
        expires: Date.now() + 8 * 3600000,
      };
    },
    async member({ subject, sid, org }) {
      const path = "users/" + encodeURIComponent(subject);
      const [user, sessions, memberships] = await Promise.all([
        api(path),
        api(path + "/sessions?limit=100"),
        org
          ? api(
              "organization_memberships?" +
                new URLSearchParams({ user_id: subject, organization_id: org }),
            )
          : null,
      ]);
      if (
        user.id !== subject ||
        user.email_verified !== true ||
        !sessions.data.some(
          (s: any) =>
            s.id === sid &&
            s.user_id === subject &&
            s.status === "active" &&
            (s.organization_id ?? "") === org &&
            Date.parse(s.expires_at) > Date.now(),
        )
      )
        return null;
      const email = z.email().parse(user.email).toLowerCase();
      const owner =
        subject === policy.owner &&
        !policy.publicAccess &&
        !policy.adminEmails.size;
      const admin = policy.adminEmails.has(email);
      if (
        !owner &&
        !admin &&
        !policy.publicAccess &&
        !(
          policy.executorEmails?.has(email) &&
          (org || undefined) === policy.executorOrg
        ) &&
        !policy.teamEmails.has(email)
      )
        return null;
      let role: Member["role"] = owner ? "owner" : admin ? "admin" : "member";
      if (org) {
        const membership = memberships.data.find(
          (m: any) =>
            m.user_id === subject &&
            m.organization_id === org &&
            m.status === "active",
        );
        const slug = membership?.role?.slug;
        if (!["admin", "member", "viewer", "owner"].includes(slug)) return null;
        if (slug === "viewer") role = "viewer";
        if (slug === "member") role = "member";
      }
      return { email, role };
    },
    async revoke(session_id) {
      await api("sessions/revoke", { session_id });
    },
  };
}
