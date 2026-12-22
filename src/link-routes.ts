import express from "express";
import { z } from "zod";
import { linkScopes } from "./access.js";
import type { Links } from "./links.js";
import { Fault } from "./provider.js";
import type { Identity, Member } from "./studio-auth.js";

// Shown to a person, so no control or text-direction characters.
const label = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{C}\p{Zl}\p{Zp}]*$/u);
const authorization = z.strictObject({
  client: z.strictObject({
    app: label(40),
    name: label(80),
    instance: label(100),
  }),
  scopes: z.array(z.enum(linkScopes)).min(1).max(linkScopes.length),
});
const value = z.string().min(1).max(200);
const grant = z.discriminatedUnion("grant_type", [
  z.strictObject({
    grant_type: z.literal("device_code"),
    device_code: value,
  }),
  z.strictObject({
    grant_type: z.literal("refresh_token"),
    refresh_token: value,
  }),
]);
const revocation = z.strictObject({ token: value });

// The last entry is the one our own proxy added.
const address = (req: express.Request) =>
  String(req.headers["x-forwarded-for"] ?? "")
    .split(",")
    .at(-1)!
    .trim() ||
  req.socket.remoteAddress ||
  "";

/** The calls an app makes before it has a token. Nothing here is logged. */
export function linkRoutes(links: Links) {
  const router = express.Router();
  router.use(express.json({ limit: "4kb" }));
  router.post("/device_authorization", (req, res) => {
    const body = authorization.safeParse(req.body);
    if (!body.success)
      return res.status(400).json({ error: "invalid_request" });
    const answer = links.authorize(
      body.data.client,
      body.data.scopes,
      address(req),
    );
    if (!answer) return res.status(429).json({ error: "slow_down" });
    res.json(answer);
  });
  router.post("/token", async (req, res) => {
    const body = grant.safeParse(req.body);
    if (!body.success)
      return res.status(400).json({ error: "invalid_request" });
    try {
      const answer =
        body.data.grant_type === "device_code"
          ? await links.deviceToken(body.data.device_code)
          : await links.refreshToken(body.data.refresh_token);
      res.status("error" in answer ? 400 : 200).json(answer);
    } catch {
      res.status(503).json({ error: "temporarily_unavailable" });
    }
  });
  router.post("/revoke", (req, res) => {
    const body = revocation.safeParse(req.body);
    if (body.success) links.revokeToken(body.data.token);
    res.json({});
  });
  router.use((_req, res) => res.sendStatus(404));
  // A parse error carries the raw body, which may be a token.
  router.use(((_err, req, res, _next) =>
    req.path === "/revoke"
      ? res.json({})
      : res
          .status(400)
          .json({ error: "invalid_request" })) as express.ErrorRequestHandler);
  return router;
}

const codeErrors: Record<string, number> = {
  CODE_UNKNOWN: 404,
  CODE_EXPIRED: 410,
  CODE_USED: 409,
  TOO_MANY_ATTEMPTS: 429,
  INVALID_SUBJECT: 403,
};
const approval = z.strictObject({ code: z.string().max(20) });

/** Studio's side. Mounted behind its session and X-Studio checks. */
export function studioLinkRoutes(
  links: Links,
  audit?: (event: Record<string, unknown>) => void,
) {
  const router = express.Router();
  router.use((req, res, next) => {
    // The guard checks X-Studio on writes. These reads are just as private.
    if (req.get("X-Studio") !== res.locals.binding) return res.sendStatus(403);
    next();
  });
  router.use(express.json({ limit: "1kb" }));
  const person = (res: express.Response) => res.locals.identity as Identity;
  const answer = (res: express.Response, work: () => unknown) => {
    try {
      res.json(work() ?? {});
    } catch (e) {
      if (!(e instanceof Fault) || !Object.hasOwn(codeErrors, e.message))
        throw e;
      res.status(codeErrors[e.message]).json({ error: e.message });
    }
  };
  const record = (operation: string) =>
    audit?.({ at: Date.now(), operation, outcome: "OK" });
  router.get("/", (_req, res) => {
    const { subject, org } = person(res);
    res.json({ links: links.list(subject, org) });
  });
  router.get("/pending/:code", (req, res) =>
    answer(res, () => links.pending(person(res).subject, req.params.code)),
  );
  router.post("/approve", (req, res) => {
    const body = approval.safeParse(req.body);
    if (!body.success) return res.sendStatus(400);
    const { subject, org } = person(res);
    const { email } = res.locals.member as Member;
    answer(res, () => {
      const link = links.approve(subject, org, email, body.data.code);
      record("link_approve");
      return link;
    });
  });
  router.post("/deny", (req, res) => {
    const body = approval.safeParse(req.body);
    if (!body.success) return res.sendStatus(400);
    answer(res, () => {
      links.deny(person(res).subject, body.data.code);
      record("link_deny");
    });
  });
  router.delete("/:id", (req, res) => {
    const { subject, org } = person(res);
    if (!links.remove(subject, org, req.params.id)) return res.sendStatus(404);
    record("link_remove");
    res.json({});
  });
  return router;
}
