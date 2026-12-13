#!/usr/bin/env node
import { schemas, type Command } from "./schema.js";
import { Fault, requireThat } from "./provider.js";
import { handoff } from "./handoff.js";

async function main() {
  const [name, body, ...extra] = process.argv.slice(2);
  if (!name || name === "--help") {
    console.log(
      "devices handoff WORD RUN_KEY [--allow-charges]\ndevices <operation> <JSON>\n" +
        Object.keys(schemas).join("\n"),
    );
    return;
  }
  const recipe = name === "handoff";
  requireThat(
    body &&
      (recipe
        ? extra.length === 1 ||
          (extra.length === 2 && extra[1] === "--allow-charges")
        : Object.hasOwn(schemas, name) && !extra.length),
    "Invalid arguments. See --help.",
  );
  const base = new URL(process.env.DEVICES_URL ?? "http://127.0.0.1:8787");
  requireThat(
    base.protocol === "https:" ||
      (base.protocol === "http:" && base.hostname === "127.0.0.1"),
    "HTTPS required",
  );
  const token =
    process.env.DEVICES_TOKEN ??
    (await (await import("./login.js")).login(new URL("/mcp", base)));
  requireThat(token, "Missing DEVICES_TOKEN");
  async function call(operation: Command, args: object) {
    const input = schemas[operation].parse(args);
    const res = await fetch(new URL("/api/v1/" + operation, base), {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
      },
      body: JSON.stringify(input),
    });
    const data = await res.json();
    requireThat(
      res.ok,
      typeof data.error === "string" && /^[A-Z_]+$/.test(data.error)
        ? data.error
        : "Request failed",
    );
    return data;
  }
  const result = recipe
    ? await handoff(call, body, extra[0], extra[1] === "--allow-charges")
    : await call(name as Command, JSON.parse(body));
  console.log(JSON.stringify(result));
}
main().catch((e) => {
  console.error(
    e instanceof Fault ? e.message : "Invalid input or service unavailable",
  );
  process.exitCode = 1;
});
