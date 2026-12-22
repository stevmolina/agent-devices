import express from "express";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { http } from "../src/http.js";
import { Operations } from "../src/operations.js";
import { Registry, type Provider, type Target } from "../src/provider.js";
import { Connections } from "../src/connections.js";
import { Store } from "../src/store.js";
import { studioApi } from "../src/studio-api.js";
import { createStudio } from "../src/studio-web.js";

function exampleProviders(fake: Provider): Provider[] {
  const phone: Target["capabilities"] = ["screen", "tap", "input"];
  const android = (kind: "emulator" | "container"): Target => ({
    os: "android",
    kind,
    model: "phone",
    capabilities: phone,
  });
  const linux: Target = { os: "linux", kind: "vm", capabilities: ["files"] };
  return [
    {
      ...fake,
      id: "instabox",
      targets: [
        {
          ...android("container"),
          limits: { abis: ["x86_64"], playServices: false },
        },
        linux,
      ],
      rate: undefined,
    },
    {
      ...fake,
      id: "limrun",
      targets: [
        android("emulator"),
        { os: "ios", kind: "simulator", model: "iphone", capabilities: phone },
      ],
      rate: undefined,
    },
    {
      ...fake,
      id: "agent-computer",
      targets: [linux],
      rate: undefined,
    },
  ];
}

export async function fixture(
  port = 0,
  frames: Buffer[] = [],
  huerta?: Parameters<typeof studioApi>[4],
  runner?: Parameters<typeof studioApi>[5],
  personal?: {
    connections: (store: Store, dir: string) => Connections;
    audit?: (event: Record<string, unknown>) => void;
  },
  // Simulated InstaBox, Limrun and Agent Computer offers instead of the one
  // free provider, to show how Shiply chooses. Nothing is real or charged.
  examples = false,
  fixtureId = "fixture",
) {
  const dir = mkdtempSync(join(tmpdir(), "studio-test-"));
  const store = new Store(dir);
  const stats = {
    acquired: 0,
    released: 0,
    taps: 0,
    removed: false,
    disabled: false,
    failRelease: false,
    offline: false,
  };
  const fake: Provider = {
    id: fixtureId,
    targets: [
      {
        os: "ios",
        kind: "simulator",
        model: "iphone",
        capabilities: ["screen", "tap", "input", "record"],
      },
      {
        os: "android",
        kind: "emulator",
        model: "phone",
        capabilities: ["screen", "tap", "input", "record"],
      },
    ],
    rate: () => ({ fixedCents: 0, source: "Test only" }),
    async acquire() {
      stats.acquired++;
      return randomUUID();
    },
    async act(_, action) {
      if (action.type === "screen")
        return {
          data:
            frames[stats.taps % frames.length] ??
            Buffer.from(
              "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
              "base64",
            ),
        };
      if (action.type === "record" && action.state === "stop")
        return { data: readFileSync("studio/preview/assets/after.mp4") };
      if (action.type === "tap" || action.type === "type") stats.taps++;
      return {};
    },
    async release() {
      if (stats.failRelease) return false;
      stats.released++;
      return true;
    },
  };
  const registry = new Registry(examples ? exampleProviders(fake) : [fake]);
  const ops = new Operations(store, () => registry);
  const app = express();
  const server = app.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error();
  const base = "http://127.0.0.1:" + address.port;
  const connections = personal?.connections(store, dir);
  const studio = studioApi(
    base,
    ":memory:",
    {
      client: "fixture",
      async exchange(code) {
        const [subject, org = ""] = code.split(".");
        return {
          subject,
          org,
          sid: randomUUID(),
          expires: Date.now() + (subject === "expired" ? -1 : 3600000),
        };
      },
      async member({ subject }) {
        return stats.removed
          ? null
          : {
              email: subject + "@example.test",
              role: subject === "alice" ? "owner" : "viewer",
            };
      },
      async revoke() {},
    },
    store,
    huerta,
    runner,
    undefined,
    connections,
    personal?.audit,
  );
  const api = http(ops, {
    studio,
    issuer: "https://example.test",
    resource: base + "/mcp",
    allowedOwner: "alice",
    teamEmails: new Set(["bob@example.test"]),
    get allowBookings() {
      return !stats.disabled;
    },
    verify: async (token) => {
      if (!port && token === "test-owner") return "alice";
      throw Error();
    },
  });
  app.use((req, res, next) =>
    req.headers.host !== new URL(base).host ? res.sendStatus(403) : next(),
  );
  app.use("/studio-api", (req, res, next) => {
    if (stats.offline && req.originalUrl.startsWith("/studio-api/live"))
      return res.sendStatus(503);
    req.url = req.originalUrl;
    api(req, res, next);
  });
  if (!port)
    app.use("/api", (req, res, next) => {
      req.url = req.originalUrl;
      api(req, res, next);
    });
  app.use(createStudio());
  const sweep = setInterval(() => void ops.sweep(), 5000);
  return {
    base,
    app,
    stats,
    store,
    ops,
    connections,
    close() {
      clearInterval(sweep);
      server.close();
      connections?.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

// pnpm exec tsx test/studio-fixture.ts [port]
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const port = Number(process.argv[2] ?? 4173);
  const { base, app, stats } = await fixture(
    port,
    [readFileSync("studio/preview/assets/humboldt-android.png")],
    undefined,
    undefined,
    undefined,
    true,
  );
  // Signs the browser in as the sample owner. The fixture accepts any code.
  app.get("/local-login", async (_req, res) => {
    const begin = await fetch(base + "/studio-api/login?view=live", {
      redirect: "manual",
    });
    const state = new URL(begin.headers.get("location")!).searchParams.get(
      "state",
    );
    res.set("Set-Cookie", begin.headers.getSetCookie());
    res.redirect("/studio-api/callback?code=alice&state=" + state);
  });
  // Shows the error and no-booking states: /local-state?offline=1&disabled=1
  app.get("/local-state", (req, res) => {
    stats.offline = req.query.offline === "1";
    stats.disabled = req.query.disabled === "1";
    res.json({ offline: stats.offline, disabled: stats.disabled });
  });
  console.log("Local test, No charges. Open " + base + "/local-login");
}
