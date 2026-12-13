import { z } from "zod";

// Pipes owns the consent screen and refresh. Only the API server holds keys.
export function googlePipes(key: string, request: typeof fetch = fetch) {
  const options = (bearer: string): RequestInit => ({
    headers: {
      Authorization: "Bearer " + bearer,
      "Content-Type": "application/json",
    },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });
  async function pipes(subject: string, action: "authorize" | "token") {
    const response = await request(
      "https://api.workos.com/data-integrations/google/" + action,
      {
        ...options(key),
        method: "POST",
        body: JSON.stringify({ user_id: subject }),
      },
    );
    if (!response.ok) throw Error();
    return response.json();
  }
  return {
    async connect(subject: string) {
      const { url } = await pipes(subject, "authorize");
      return { url: consentURL(url) };
    },
    async check(subject: string) {
      const data = await pipes(subject, "token");
      if (data.active === false) return { verified: false };
      const { access_token } = z
        .object({
          active: z.literal(true),
          access_token: z.object({
            access_token: z.string().min(1),
            scopes: z
              .array(
                z.enum([
                  "openid",
                  "email",
                  "profile",
                  "https://www.googleapis.com/auth/userinfo.email",
                  "https://www.googleapis.com/auth/userinfo.profile",
                ]),
              )
              .refine((v) => v.includes("openid")),
            missing_scopes: z.array(z.string()).max(0).optional(),
          }),
        })
        .parse(data);
      const response = await request(
        "https://openidconnect.googleapis.com/v1/userinfo",
        options(access_token.access_token),
      );
      if (!response.ok) throw Error();
      z.object({ sub: z.string().min(1) }).parse(await response.json());
      return { verified: true };
    },
  };
}
export function consentURL(value: unknown) {
  const u = new URL(z.string().parse(value));
  if (u.origin !== "https://api.workos.com" || u.username || u.password)
    throw Error();
  return u.href;
}
