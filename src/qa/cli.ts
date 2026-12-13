#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { z } from "zod";
import { schemas } from "./contract.js";
import { Engine, type Tool } from "./engine.js";

const tools = Object.keys(schemas) as Tool[];
const usage = `Usage: pnpm qa <tool> <input>
Tools: ${tools.join(", ")}
Input: a JSON file, inline JSON, or - to read JSON from stdin
Stop a run: pnpm qa cancel <runId>`;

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

async function main([name, input]: string[]) {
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
