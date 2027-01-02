import { z } from "zod";
import { studioBeta } from "./studio-beta.js";
import { studioAssets, studioRoot } from "./studio-web.js";
import { huertaFeed } from "./huerta.js";
import { initFrames, putFrame } from "./studio-frames.js";
import { studioLive, saveRecording, studioDevice } from "./studio-live.js";
import { digest, scopedSubject, type Store } from "./store.js";
import { people, saveReplay } from "./replays.js";
import type { Connections } from "./connections.js";
import type { Plans } from "./plan.js";
import { maxLimitCents, type Policy } from "./policy.js";
import { Fault } from "./provider.js";
import { userCode, type Links } from "./links.js";
import { studioLinkRoutes } from "./link-routes.js";
import express from "express";
import { DatabaseSync } from "node:sqlite";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import type { AuthKit, Identity } from "./studio-auth.js";
import { workspace, selection } from "./studio-state.js";
import { sendVideo } from "./video.js";

const nonce = () => randomBytes(32).toString("base64url");
const hash = (value: string) =>
  createHash("sha256").update(value).digest("base64url");
const cookie = (req: express.Request, key: string) =>
  req.headers.cookie
    ?.split(/; */)
    .find((pair) => pair.startsWith(key + "="))
    ?.slice(key.length + 1) ?? "";
const MB = 1024 * 1024;
const amount = z.int().min(0).max(maxLimitCents).nullable();
const policyChange = z.union([
  z.strictObject({ dailyLimitCents: amount, monthlyLimitCents: amount }),
  z.strictObject({ stopped: z.boolean() }),
]);
const connectionKey = z.strictObject({ key: z.string() });
// Anything not listed is reported as Namespace being unreachable.
const connectionErrors: Record<string, number> = {
  INVALID_KEY: 400,
  NAMESPACE_KEY_REJECTED: 400,
  NAMESPACE_KEY_TOO_LIMITED: 400,
  MAC_RUNNING: 409,
  BUSY: 409,
};

