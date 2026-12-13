import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { verifyTeamMember } from "./auth.js";
import { Fault, requireThat } from "./provider.js";
import { schemas, type Command } from "./schema.js";
import type { Operations } from "./operations.js";
const descriptions: Record<Command, string> = {
  device_plan:
    "List configured targets and exclusions. Does not check inventory or reserve a device.",
  task_create: "Create a task. Reuse the same key for a retry.",
  task_status: "Read revision, next step, leases and release receipts.",
  device_acquire:
    "Reserve a compatible device. May incur provider charges. Reuse the same key for retries.",
  device_act:
    "Run one supported action. For build-ios, marker writes main.swift and studio writes Offset.swift and Seed.swift. Both take a word. On the verified studio simulator, poster-png reads the latest exported frame as base64.",
  task_checkpoint:
    "Save the listed source files at the current revision. For build-ios include main.swift alone or Offset.swift and Seed.swift together.",
  task_resume:
    "Restore files or run the next build or simulator step. May incur charges. Reuse the same key for retries.",
  device_release: "Destroy a borrowed worker. Only released confirms cleanup.",
  inbox_read: "Read the synthetic test inbox if the owner allowed it.",
  artifact_read: "Read one private source file or screen by task and revision.",
};
const safe = (e: unknown) =>
  e instanceof Fault ? e.message : "OPERATION_FAILED";
const booksDevice = (name: Command) =>
  name === "device_acquire" || name === "task_resume";

export function http(
  ops: Operations,
  config: {
    issuer: string;
    resource: string;
    verify: (token: string) => Promise<string>;
    allowedOwner?: string;
    teamEmails?: ReadonlySet<string>;
    allowBookings?: boolean;
    revision?: string;
  },
) {
  const app = express();
  const root = new URL(config.resource);
  const needsTeamAccess = (subject: string) =>
    config.allowedOwner !== undefined && subject !== config.allowedOwner;
  const teamCommands = new Set<Command>([
    "device_plan",
    "task_create",
    "task_status",
  ]);
  const permitted = (subject: string, name: Command) =>
    !needsTeamAccess(subject) || teamCommands.has(name);
  const call = (owner: string, name: Command, args: unknown) => {
    requireThat(permitted(owner, name), "TEAM_ACCESS_RESTRICTED");
    requireThat(
      config.allowBookings !== false || !booksDevice(name),
      "BOOKINGS_DISABLED",
    );
    return ops.call(owner, name, args);
  };
  app.disable("x-powered-by");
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
  app.use(async (req, res, next) => {
    try {
      const token = /^Bearer (\S+)$/i.exec(
        req.headers.authorization ?? "",
      )?.[1];
      if (!token) throw Error();
      const subject = await config.verify(token);
      if (needsTeamAccess(subject)) {
        requireThat(config.teamEmails?.size, "UNAUTHORIZED");
        await verifyTeamMember(
          config.issuer,
          token,
          subject,
          config.teamEmails,
        );
      }
      res.locals.owner = subject;
    } catch {
      res
        .set(
          "WWW-Authenticate",
          `Bearer resource_metadata="${root.origin + discovery}"`,
        )
        .status(401)
        .json({ error: "UNAUTHORIZED" });
      return;
    }
    next();
  });
  app.use(express.json({ limit: "256kb" }));
  app.post("/api/v1/:operation", async (req, res) => {
    try {
      res.json(
        await call(res.locals.owner, req.params.operation as Command, req.body),
      );
    } catch (e) {
      res.status(e instanceof Fault ? 400 : 502).json({ error: safe(e) });
    }
  });
  app.post("/mcp", async (req, res) => {
    const server = new McpServer({ name: "agent-devices", version: "0.1.0" });
    for (const name of Object.keys(schemas) as Command[]) {
      if (!permitted(res.locals.owner, name)) continue;
      const description =
        config.allowBookings === false && booksDevice(name)
          ? descriptions[name] + " Bookings are disabled on this server."
          : descriptions[name];
      server.registerTool(
        name,
        { description, inputSchema: schemas[name] },
        async (args: unknown) => {
          try {
            const result = await call(res.locals.owner, name, args);
            return {
              content: [
                { type: "text" as const, text: JSON.stringify(result) },
              ],
              structuredContent: { ...result },
            };
          } catch (e) {
            return {
              isError: true,
              content: [{ type: "text" as const, text: safe(e) }],
            };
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
    if (!res.headersSent) res.status(400).json({ error: "BAD_REQUEST" });
  }) as express.ErrorRequestHandler);
  return app;
}
