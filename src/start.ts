import { z } from "zod";
import { resolve } from "node:path";
import { workOS } from "./auth.js";
import { computer } from "./computer.js";
import { http } from "./http.js";
import { offline } from "./offline.js";
import { Operations } from "./operations.js";
import { Fault, Registry, requireThat, type Provider } from "./provider.js";
import { Store, digest } from "./store.js";

async function main() {
  const env = process.env;
  const port = Number(env.PORT ?? 8787);
  const origin = env.DEVICES_URL ?? "http://127.0.0.1:" + port;
  const url = new URL(origin);
  requireThat(
    url.origin === origin &&
      (url.protocol === "https:" || url.hostname === "127.0.0.1"),
    "INVALID_URL",
  );
  const resource = origin + "/mcp";
  const live = env.DEVICES_LIVE === "1";
  let issuer = env.WORKOS_ISSUER;
  // Only the local, no-compute demo can discover the project's public issuer.
  // A live deployment must explicitly pin its own trust root.
  if (!issuer && !live && origin === "http://127.0.0.1:8787") {
    const response = await fetch(
      "https://computer.mcpbox.dev/.well-known/oauth-protected-resource/mcp",
      { redirect: "error", signal: AbortSignal.timeout(10000) },
    );
    requireThat(response.ok, "DISCOVERY_FAILED");
    const meta = await response.json();
    issuer = meta.authorization_servers?.[0];
    requireThat(
      typeof issuer === "string" &&
        new URL(issuer).hostname.endsWith(".authkit.app"),
      "INVALID_ISSUER",
    );
  }
  requireThat(issuer, "Set WORKOS_ISSUER to your AuthKit issuer");
  const verify = await workOS(issuer, resource);
  const providers: Provider[] = [];
  if (live) {
    requireThat(
      env.DEVICES_OWNER,
      "Set DEVICES_OWNER to the WorkOS subject that owns these provider keys",
    );
    if (env.COMPUTER_API_KEY) providers.push(computer(env.COMPUTER_API_KEY));
    if (env.LIM_API_KEY)
      providers.push((await import("./limrun.js")).limrun(env.LIM_API_KEY));
    requireThat(providers.length, "No provider credentials");
  } else providers.push(offline());
  const registry = new Registry(
    providers,
    z
      .record(z.string(), z.string().min(1))
      .parse(JSON.parse(env.DEVICES_ROUTES ?? "{}")),
  );
  const db = new Store(
    resolve(
      env.DEVICES_DATA ?? ".devices",
      live ? "live" : "fixture",
      digest(issuer),
    ),
  );
  const ops = new Operations(db, (owner) => {
    requireThat(!live || owner === env.DEVICES_OWNER, "PROVIDER_UNAVAILABLE");
    return registry;
  });
  const app = http(ops, {
    issuer,
    resource,
    verify: async (token) => {
      const subject = await verify(token);
      requireThat(
        !live || subject === env.DEVICES_OWNER,
        "OWNER_NOT_CONFIGURED",
      );
      return subject;
    },
  });
  const sweep = () =>
    ops
      .sweep()
      .catch(() =>
        console.error("Cleanup failed. Check the coordinator store."),
      );
  await sweep();
  setInterval(sweep, 15000).unref();
  app.listen(port, "127.0.0.1", () =>
    console.log("Agent Devices ready (" + (live ? "live" : "fixture") + ")"),
  );
}
main().catch((e) => {
  console.error(
    e instanceof Fault ? e.message : "Could not start Agent Devices",
  );
  process.exitCode = 1;
});
