import express from "express";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { http } from "../src/http.js";
import { Operations } from "../src/operations.js";
import { Registry } from "../src/provider.js";
import { Connections } from "../src/connections.js";
import { Store } from "../src/store.js";
import { studioApi } from "../src/studio-api.js";
import { createStudio } from "../src/studio-web.js";

export async function fixture(
  port = 0,
  frames: Buffer[] = [],
  huerta?: Parameters<typeof studioApi>[4],
  runner?: Parameters<typeof studioApi>[5],
  personal?: {
    connections: (store: Store, dir: string) => Connections;
    audit?: (event: Record<string, unknown>) => void;
  },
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
  };
  const registry = new Registry([
    {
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
    },
  ]);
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
