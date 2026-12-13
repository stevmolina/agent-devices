#!/usr/bin/env node
import { schemas, type Command } from "./schema.js";
import { Fault, requireThat } from "./provider.js";

async function main() {
  const [name, body, ...extra] = process.argv.slice(2);
  if (!name || name === "--help") {
    console.log(
      "devices <operation> <JSON>\n" + Object.keys(schemas).join("\n"),
    );
    return;
  }
  requireThat(
    Object.hasOwn(schemas, name) && body && !extra.length,
    "Expected an operation and one JSON argument. See --help.",
  );
  const input = schemas[name as Command].parse(JSON.parse(body));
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
  const res = await fetch(new URL("/api/v1/" + name, base), {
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
  console.log(JSON.stringify(data));
}
main().catch((e) => {
  console.error(
    e instanceof Fault ? e.message : "Invalid input or service unavailable",
  );
  process.exitCode = 1;
});
