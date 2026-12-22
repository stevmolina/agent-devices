#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { z } from "zod";
import { schemas } from "./contract.js";
import { Engine, type Tool } from "./engine.js";
import { InputError, Store } from "./store.js";
import { exportBoardFolder, parseUiArgs, runUiQa, uiUsage } from "./ui.js";

const tools = Object.keys(schemas) as Tool[];
const usage = `Usage: pnpm qa <tool> <input>
Tools: ${tools.join(", ")}
Input: a JSON file, inline JSON, or - to read JSON from stdin
Stop a run: pnpm qa cancel <runId>
Files for the QA board: pnpm qa board <runId> [runId to compare]
One-command UI QA: pnpm qa ui --app <id> --revision <40hex> --case <caseId>
${uiUsage}`;

async function work(runId: string) {
  const stop = new AbortController();
  for (const name of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
    process.on(name, () => stop.abort());
  // A stray driver error must not end the run and leave its server behind.
  process.on("unhandledRejection", (e) => console.error("Stray rejection", e));
  process.on("uncaughtException", (e) => console.error("Stray error", e));
  try {
    await new Engine().execute(runId, stop.signal);
  } catch (e) {
    console.error(e);
    process.exit(1);
  }
  process.exit(0); // A driver may leave handles open.
}

// Writes one JSON and its videos, ready for Import results in the QA board.
async function exportBoard(ids: string[]) {
  const store = new Store();
  const runs = await Promise.all(ids.map((id) => store.run(id)));
  if (runs.some((run) => run.status === "running"))
    throw new InputError("The run has not finished yet");
  return exportBoardFolder(store, ids, runs);
}

async function main([name, input, ...more]: string[]) {
  if (name === "ui") {
    try {
      const opts = parseUiArgs([input, ...more].filter(Boolean) as string[]);
      const result = await runUiQa(opts);
      console.log(opts.json ? JSON.stringify(result, null, 2) : result.text);
      process.exitCode = result.exitCode;
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      process.exitCode = 3;
    }
    return;
  }
  if (name === "board" && input)
    return console.log(
      JSON.stringify(
        await exportBoard([...new Set([input, ...more])]),
        null,
        2,
      ),
    );
  if (name === "work" && input) return work(input);
  if (name === "cancel" && input)
    return console.log(JSON.stringify(await new Engine().cancel(input)));
  if (!tools.includes(name as Tool) || !input) throw new Error(usage);
  const text = input.trimStart().startsWith("{")
    ? input
    : readFileSync(input === "-" ? 0 : input, "utf8");
  const result = await new Engine().call(name as Tool, JSON.parse(text));
  console.log(JSON.stringify(result, null, 2));
}

main(process.argv.slice(2)).catch((e) => {
  console.error(e instanceof z.ZodError ? z.prettifyError(e) : e.message);
  process.exitCode = 1;
});
