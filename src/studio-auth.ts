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
  // The same check for a linked app, which has no Studio session.
  person?(subject: string, org: string): Promise<Member | null>;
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
  const membershipPath = (subject: string, org: string) =>
    "organization_memberships?" +
    new URLSearchParams({ user_id: subject, organization_id: org });
  // Who may sign in, and as what. Shared by Studio sessions and linked apps.
  function allowed(
    subject: string,
    org: string,
    user: any,
    memberships: any,
  ): Member | null {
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
  }
  async function api(path: string, body?: object, missing = false) {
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
    // Only a lookup of one user may read "not found" as "no such person".
    if (missing && res.status === 404) return null;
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
        org ? api(membershipPath(subject, org)) : null,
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
      return allowed(subject, org, user, memberships);
    },
    async person(subject, org) {
      // The user first: asking about a deleted user's membership may fail.
      const user = await api(
        "users/" + encodeURIComponent(subject),
        undefined,
        true,
      );
      if (!user || user.id !== subject || user.email_verified !== true)
        return null;
      const memberships = org ? await api(membershipPath(subject, org)) : null;
      return allowed(subject, org, user, memberships);
    },
    async revoke(session_id) {
      await api("sessions/revoke", { session_id });
    },
  };
}
