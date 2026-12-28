#!/usr/bin/env node
import { schemas, type Command } from "./schema.js";
import { Fault, requireThat } from "./provider.js";
import { handoff } from "./handoff.js";
import { linkedUrl, linkLogin, linkToken } from "./link-login.js";

async function preview(ms: number) {
  console.error(
    `Offset is ready. Open the new simulator in your private Limrun console. Press Enter to release early. Closing in ${Math.ceil(ms / 1000)}s.`,
  );
  await new Promise<void>((resolve) => {
    function done() {
      clearTimeout(timer);
      process.stdin.removeListener("data", done);
      process.stdin.pause();
      process.removeListener("SIGINT", done);
      process.removeListener("SIGTERM", done);
      resolve();
    }
    const timer = setTimeout(done, ms);
    process.once("SIGINT", done);
    process.once("SIGTERM", done);
    if (process.stdin.isTTY) process.stdin.once("data", done);
  });
}

function safeUrl(value: string) {
  const url = new URL(value);
  requireThat(
    url.protocol === "https:" ||
      (url.protocol === "http:" && url.hostname === "127.0.0.1"),
    "HTTPS required",
  );
  return url;
}

async function main() {
  const [name, body, ...extra] = process.argv.slice(2);
  if (!name || name === "--help") {
    console.log(
      "devices login\ndevices google connect|check\ndevices view <bindings-JSON>\ndevices studio WORD RUN_KEY [--allow-charges [--try]]\ndevices handoff WORD RUN_KEY [--allow-charges]\ndevices <operation> <JSON>\n" +
        Object.keys(schemas).join("\n") +
        "\n\nOptional model for device_plan, device_acquire, and task_resume.destination:\n" +
        "iOS simulator: iphone (default), ipad, watch\n" +
        "Android emulator: phone (default), tablet, foldable",
    );
    return;
  }
  if (name === "login") {
    requireThat(!body, "Invalid arguments. See --help.");
    return linkLogin(
      safeUrl(process.env.DEVICES_URL ?? "https://devices.mcpbox.dev").origin,
    );
  }
  const recipe = name === "handoff" || name === "studio";
  requireThat(
    body &&
      (recipe
        ? extra.length === 1 ||
          (extra[1] === "--allow-charges" &&
            (extra.length === 2 ||
              (name === "studio" &&
                extra.length === 3 &&
                extra[2] === "--try")))
        : ((name === "google" && (body === "connect" || body === "check")) ||
            name === "view" ||
            Object.hasOwn(schemas, name)) &&
          !extra.length),
    "Invalid arguments. See --help.",
  );
  // A link cannot open the viewer or the Google connection.
  const linkable = name !== "view" && name !== "google";
  const base = safeUrl(
    process.env.DEVICES_URL ?? linkedUrl() ?? "http://127.0.0.1:8787",
  );
  const token =
    process.env.DEVICES_TOKEN ??
    (linkable ? await linkToken(base.origin) : undefined) ??
    (await (await import("./login.js")).login(new URL("/mcp", base)));
  requireThat(token, "Missing DEVICES_TOKEN");
  if (name === "google") {
    const response = await fetch(new URL("/api/v1/google/" + body, base), {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
      },
      body: "{}",
      signal: AbortSignal.timeout(20000),
    });
    requireThat(response.ok, "Google connection unavailable");
    const result = await response.json();
    if (body === "check") {
      requireThat(
        result.verified === true,
        "Google access unverified. Run devices google connect.",
      );
      console.log("Google verified via WorkOS Pipes");
    } else {
      const { consentURL } = await import("./google.js");
      const { execFile } = await import("node:child_process");
      const { promisify } = await import("node:util");
      await promisify(execFile)(
        process.platform === "darwin" ? "/usr/bin/open" : "xdg-open",
        [consentURL(result.url)],
      );
      console.log(
        "Confirm your account in the browser, then run devices google check.",
      );
    }
    return;
  }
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
    if (!res.ok && typeof data.nextStep === "string")
      console.error(data.nextStep);
    for (const window of ["daily", "monthly"]) {
      const status = data.spending?.[window];
      if (status?.warnings?.length || status?.denied) {
        const { reservedCents, limitCents } = status;
        if (
          Number.isSafeInteger(reservedCents) &&
          Number.isSafeInteger(limitCents)
        )
          console.error(
            `Spending alert. ${window} reservations $${(reservedCents / 100).toFixed(2)} of $${(limitCents / 100).toFixed(2)} USD.`,
          );
      }
    }
    requireThat(
      res.ok,
      typeof data.error === "string" && /^[A-Z_]+$/.test(data.error)
        ? data.error
        : "Request failed",
    );
    return data;
  }
  if (name === "view") {
    const { serveViewer } = await import("./viewer.js");
    const { origin, key, watchCode } = await serveViewer(
      JSON.parse(body),
      call,
      async (input) => {
        const response = await fetch(new URL("/viewer", base), {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(15000),
          headers: {
            authorization: "Bearer " + token,
            "content-type": "application/json",
          },
          body: JSON.stringify(input),
        });
        requireThat(response.ok, response.status === 409 ? "BUSY" : "DENIED");
        return response.json();
      },
    );
    console.error(
      "Private viewer (do not share). Ctrl+C stops viewing only.\n" +
        origin +
        "/live#" +
        key +
        "\nDashboard → Live devices → Connect viewer (private, read-only code)\n" +
        watchCode,
    );
    return;
  }
  const result = recipe
    ? await handoff(
        call,
        body,
        extra[0],
        extra[1] === "--allow-charges",
        name === "studio" ? "studio" : "marker",
        extra[2] === "--try" ? preview : undefined,
      )
    : await call(name as Command, JSON.parse(body));
  console.log(JSON.stringify(result));
  if (name === "task_run" && result.state !== "completed") process.exitCode = 1;
}
main().catch((e) => {
  console.error(
    e instanceof Fault ? e.message : "Invalid input or service unavailable",
  );
  process.exitCode = 1;
});
