import { includedHint, includedOwner } from "./included.js";
import { namespaceCapabilities } from "./namespace.js";
import { change } from "./qa/beta.js";
import { guidance, permitted, privileged, type Caller } from "./access.js";
import { digest, scopedSubject } from "./store.js";
import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { verifiedEmail } from "./auth.js";
import { Fault, requireThat } from "./provider.js";
import { guided } from "./guided.js";
import { schemas, sessionCommands, type Command } from "./schema.js";
import { approve, sessionCall, type StartContext } from "./sessions-start.js";
import { decide, masked, planReason, preflightSummary } from "./routing.js";
import type { Budget } from "./budget.js";
import type { Operations } from "./operations.js";
import type { Connections } from "./connections.js";
import { Events } from "./events.js";
import type { HostFleet } from "./hosts.js";
import { Sessions } from "./sessions.js";
import { sessionRoutes } from "./session-routes.js";
import { requireScope, type Links } from "./links.js";
import { linkRoutes } from "./link-routes.js";
const descriptions: Record<Command, string> = {
  device_plan:
    "Compare eligible devices without booking. Supply minutes (default 5), task for reuse, strategy and maxCents. Check selected, decision (why that one), exclusions and USD estimates. For Android, android (nativeAbis, playServices) opens cheaper containers. expectedSeconds sharpens the expected cost. Pass selected.quoteId with the same requirements to book. Capacity may be unconfirmed.",
  task_run:
    "Plan and run 1–8 steps on a new task, then verify release. Use a unique key. Live runs require explicit allowCharges. Set maxCents to cap the reservation. Only completed means success.",
  task_create: "Create a task. Reuse the same key for a retry.",
  task_status: "Read revision, next step, leases and release receipts.",
  device_acquire:
    "Reuse this task’s compatible lease or book the cheapest eligible device by default. New member bookings require an approved maxCents. May incur charges. Use quoteId to reject changes, maxCents to cap the reservation and the same key for retries. Takes android needs and expectedSeconds. The receipt's decision says why this provider was used.",
  device_act:
    "Run one supported action. For build-ios, marker writes main.swift and studio writes Offset.swift and Seed.swift. Both take a word. On the verified studio simulator, poster-png reads the latest exported frame as base64. An iPhone or iPad simulator also takes elements, info, install-url, launch, open-url, type, press-key, scroll and record. Elements, info and record stop return base64. An Android emulator also takes install-url, launch and open-url. On Android check input for type on a focused field and record for start and stop on the same lease. Stop returns a base64 MP4 up to 64 MiB. Use test data only.",
  task_checkpoint:
    "Save the listed source files at the current revision. For build-ios include main.swift alone or Offset.swift and Seed.swift together.",
  task_resume:
    "Restore files or run the next build or simulator step. New member bookings require an approved maxCents. May incur charges. Reuse the same key for retries.",
  device_release: "Destroy a borrowed worker. Only released confirms cleanup.",
  inbox_read: "Read the synthetic test inbox if the owner allowed it.",
  artifact_read: "Read one private source file or screen by task and revision.",
  session_list:
    "List your own device sessions, active first then newest, at most 50. Each has the device, state, time limit, cost, who has control, and its replay.",
  session_get: "Read one of your own device sessions by task and lease.",
  device_list:
    "List the devices you can use, provider connections and your spending limits. Books nothing.",
  device_route:
    "Read a goal and say which devices it needs, the choice, the reason and the cost. Books nothing. A browser is never an iPhone or Android device.",
  device_start:
    "Create the task, pick the device and book it. Free devices need nothing. A paid device needs the person's approval or their own spending limit, and you cannot approve it: show approval_required to the person. The same key never books twice. Release with device_release.",
  device_next:
    "Report a stage of a device_start task. passed starts the next stage, app_defect books nothing more, infrastructure tries another device, at most twice. The current device is released first.",
};
const ownMacs =
  " On your own connected Mac (macos vm), exec runs a shell command in the ~/shiply folder, and upload and download move files by path. exec stops after 3 minutes. For a build, use exec-start with minutes up to 30, then poll exec-status with its job until exitCode appears. A booking can last up to 120 minutes.";
const connectHint =
  "Connect your own Namespace account in Studio, Connections, to use a cloud Mac.";
const safe = (e: unknown) =>
  e instanceof Fault ? e.message : "OPERATION_FAILED";
