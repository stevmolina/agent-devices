#!/usr/bin/env node
// Local only. App definitions contain commands to run on this computer, so
// these tools must never be registered in the hosted service (src/http.ts).
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { app, id, schemas, target } from "./contract.js";
import { Engine, type Tool } from "./engine.js";

const descriptions: Record<Tool, string> = {
  qa_app_add:
    "Register an app at an exact 40-character revision, with the commands that reset its synthetic data and start it. Commands run on this computer.",
  qa_case_save:
    "Validate and save a test case: steps, data, checks with expected values, and one recipe per platform. Use ${data.name} in actions and expected values. Add a waitFor action before a check that depends on loading.",
  qa_run:
    "Run cases on targets in the background and return the run id at once. Either send appId, revision, caseIds and targets, or send repeatOf (optionally with another revision) to run the same frozen cases again. Read progress with qa_report.",
  qa_report:
    "Read a run, live or finished: the grid, failures, platform differences and videos. Paths are relative to folder.",
  qa_compare:
    "Compare a run before and after a fix, with both videos aligned by step. Paths are relative to folder.",
};
// MCP needs one object here. The engine applies the exact schema.
const inputs = {
  ...schemas,
  qa_run: z.strictObject({
    appId: id.optional(),
    revision: app.shape.revision.optional(),
    caseIds: z.array(id).min(1).optional(),
    targets: z.array(target).min(1).optional(),
    repeatOf: id.optional(),
  }),
};

const engine = new Engine();
const server = new McpServer({ name: "agent-devices-qa", version: "0.1.0" });
for (const name of Object.keys(schemas) as Tool[])
  server.registerTool(
    name,
    {
      description: descriptions[name],
      inputSchema: inputs[name],
      annotations: {
        readOnlyHint: name === "qa_report" || name === "qa_compare",
      },
    },
    async (args: unknown) => {
      try {
        const result = await engine.call(name, args);
        return {
          content: [{ type: "text" as const, text: JSON.stringify(result) }],
          structuredContent: { ...result },
        };
      } catch (e) {
        const text =
          e instanceof z.ZodError
            ? z.prettifyError(e)
            : e instanceof Error
              ? e.message
              : String(e);
        return { isError: true, content: [{ type: "text" as const, text }] };
      }
    },
  );
await server.connect(new StdioServerTransport());