export function studioApi(
  origin: string,
  file: string,
  auth: AuthKit,
  store?: Store,
  huerta?: { root: string; subject: string; org: string },
  runner?: Parameters<typeof studioBeta>[2],
  qaOwner?: string,
  connections?: Connections,
  audit?: (event: Record<string, unknown>) => void,
  links?: Links,
  policy?: Policy,
  plans?: Plans,
) {
  const url = new URL(origin);
  const secure = url.protocol === "https:";
  if (url.origin !== origin || (!secure && url.hostname !== "127.0.0.1"))
    throw Error("Invalid Studio origin");
  const prefix = secure ? "__Host-ad-" : "ad-" + url.port + "-";
  const options = {
    secure,
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
  };
  const session = prefix + "session",
    flow = prefix + "flow";
  const db = new DatabaseSync(file);
  db.exec(`
 CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,identity TEXT,expires INTEGER);
 CREATE TABLE IF NOT EXISTS states(scope TEXT PRIMARY KEY,rev INTEGER,body TEXT);
 CREATE TABLE IF NOT EXISTS devices(scope TEXT PRIMARY KEY,models TEXT);
 CREATE TABLE IF NOT EXISTS clips(scope TEXT,id TEXT,kind TEXT,created INTEGER,body BLOB,PRIMARY KEY(scope,id));
 `);
  initFrames(db);
  const router = express.Router();
  router.use((req, res, next) => {
    res.set({
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    });
    if (req.method !== "GET" && req.headers.origin !== origin)
      return res.sendStatus(403);
    next();
  });
  // Keep a dashboard bundled with this API revision behind the existing Studio rewrite.
  // Only public UI files live here. Session and device requests still use the guarded routes.
  router.use("/ui", (_req, res, next) => {
    res.set(
      "Content-Security-Policy",
      "script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'",
    );
    next();
  });
  router.get("/ui/dashboard", (_req, res) =>
    res.sendFile("report.html", { root: studioRoot }),
  );
  router.use("/ui", studioAssets(false));
  const linkCode = (value: unknown) =>
    typeof value === "string" && userCode.test(value) ? value : undefined;
  router.get("/login", (req, res) => {
    const key = ["run", "task"].find(
      (k) => z.uuid().safeParse(req.query[k]).success,
    );
    const route = key ? key + "." + req.query[key] + "." : "";
    const link = linkCode(req.query.link);
    const verifier =
      (link
        ? "link." + link + "."
        : req.query.view === "live"
          ? "live." + route
          : "") + nonce();
    res.cookie(flow, verifier, { ...options, maxAge: 600000 });
    res.redirect(
      "https://api.workos.com/user_management/authorize?" +
        new URLSearchParams({
          response_type: "code",
          client_id: auth.client,
          provider: "authkit",
          redirect_uri: origin + "/auth/callback",
          state: hash("state:" + verifier),
          code_challenge: hash(verifier),
          code_challenge_method: "S256",
        }),
    );
  });
  router.get("/callback", async (req, res) => {
    const verifier = cookie(req, flow);
    res.clearCookie(flow, options);
    if (
      !verifier ||
      req.query.state !== hash("state:" + verifier) ||
      typeof req.query.code !== "string"
    )
      return res.sendStatus(400);
    const identity = await auth.exchange(req.query.code, verifier);
    if (!(await auth.member(identity))) return res.sendStatus(403);
    const token = nonce();
    db.prepare("DELETE FROM sessions WHERE expires<=? OR token=?").run(
      Date.now(),
      hash(cookie(req, session)),
    );
    db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(
      hash(token),
      JSON.stringify(identity),
      identity.expires,
    );
    res.cookie(session, token, {
      ...options,
      maxAge: identity.expires - Date.now(),
    });
    const [, kind, id] = verifier.split(".");
    const target =
      (kind === "run" || kind === "task") && z.uuid().safeParse(id).success
        ? "?" + kind + "=" + id
        : "";
    res.redirect(
      303,
      origin +
        (verifier.startsWith("live.")
          ? "/studio-api/ui/dashboard" + target + "#live"
          : verifier.startsWith("link.") && linkCode(kind)
            ? "/dashboard?link=" + kind + "#connections"
            : "/dashboard"),
    );
  });
  const find = (token: string) =>
    db
      .prepare("SELECT identity FROM sessions WHERE token=? AND expires>?")
      .get(token, Date.now());
  router.post("/logout", async (req, res) => {
    const token = hash(cookie(req, session));
    const row = find(token);
    db.prepare("DELETE FROM sessions WHERE token=?").run(token);
    res.clearCookie(session, options);
    if (row) await auth.revoke(JSON.parse(String(row.identity)).sid);
    res.sendStatus(204);
  });
  router.use(async (req, res, next) => {
    const token = hash(cookie(req, session));
    const row = find(token);
    if (!row) return res.set("X-Studio-Auth", "workos").sendStatus(401);
    const identity: Identity = JSON.parse(String(row.identity));
    const member = await auth.member(identity);
    if (!member || !find(token)) return res.sendStatus(403);
    // Private to a person even within an organization, like the device store.
    res.locals.scope = hash(
      JSON.stringify([auth.client, identity.org, identity.subject]),
    );
    res.locals.fixture = auth.client === "fixture";
    res.locals.identity = identity;
    res.locals.member = member;
    res.locals.binding = hash("tab:" + token);
    // A viewer cannot change shared data. Their own Mac is theirs to connect
    // and control, and /live checks what they may do on it.
    const readOnly =
      member.role === "viewer" &&
      !/^\/(connections|links|live|plan|policy)(\/|$)/.test(req.path);
    if (
      req.method !== "GET" &&
      (readOnly || req.get("X-Studio") !== res.locals.binding)
    )
      return res.sendStatus(403);
    res.locals.token = token;
    next();
  });
  const known = people(db);
  const beta = studioBeta(
    db,
    auth.client,
    runner,
    origin,
    (token) => !!find(token),
    qaOwner,
  );
  router.use("/beta", beta);
  // Only the local auth server can opt in. Never grant a whole org access.
  const permitted = (identity: Identity) =>
    !secure &&
    !!huerta?.subject &&
    identity.subject === huerta.subject &&
    identity.org === huerta.org;
  if (!secure && huerta)
    router.use(
      "/huerta",
      huertaFeed(
        huerta.root,
        (req, res) =>
          permitted(res.locals.identity) &&
          req.get("X-Studio") === res.locals.binding,
      ),
    );
  if (store)
    router.use(
      "/live",
      studioLive(store, db, (token) => !!find(token)),
    );
  if (links) router.use("/links", studioLinkRoutes(links, audit));
  // The person is always the signed-in one, never a value from the request.
  const connectionSubject = (res: express.Response) => {
    const { subject, org } = res.locals.identity as Identity;
    return scopedSubject(subject, org || undefined);
  };
  const connectionStatus = (subject: string) =>
    connections
      ? { available: true, ...connections.status(subject) }
      : { available: false, connected: false, macs: 0 };
  async function connectionChange(
    res: express.Response,
    operation: "connect_namespace" | "disconnect_namespace",
    change: (connections: Connections, subject: string) => unknown,
  ) {
    if (!connections) return res.status(503).json({ error: "UNAVAILABLE" });
    const { token } = res.locals;
    if (!find(token)) return res.sendStatus(401);
    const subject = connectionSubject(res);
    let outcome = "OK";
    try {
      await change(connections, subject);
      // Signed out while Namespace was answering: do not keep the new key.
      // A running Mac keeps it, because cleanup needs it.
      if (!find(token)) {
        outcome = "SESSION_ENDED";
        if (operation === "connect_namespace")
          try {
            connections.disconnect(subject);
          } catch {
            // MAC_RUNNING or BUSY. Nothing safe to remove.
          }
        return res.sendStatus(401);
      }
      res.json(connectionStatus(subject));
    } catch (e) {
      const known =
        e instanceof Fault && Object.hasOwn(connectionErrors, e.message);
      outcome = known ? e.message : "NAMESPACE_UNAVAILABLE";
      res
        .status(known ? connectionErrors[e.message] : 502)
        .json({ error: outcome });
    } finally {
      audit?.({
        at: Date.now(),
        subject: digest(subject),
        operation,
        outcome,
      });
    }
  }
  router.get("/connections", (req, res) => {
    if (req.get("X-Studio") !== res.locals.binding) return res.sendStatus(403);
    res.json(connectionStatus(connectionSubject(res)));
  });
  router.put(
    "/connections/namespace",
    express.json({ limit: "8kb" }),
    async (req, res) => {
      const body = connectionKey.safeParse(req.body);
      if (!body.success) return res.status(400).json({ error: "INVALID_KEY" });
      await connectionChange(res, "connect_namespace", (c, subject) =>
        c.connect(subject, body.data.key),
      );
    },
  );
  router.delete("/connections/namespace", (_req, res) =>
    connectionChange(res, "disconnect_namespace", (c, subject) =>
      c.disconnect(subject),
    ),
  );
  // A parse error carries the raw body, which may be a key. Answer with a code.
  router.use("/connections", ((err, _req, res, _next) =>
    res.status(err.status === 413 ? 413 : err.status === 400 ? 400 : 502).json({
      error:
        err.status === 413 || err.status === 400
          ? "INVALID_KEY"
          : "NAMESPACE_UNAVAILABLE",
    })) as express.ErrorRequestHandler);
  // The person's own limits. The stop button is for admins and the owner.
  const isAdmin = async (res: express.Response) =>
    !!(
      res.locals.studioAccess &&
      (await res.locals.studioAccess(res.locals.identity, res.locals.member))
        .admin
    );
  async function policyStatus(res: express.Response) {
    const account = digest(connectionSubject(res));
    return {
      ...policy!.limits(account),
      ...policy!.spent(account),
      stopped: policy!.stopped(),
      admin: await isAdmin(res),
    };
  }
  router.get("/policy", async (req, res) => {
    if (req.get("X-Studio") !== res.locals.binding) return res.sendStatus(403);
    if (!policy) return res.status(503).json({ error: "UNAVAILABLE" });
    res.json(await policyStatus(res));
  });
  router.put("/policy", express.json({ limit: "1kb" }), async (req, res) => {
    if (!policy) return res.status(503).json({ error: "UNAVAILABLE" });
    const body = policyChange.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: "INVALID_LIMIT" });
    const account = digest(connectionSubject(res));
    const stop = "stopped" in body.data;
    if (stop && !(await isAdmin(res))) return res.sendStatus(403);
    if (!find(res.locals.token)) return res.sendStatus(401);
    if ("stopped" in body.data) policy.setStopped(body.data.stopped, account);
    else policy.setLimits(account, body.data);
    audit?.({
      at: Date.now(),
      subject: digest(connectionSubject(res)),
      operation: stop ? "emergency_stop" : "spending_limits",
      outcome: "stopped" in body.data ? String(body.data.stopped) : "OK",
    });
    res.json(await policyStatus(res));
  });
  // The paid plan. Without billing there is nothing to answer.
  if (plans) {
    const page = origin + "/dashboard";
    router.get("/plan", async (req, res) => {
      if (req.get("X-Studio") !== res.locals.binding)
        return res.sendStatus(403);
      res.json(await plans.current(digest(connectionSubject(res))));
    });
    router.post("/plan/:page", async (req, res) => {
      const account = digest(connectionSubject(res));
      const which = req.params.page;
      if (which !== "checkout" && which !== "portal")
        return res.sendStatus(404);
      let outcome = "OK";
      try {
        const url =
          which === "checkout"
            ? await plans.checkout(account, {
                done: page + "?plan=paid#connections",
                back: page + "#connections",
              })
            : plans.portal();
        res.json({ url });
      } catch (e) {
        outcome =
          e instanceof Fault && e.message === "PLAN_ACTIVE"
            ? "PLAN_ACTIVE"
            : "BILLING_UNAVAILABLE";
        res
          .status(outcome === "PLAN_ACTIVE" ? 409 : 502)
          .json({ error: outcome });
      } finally {
        audit?.({
          at: Date.now(),
          subject: account,
          operation: "plan_" + which,
          outcome,
        });
      }
    });
  }
  router.get("/devices", (_req, res) => {
    const { scope, binding, member } = res.locals;
    const row = db
      .prepare("SELECT models FROM devices WHERE scope=?")
      .get(scope);
    res.json({
      binding,
      role: member.role,
      models: row ? JSON.parse(String(row.models)) : null,
    });
  });
  router.put("/devices", express.json({ limit: "1kb" }), (req, res) => {
    const models = selection.safeParse(req.body?.models);
    if (!models.success) return res.sendStatus(400);
    if (!find(res.locals.token)) return res.sendStatus(401);
    db.prepare("INSERT OR REPLACE INTO devices VALUES(?,?)").run(
      res.locals.scope,
      JSON.stringify(models.data),
    );
    res.sendStatus(204);
  });
  router.get("/workspace", (_req, res) => {
    const { scope, member, binding } = res.locals;
    const row = db
      .prepare("SELECT rev,body FROM states WHERE scope=?")
      .get(scope);
    res.json({
      ...member,
      binding,
      ...(permitted(res.locals.identity) ? { huerta: true } : {}),
      revision: row?.rev ?? 0,
      state: row ? JSON.parse(String(row.body)) : null,
    });
  });
  router.put("/workspace", express.json({ limit: "2mb" }), (req, res) => {
    const { scope, token } = res.locals;
    if (!find(token)) return res.sendStatus(401);
    const result = workspace.safeParse(req.body?.state);
    const revision = req.body?.revision;
    if (!result.success || !Number.isSafeInteger(revision) || revision < 0)
      return res.sendStatus(400);
    const owned = db.prepare("SELECT 1 FROM clips WHERE scope=? AND id=?");
    for (const p of result.data.projects)
      for (const clip of p.clips ?? [])
        if (!owned.get(scope, clip.id)) return res.sendStatus(404);
    const body = JSON.stringify(result.data);
    const saved =
      revision === 0
        ? db
            .prepare("INSERT OR IGNORE INTO states VALUES(?,1,?)")
            .run(scope, body)
        : db
            .prepare(
              "UPDATE states SET rev=rev+1,body=? WHERE scope=? AND rev=?",
            )
            .run(body, scope, revision);
    if (!saved.changes) return res.sendStatus(409);
    res.json({ revision: revision + 1 });
  });
  router.post(
    "/clips",
    express.raw({
      type: ["video/mp4", "video/webm"],
      limit: "32mb",
      inflate: false,
    }),
    async (req, res) => {
      const { scope, token } = res.locals;
      const { task, lease } = req.query;
      if (task !== undefined || lease !== undefined) {
        if (
          !store ||
          !res.locals.studioAccess ||
          typeof task !== "string" ||
          typeof lease !== "string"
        )
          return res.sendStatus(400);
        const access = await res.locals.studioAccess(
          res.locals.identity,
          res.locals.member,
        );
        if (
          !access.execute ||
          !store
            .get(access.subject, task)
            .leases.some((l) => l.id === lease && studioDevice(l.target))
        )
          return res.sendStatus(403);
      }
      if (!find(token)) return res.sendStatus(401);
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || buf.length < 12) return res.sendStatus(400);
      const mp4 = req.is("video/mp4");
      if (
        mp4
          ? buf.toString("ascii", 4, 8) !== "ftyp"
          : buf.readUInt32BE(0) !== 0x1a45dfa3
      )
        return res.sendStatus(415);
      const usage = db
        .prepare(
          "SELECT sum(length(body)) AS total, sum(CASE WHEN scope=? THEN length(body) ELSE 0 END) AS personal FROM clips",
        )
        .get(scope)!;
      if (
        Number(usage.personal) + buf.length > 256 * MB ||
        Number(usage.total) + buf.length > 4096 * MB
      )
        return res.sendStatus(413);
      const id = randomUUID();
      db.prepare("INSERT INTO clips VALUES(?,?,?,?,?)").run(
        scope,
        id,
        mp4 ? "video/mp4" : "video/webm",
        Date.now(),
        buf,
      );
      if (typeof task === "string" && typeof lease === "string")
        db.prepare("INSERT INTO replays VALUES(?,?,?,?)").run(
          scope,
          id,
          task,
          lease,
        );
      res.status(201).json({ id });
    },
  );
  router.get("/clips/:id", (req, res) => {
    const { scope } = res.locals;
    const info = db
      .prepare(
        "SELECT kind,length(body) AS size FROM clips WHERE scope=? AND id=?",
      )
      .get(scope, req.params.id);
    if (!info) {
      const id = String(req.params.id);
      return store && sendVideo(store, connectionSubject(res), id, req, res)
        ? undefined
        : res.sendStatus(404);
    }
    const size = Number(info.size);
    const ranges = req.range(size);
    let start = 0,
      end = size - 1;
    if (ranges !== undefined) {
      if (
        typeof ranges === "number" ||
        ranges.type !== "bytes" ||
        ranges.length !== 1
      )
        return res
          .status(416)
          .set("Content-Range", "bytes */" + size)
          .end();
      ({ start, end } = ranges[0]);
      res.status(206).set("Content-Range", `bytes ${start}-${end}/${size}`);
    }
    const bytes = db
      .prepare(
        "SELECT substr(body,?,?) AS data FROM clips WHERE scope=? AND id=?",
      )
      .get(start + 1, end - start + 1, scope, req.params.id)!;
    res.set("Accept-Ranges", "bytes").type(String(info.kind)).end(bytes.data);
  });
  router.use((_req, res) => res.sendStatus(404));
  router.use(((err, _req, res, _next) =>
    res.sendStatus(
      err.status === 413 ? 413 : err.status === 400 ? 400 : 503,
    )) as express.ErrorRequestHandler);
  return Object.assign(router, {
    seen(owner: string, account: string, org?: string) {
      known.remember(owner, account, org);
    },
    saveReplay(
      owner: string,
      task: string,
      lease: string,
      video: { data: Buffer; mime: "video/webm" | "video/mp4" },
    ) {
      const person = known.find(owner);
      if (!person) return null;
      return saveReplay(
        db,
        hash(JSON.stringify([auth.client, person.org, person.account])),
        task,
        lease,
        video,
      );
    },
    taskUrl: (task: string) =>
      origin + "/studio-api/ui/dashboard?task=" + task + "#live",
    qaEnabled: beta.enabled,
    runLinux(
      account: string,
      org: string | undefined,
      input: import("./qa/beta.js").Change,
    ) {
      return beta.startAgent(
        account,
        org ?? "",
        hash(JSON.stringify([auth.client, org ?? "", account])),
        input,
      );
    },
    saveFrame(
      caller: { account: string; subject: string; org?: string },
      task: string,
      lease: string,
      base64: string,
    ) {
      const current = store
        ?.get(caller.subject, task)
        .leases.find((l) => l.id === lease);
      if (
        !current ||
        current.privateOwner ||
        !studioDevice(current.target) ||
        base64.length > 16 * 1024 * 1024
      )
        return;
      const kind = base64.startsWith("iVBORw0KGgo")
        ? "image/png"
        : base64.startsWith("/9j/")
          ? "image/jpeg"
          : null;
      if (!kind) return;
      const scope = hash(
        JSON.stringify([auth.client, caller.org ?? "", caller.account]),
      );
      putFrame(db, scope, {
        os: current.target.os,
        id: hash(lease + ":" + base64),
        task,
        lease,
        kind,
        body: Buffer.from(base64, "base64"),
      });
    },
    saveRecording(
      account: string,
      org: string | undefined,
      task: string,
      lease: string,
      base64: string,
    ) {
      if (!store) return null;
      return saveRecording(
        db,
        hash(JSON.stringify([auth.client, org ?? "", account])),
        task,
        lease,
        base64,
      );
    },
  });
}