const isSession = (name: Command): name is (typeof sessionCommands)[number] =>
  (sessionCommands as readonly string[]).includes(name);
const booksDevice = (name: Command) =>
  name === "device_acquire" || name === "task_resume" || name === "task_run";

export function http(
  ops: Operations,
  config: {
    issuer: string;
    resource: string;
    verify: (
      token: string,
    ) => Promise<
      string | { subject: string; org?: string; link?: Caller["link"] }
    >;
    // Linked computers and the change feed behind the app routes.
    hosts?: HostFleet;
    events?: Events;
    heartbeatMs?: number;
    recheckMs?: number;
    executorEmails?: ReadonlySet<string>;
    executorOrg?: string;
    audit?: (event: Record<string, unknown>) => void;
    allowedOwner?: string;
    teamEmails?: ReadonlySet<string>;
    adminEmails?: ReadonlySet<string>;
    publicAccess?: boolean;
    restrictedOps?: Operations;
    checkFreeTask?: (subject: string, key: string) => void;
    allowBookings?: boolean;
    // Only the owner may use shared paid devices. Free devices and personal
    // accounts stay open to everyone else.
    ownerPaid?: boolean;
    budget?: Pick<Budget, "status">;
    studio?: ReturnType<typeof import("./studio-api.js").studioApi>;
    fleet?: ReturnType<typeof import("./private.js").privateFleet>;
    revision?: string;
    google?: ReturnType<typeof import("./google.js").googlePipes>;
    connections?: Connections;
    links?: Links;
    // Every verified caller, with the role they have right now.
    seen?: (caller: Caller) => void;
    studioOrigin?: string;
  },
) {
  const app = express();
  const root = new URL(config.resource);
  async function authenticate(token: string): Promise<Caller> {
    if (token.startsWith("pbi_")) {
      requireThat(ops.store.included, "UNAUTHORIZED");
      return ops.store.included.authenticate(token);
    }
    if (config.links && token.startsWith("shl_")) return linked(token);
    const identity = await config.verify(token);
    const caller = await resolveCaller(identity, token);
    if (typeof identity !== "string" && identity.link)
      caller.link = identity.link;
    config.seen?.(caller);
    return caller;
  }
  const events = config.events ?? new Events();
  if (ops.store)
    ops.store.onChange = (owner, task, lease) => {
      events.publish(owner, { type: "session", task, lease });
      events.publish(owner, { type: "devices" });
    };
  const sessions = new Sessions(
    ops,
    config.hosts,
    config.studio && ((task) => config.studio!.taskUrl(task)),
  );
  // A linked app acts as its person, with the role that person has now.
  async function linked(token: string): Promise<Caller> {
    const link = await config.links!.authenticate(token);
    const caller = await resolveCaller(
      { subject: link.subject, org: link.org || undefined },
      "",
      link.email,
    );
    if (
      link.role === "viewer" ||
      (link.role === "member" && privileged(caller))
    )
      caller.role = "team";
    caller.link = { id: link.id, scopes: link.scopes };
    config.seen?.(caller);
    return caller;
  }
  async function resolveCaller(
    identity: string | { subject: string; org?: string },
    token: string,
    verified?: string,
  ): Promise<Caller> {
    const caller = await identify(identity, token, verified);
    // A connected account or a linked computer lets this person use their own
    // devices, nothing shared.
    if (
      config.connections?.connected(caller.subject) ||
      config.hosts?.has(caller.subject)
    )
      caller.personal = true;
    return caller;
  }
  async function identify(
    identity: string | { subject: string; org?: string },
    token: string,
    verified?: string,
  ): Promise<Caller> {
    const { subject: sub, org } =
      typeof identity === "string"
        ? { subject: identity, org: undefined }
        : identity;
    // Preserve the existing unscoped namespace. A signed organization gets
    // its own namespace even for an identical WorkOS subject and request key.
    requireThat(!includedOwner(sub), "UNAUTHORIZED");
    const subject = scopedSubject(sub, org);
    const shared =
      config.executorEmails?.size ||
      config.teamEmails?.size ||
      config.adminEmails?.size ||
      config.publicAccess;
    if (config.allowedOwner === undefined) {
      requireThat(!shared, "UNAUTHORIZED");
      return { subject, account: sub, org, role: "owner" };
    }
    // In public mode the verified list is authoritative, including for the
    // provider owner. Removing an address must revoke admin on the next call.
    if (
      sub === config.allowedOwner &&
      !config.publicAccess &&
      !config.adminEmails?.size
    )
      return { subject, account: sub, org, role: "owner" };
    requireThat(shared && config.allowedOwner.trim(), "UNAUTHORIZED");
    const email = verified ?? (await verifiedEmail(config.issuer, token, sub));
    if (config.adminEmails?.has(email))
      return { subject, account: sub, org, role: "admin" };
    if (
      config.publicAccess ||
      (config.executorEmails?.has(email) && org === config.executorOrg)
    )
      return { subject, account: sub, org, role: "member" };
    requireThat(config.teamEmails?.has(email), "UNAUTHORIZED");
    return { subject, account: sub, org, role: "team" };
  }
  const bookingsDisabled = (name: Command) =>
    booksDevice(name) &&
    (config.publicAccess ||
    config.adminEmails?.size ||
    config.executorEmails?.size
      ? config.allowBookings !== true || !config.budget
      : config.allowBookings === false);
  const closedTo = (caller: Caller) =>
    config.ownerPaid && caller.account !== config.allowedOwner
      ? ops.subscriptions?.active(digest(caller.subject))
        ? planReason
        : "paid devices are for the owner"
      : undefined;
  const spending = (caller: Caller) => {
    if (caller && includedOwner(caller.subject)) {
      try {
        return { usage: ops.store.included!.usage(caller.subject) };
      } catch {
        return { usage: null };
      }
    }
    if (!caller || !privileged(caller) || !config.budget) return;
    try {
      return { spending: config.budget.status() };
    } catch {
      // A reporting failure must never turn a completed booking into a retry.
      return { spending: null };
    }
  };
  const explain = (caller: Caller, e: unknown) => ({
    error: safe(e),
    ...spending(caller),
    ...(includedOwner(caller.subject) && safe(e).startsWith("INCLUDED_")
      ? { nextStep: includedHint(safe(e)) }
      : !privileged(caller)
        ? guidance(caller, bookingsDisabled("device_acquire"), {}, safe(e))
        : {}),
  });
  // Who is asking, and whether shared paid bookings are open to them.
  const startContext = (caller: Caller): StartContext => {
    let personalOnly: string | undefined =
      caller.role === "team" && caller.personal
        ? "member action restricted"
        : closedTo(caller);
    let paid = !bookingsDisabled("device_acquire");
    if (config.budget || caller.role === "member")
      try {
        config.budget!.status();
      } catch {
        paid = false;
      }
    const member =
      caller.role === "member" || (caller.role === "team" && caller.personal)
        ? { budget: config.budget }
        : undefined;
    return {
      // A team caller only ever reaches their own Mac.
      ops:
        caller.role === "team" || !permitted(caller, "device_act")
          ? (config.restrictedOps ?? ops)
          : ops,
      owner: caller.subject,
      member,
      paid,
      personalOnly,
      connections: config.connections,
      connectUrl: config.studioOrigin
        ? config.studioOrigin + "/dashboard#connections"
        : undefined,
    };
  };
  const dispatch = async (
    caller: Caller,
    name: Command,
    args: unknown,
    freshOnly: boolean,
    studioView: boolean,
  ): Promise<Record<string, unknown>> => {
    requireThat(permitted(caller, name), "TEAM_ACCESS_RESTRICTED");
    if (name === "session_list" || name === "session_get") {
      requireScope(caller, "devices");
      if (name === "session_get") {
        const input = schemas.session_get.safeParse(args);
        requireThat(input.success, "INVALID_INPUT");
        return sessions.get(caller, input.data.task, input.data.lease);
      }
      const input = schemas.session_list.safeParse(args ?? {});
      requireThat(input.success, "INVALID_INPUT");
      return sessions.list(caller, input.data.limit);
    }
    const run =
      name === "task_run" ? schemas.task_run.safeParse(args) : undefined;
    if (run) {
      requireThat(run.success, "INVALID_INPUT");
      const prior = ops.priorRun(caller.subject, run.data);
      if (prior) return { ...prior, ...spending(caller) };
    }
    if (name === "task_run")
      requireThat(!ops.policy?.stopped(), "BOOKINGS_STOPPED");
    if (isSession(name)) {
      if (
        !privileged(caller) &&
        name === "device_start" &&
        config.checkFreeTask
      ) {
        const input = schemas.device_start.safeParse(args);
        if (input.success) config.checkFreeTask(caller.subject, input.data.key);
      }
      const result = await sessionCall(startContext(caller), name, args);
      return { ...result, ...spending(caller) };
    }
    // Free devices stay open when the shared switches are off.
    const free = ops.hasFree(caller.subject);
    // Someone with their own Mac keeps it when shared bookings are off or
    // the shared budget is broken. Only that Mac stays open to them.
    requireThat(
      caller.personal || free || !bookingsDisabled(name),
      "BOOKINGS_DISABLED",
    );
    let personalOnly: string | undefined =
      caller.role === "team" && caller.personal
        ? "member action restricted"
        : (caller.personal || free) && bookingsDisabled("device_acquire")
          ? "shared bookings are disabled"
          : closedTo(caller);
    if (!privileged(caller) && name === "task_create" && config.checkFreeTask) {
      const input = schemas.task_create.safeParse(args);
      if (input.success) config.checkFreeTask(caller.subject, input.data.key);
    }
    if (caller.role === "member" && booksDevice(name)) {
      try {
        config.budget!.status();
      } catch {
        requireThat(caller.personal || free, "BUDGET_UNAVAILABLE");
        if (personalOnly === planReason) personalOnly = undefined;
        personalOnly ??= "shared budget unavailable";
      }
    } else if (caller.personal && config.budget && !personalOnly) {
      try {
        config.budget.status();
      } catch {
        personalOnly = "shared budget unavailable";
      }
    }
    if (run?.success) {
      const result = await guided(
        (op, body) => call(caller, op, body, op === "device_acquire"),
        run.data,
      );
      return { ...result, ...spending(caller) };
    }
    // A team caller only ever reaches their own Mac, through the restricted
    // service, whatever else they are granted.
    const service =
      caller.role === "team" || !permitted(caller, "device_act")
        ? (config.restrictedOps ?? ops)
        : ops;
    const member =
      caller.role === "member" || (caller.role === "team" && caller.personal)
        ? { budget: config.budget }
        : undefined;
    const result = await service.call(
      caller.subject,
      name,
      args,
      member,
      freshOnly,
      studioView,
      personalOnly,
      // A linked app never spends on a number it chose itself.
      caller.link
        ? { strict: true, paidOff: !!bookingsDisabled("device_acquire") }
        : undefined,
    );
    // Both guided and direct commands pass here. A storage failure must
    // never replay a provider operation or prevent release.
    if (
      config.studio &&
      name === "device_act" &&
      "base64" in result &&
      typeof result.base64 === "string"
    ) {
      const { task, lease, action } = schemas.device_act.parse(args);
      if (action.type === "screen") {
        try {
          config.studio.saveFrame(caller, task, lease, result.base64);
        } catch {
          // A preview is optional. Never retry the device action to store it.
        }
      }
      if (action.type === "record" && action.state === "stop") {
        let recordingId: string | null = null;
        try {
          recordingId = config.studio.saveRecording(
            caller.account,
            caller.org,
            task,
            lease,
            result.base64,
          );
        } catch {
          /* Preserve the original transient recording for the caller. */
        }
        return { ...result, recordingId, ...spending(caller) };
      }
    }
    if (member && "offers" in result && result.offers) {
      const request = schemas.device_plan.parse(args);
      result.offers = result.offers.map((o) =>
        // Their own Mac keeps its shell and its price details.
        o.personal
          ? o
          : {
              ...masked(o),
              target: {
                ...o.target,
                capabilities: o.target.capabilities.filter((c) => c !== "exec"),
              },
              reason:
                o.reason ??
                (request.capabilities.includes("exec")
                  ? "member action restricted"
                  : null),
            },
      );
      result.selected = result.offers.find((o) => !o.reason) ?? null;
      // Already worded for a member. Only the shell rule above can change it.
      if ("decision" in result && request.capabilities.includes("exec")) {
        const basis = result.decision?.basis;
        const again = decide(result.offers, result.selected, {
          ...request,
          typicalSeconds:
            basis?.source === "history" ? basis.seconds : undefined,
        });
        // A reused device keeps its comparison with a new booking.
        if (again?.kind !== "reuse") result.decision = again;
      }
      if ("summary" in result)
        result.summary = preflightSummary(
          result.offers,
          result.selected,
          request,
          result.decision ?? null,
        );
    }
    // Someone with no Namespace account yet can be told how to get a Mac.
    const hint =
      config.connections &&
      !caller.personal &&
      name === "device_plan" &&
      "offers" in result &&
      (({ os, kind, capabilities }) =>
        os === "macos" &&
        kind === "vm" &&
        capabilities.every((c) => namespaceCapabilities.includes(c)))(
        schemas.device_plan.parse(args),
      )
        ? { connect: connectHint }
        : {};
    const advice =
      "offers" in result || "revision" in result
        ? guidance(caller, bookingsDisabled("device_acquire"), {
            ...result,
            ...hint,
          })
        : {};
    return { ...result, ...hint, ...spending(caller), ...advice };
  };
  const call = async (
    caller: Caller,
    name: Command,
    args: unknown,
    freshOnly = false,
    studioView = false,
  ) => {
    let outcome = "OK";
    try {
      const result = await dispatch(caller, name, args, freshOnly, studioView);
      if (typeof result.state === "string") outcome = result.state;
      if (includedOwner(caller.subject))
        return { ...result, ...spending(caller) };
      if (
        config.studio &&
        [
          "task_create",
          "task_status",
          "task_run",
          "device_acquire",
          "task_resume",
          "device_release",
          "device_start",
          "device_next",
        ].includes(name)
      ) {
        if (result.session && typeof result.task === "string")
          result.session = {
            ...(result.session as object),
            viewerUrl: config.studio.taskUrl(result.task),
          };
        const task = result.task ?? (args as { task?: string })?.task;
        if (typeof task === "string")
          return { ...result, viewerUrl: config.studio.taskUrl(task) };
      }
      return result;
    } catch (e) {
      outcome = safe(e);
      throw e;
    } finally {
      const task = (args as { task?: unknown } | null)?.task;
      config.audit?.({
        at: Date.now(),
        subject: digest(caller.subject),
        role: caller.role,
        operation: Object.hasOwn(schemas, name) ? name : "unknown",
        task: typeof task === "string" ? digest(task) : undefined,
        outcome,
        ...(caller.personal ? { personal: true } : {}),
      });
    }
  };
  app.disable("x-powered-by");
  if (config.studio)
    app.use(
      "/studio-api",
      (req, res, next) => {
        if (req.headers.host !== root.host) return res.sendStatus(403);
        res.locals.studioAccess = async (
          identity: import("./studio-auth.js").Identity,
          member: import("./studio-auth.js").Member,
        ) => {
          requireThat(config.allowedOwner, "UNAUTHORIZED");
          const caller = await resolveCaller(
            { subject: identity.subject, org: identity.org || undefined },
            "",
            member.email,
          );
          // The server's owner and admins, whatever their workspace role.
          const admin = privileged(caller);
          if (
            member.role === "viewer" ||
            (member.role === "member" && privileged(caller))
          )
            caller.role = "team";
          config.seen?.(caller);
          return {
            subject: caller.subject,
            execute: permitted(caller, "device_act"),
            // Their own free devices, for the person who booked them.
            ownView: (request: unknown) =>
              ops.view(caller.subject, true, request),
            admin,
            view:
              privileged(caller) && caller.account === config.allowedOwner
                ? (request: unknown) => ops.view(caller.subject, true, request)
                : undefined,
            // The shared booking right only. A team caller's own Mac is not it.
            book:
              caller.role !== "team" &&
              permitted(caller, "device_acquire") &&
              !bookingsDisabled("device_acquire"),
            run: (name: Command, args: unknown) =>
              call(caller, name, args, false, true),
          };
        };
        next();
      },
      config.studio,
    );
  app.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (
      req.headers.host !== root.host ||
      (req.headers.origin && req.headers.origin !== root.origin)
    ) {
      res.sendStatus(403);
      return;
    }
    next();
  });
  app.get("/healthz", (_, res) => {
    res.json({ ok: true, revision: config.revision });
  });
  const discovery = "/.well-known/oauth-protected-resource/mcp";
  app.get([discovery, "/.well-known/oauth-protected-resource"], (_, res) => {
    res.json({
      resource: config.resource,
      authorization_servers: [config.issuer],
      scopes_supported: ["openid", "profile", "email", "offline_access"],
      resource_name: "Agent Devices",
    });
  });
  if (ops.store?.included) {
    const router = express.Router();
    router.post("/", express.json({ limit: "4kb" }), async (req, res) => {
      res.set("Cache-Control", "no-store");
      try {
        requireThat(
          typeof req.body?.proof === "string" &&
            Object.keys(req.body).length === 1,
          "UNAUTHORIZED",
        );
        res.json(await ops.store.included!.exchange(req.body.proof));
      } catch {
        res.status(401).json({ error: "UNAUTHORIZED" });
      }
    });
    router.use(((_e, _req, res, _next) =>
      res
        .status(400)
        .json({ error: "INVALID_INPUT" })) as express.ErrorRequestHandler);
    app.use("/link/included", router);
  }
  if (config.links) app.use("/link", linkRoutes(config.links));
  // Called by Polar. Its signature covers the exact bytes.
  if (ops.subscriptions)
    app.post(
      "/billing/webhook",
      express.raw({ type: () => true, limit: "1mb" }),
      async (req, res) => {
        try {
          const known = await ops.subscriptions!.webhook(
            {
              id: req.get("webhook-id"),
              at: req.get("webhook-timestamp"),
              signature: req.get("webhook-signature"),
            },
            Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
          );
          res.sendStatus(known ? 202 : 403);
        } catch {
          // Polar sends it again.
          res.sendStatus(503);
        }
      },
    );
  if (config.fleet)
    app.post("/runner", express.json({ limit: "12mb" }), (req, res) => {
      try {
        res.json(
          config.fleet!.poll(
            req.headers.authorization ?? "",
            req.body,
            ops.activePeers(),
          ),
        );
      } catch {
        res.sendStatus(403);
      }
    });
  app.use(async (req, res, next) => {
    try {
      const token = /^Bearer (\S+)$/i.exec(
        req.headers.authorization ?? "",
      )?.[1];
      if (!token) throw Error();
      res.locals.caller = await authenticate(token);
    } catch (e) {
      const reason = safe(e);
      // Not a 401: the app must keep its link while WorkOS does not answer.
      if (reason === "IDENTITY_UNAVAILABLE") {
        res.status(503).json({ error: reason });
        return;
      }
      res
        .set(
          "WWW-Authenticate",
          `Bearer resource_metadata="${root.origin + discovery}"`,
        )
        .status(401)
        .json({
          error:
            reason === "LINK_REVOKED" || reason === "TOKEN_EXPIRED"
              ? reason
              : "UNAUTHORIZED",
        });
      return;
    }
    next();
  });
  app.use(
    "/api/v1",
    sessionRoutes({
      ops,
      sessions,
      events,
      hosts: config.hosts,
      authenticate,
      heartbeatMs: config.heartbeatMs,
      recheckMs: config.recheckMs,
    }),
  );
  app.use(express.json({ limit: "256kb" }));
  // These predate linked apps and have no scope, so no link reaches them.
  app.use(["/viewer", "/api/v1/google"], (_req, res, next) => {
    if (res.locals.caller.link)
      return void res.status(403).json({ error: "SCOPE_REQUIRED" });
    next();
  });
  const devices: express.RequestHandler = (_req, res, next) => {
    try {
      requireScope(res.locals.caller, "devices");
    } catch (e) {
      return void res.status(403).json({ error: safe(e) });
    }
    next();
  };
  app.post("/viewer", async (req, res) => {
    const caller: Caller = res.locals.caller;
    try {
      requireThat(privileged(caller), "DENIED");
      res.json(
        await ops.view(
          caller.subject,
          caller.role === "owner" || caller.account === config.allowedOwner,
          req.body,
        ),
      );
    } catch (e) {
      res
        .status(e instanceof Fault && e.message === "BUSY" ? 409 : 403)
        .json({ error: "UNAVAILABLE" });
    }
  });
  if (config.google && config.allowedOwner) {
    const google = config.google;
    app.post("/api/v1/google/:action", async (req, res) => {
      const caller: Caller = res.locals.caller;
      if (caller.account !== config.allowedOwner || !privileged(caller)) {
        res.sendStatus(403);
        return;
      }
      const action = req.params.action;
      if (
        (action !== "connect" && action !== "check") ||
        !req.is("application/json") ||
        !req.body ||
        Array.isArray(req.body) ||
        Object.keys(req.body).length
      ) {
        res.sendStatus(400);
        return;
      }
      try {
        res.json(await google[action](caller.account));
      } catch {
        res.status(502).json({ error: "GOOGLE_UNAVAILABLE" });
      }
    });
  }
  // Only an app the person linked with the spend scope. Never an MCP tool.
  app.post("/api/v1/spend/approve", (req, res) => {
    const caller: Caller = res.locals.caller;
    if (!caller.link?.scopes.has("spend")) return res.sendStatus(403);
    let outcome = "OK";
    try {
      res.json(approve(startContext(caller), req.body));
    } catch (e) {
      outcome = safe(e);
      res.status(e instanceof Fault ? 400 : 502).json(explain(caller, e));
    } finally {
      config.audit?.({
        at: Date.now(),
        subject: digest(caller.subject),
        role: caller.role,
        operation: "spend_approve",
        outcome,
      });
    }
  });
  app.post("/api/v1/:operation", devices, async (req, res) => {
    try {
      res.json(
        await call(
          res.locals.caller,
          req.params.operation as Command,
          req.body,
        ),
      );
    } catch (e) {
      res
        .status(e instanceof Fault ? 400 : 502)
        .json(explain(res.locals.caller, e));
    }
  });
  app.post("/mcp", devices, async (req, res) => {
    const server = new McpServer({ name: "agent-devices", version: "0.1.0" });
    const caller: Caller = res.locals.caller;
    const studio = config.studio;
    if (
      studio?.qaEnabled() &&
      caller.account === config.allowedOwner &&
      privileged(caller)
    ) {
      server.registerTool(
        "qa_humboldt",
        {
          description:
            "Start the fixed synthetic Huerta Humboldt demo on isolated Linux browsers. Returns a private Studio viewer URL immediately. Paths only select a simulated native plan. No paid bookings.",
          inputSchema: change,
        },
        async (args) => {
          const job = studio.runLinux(caller.account, caller.org, args);
          if (!job)
            return {
              isError: true,
              content: [
                { type: "text", text: "Linux run unavailable or at capacity" },
              ],
            };
          return {
            content: [{ type: "text", text: JSON.stringify(job) }],
            structuredContent: job,
          };
        },
      );
    }
    for (const name of Object.keys(schemas) as Command[]) {
      // A guessed hidden command receives the same actionable denial as REST.
      if (
        !permitted(res.locals.caller, name) &&
        !(req.body?.method === "tools/call" && req.body.params?.name === name)
      )
        continue;
      const own = caller.personal && name === "device_act" ? ownMacs : "";
      const paidOnly = ops.hasFree(caller.subject)
        ? "Paid bookings"
        : "Bookings";
      const description =
        bookingsDisabled(name) && !caller.personal
          ? `${descriptions[name]}${own} ${paidOnly} are disabled on this server.`
          : descriptions[name] + own;
      server.registerTool(
        name,
        { description, inputSchema: schemas[name] },
        async (args: unknown) => {
          try {
            const result = await call(res.locals.caller, name, args);
            // A screenshot of their own Mac goes as a picture an agent can
            // see, not as base64 text. Only that result carries a size.
            const { base64, width, height } = result;
            if (typeof base64 === "string" && typeof width === "number")
              return {
                content: [
                  {
                    type: "image" as const,
                    data: base64,
                    mimeType: base64.startsWith("/9j/")
                      ? "image/jpeg"
                      : "image/png",
                  },
                  {
                    type: "text" as const,
                    text: `${width}x${height} ${base64.startsWith("/9j/") ? "JPEG" : "PNG"}. tap, drag and scroll coordinates are pixels of this image.`,
                  },
                ],
                structuredContent: { width, height },
              };
            return {
              content: [
                { type: "text" as const, text: JSON.stringify(result) },
              ],
              structuredContent: { ...result },
              ...(name === "task_run" && result.state !== "completed"
                ? { isError: true }
                : {}),
            };
          } catch (e) {
            const content = [{ type: "text" as const, text: safe(e) }];
            const report = privileged(res.locals.caller)
              ? spending(res.locals.caller)
              : explain(res.locals.caller, e);
            if (report)
              content.push({ type: "text", text: JSON.stringify(report) });
            return { isError: true, content };
          }
        },
      );
    }
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all("/mcp", (_, res) => {
    res.sendStatus(405);
  });
  app.use(((err, req, res, next) => {
    if (!res.headersSent)
      res
        .status(400)
        .json({ error: "BAD_REQUEST", ...spending(res.locals.caller) });
  }) as express.ErrorRequestHandler);
  return app;
}
