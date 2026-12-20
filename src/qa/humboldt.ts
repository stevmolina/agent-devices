import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { access } from "node:fs/promises";
import type { Server } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import express from "express";
import { testCase, type Driver, type Target } from "./contract.js";
import { Engine, defaultParts } from "./engine.js";
import { Store } from "./store.js";
import { localWeb } from "./web.js";

export const browsers: Target[] = [
  "web-chromium",
  "web-firefox",
  "web-webkit",
  "web-pixel",
  "web-iphone",
  "web-compact",
];
const revision = "27ae31d8fde314a7fb3ab9263129c366edd19dc8";
const id = (value: string) => ({ by: "testId", value });
const text = (value: string) => ({ by: "text", value });
const tap = (value: string) => ({ type: "tap", on: id(value) });
const wait = (on: ReturnType<typeof id>) => ({
  type: "waitFor",
  on,
  state: "visible",
});
const steps = {
  inicio: [wait(id("today.bookRoom")), wait(id("balance.credits"))],
  salas: [tap("today.bookRoom"), wait(id("rooms.room.patio"))],
  precio: [tap("rooms.room.patio"), wait(id("booking.confirm"))],
  reserva: [tap("booking.confirm"), wait(text("Reserva confirmada"))],
  agenda: [tap("booking.home"), wait(id("today.booking.patio"))],
  cancelar: [
    tap("today.booking.patio"),
    tap("booking.cancel"),
    wait(id("booking.cancel.confirm")),
  ],
  reintegro: [tap("booking.cancel.confirm"), wait(text("Reserva cancelada"))],
  saldo: [tap("booking.home"), wait(id("today.bookRoom"))],
};
const checks = {
  inicio: { type: "text", on: id("balance.credits") },
  salas: { type: "visible", on: id("rooms.room.patio") },
  precio: { type: "visible", on: text("Usás 2 créditos. Te quedan 7") },
  sede: { type: "visible", on: text("Humboldt · Sala Patio") },
  horario: { type: "visible", on: text("Hoy, 15 a 16 h · 4 personas") },
  reserva: { type: "visible", on: text("Saldo actual · 7 créditos") },
  agenda: { type: "text", on: id("balance.credits") },
  cancelar: {
    type: "visible",
    on: text("Si cancelás ahora, recuperás 2 créditos."),
  },
  reintegro: { type: "visible", on: text("Reintegro · 2 créditos") },
  saldo: { type: "text", on: id("balance.credits") },
  libre: { type: "count", on: id("today.booking.patio") },
};
const expected: Record<string, string | number> = {
  inicio: "9",
  agenda: "7",
  saldo: "9",
  libre: 0,
};
const patio = testCase.parse({
  id: "patio",
  appId: "huerta-local",
  title: "Sala Patio",
  goal: "Reservar para cuatro y recuperar los dos créditos",
  steps: Object.keys(steps).map((id) => ({ id, title: id })),
  checks: Object.keys(checks).map((id) => ({
    id,
    title: id,
    afterStep: ["horario", "sede"].includes(id)
      ? "precio"
      : id === "libre"
        ? "saldo"
        : id,
    expected: expected[id] ?? true,
  })),
  recipes: { web: { steps, checks } },
});

// Fixed local CLI fixture only. Never accept a command, remote URL or module from a request.
async function fixture() {
  const root = resolve("artifacts/huerta");
  await access(resolve(root, "dist/index.html"));
  const load = (name: string) =>
    import(pathToFileURL(resolve(root, "server", name + ".ts")).href);
  const { Store: World } = await load("store");
  const { api } = await load("index");
  let world: { close(): void } | undefined;
  let backend: Server | undefined;
  const token = randomUUID();
  const app = express();
  app.get("/ready", (_, res) => res.sendStatus(200));
  app.use((req, res, next) => {
    if (req.get("x-shiply-test") !== token) {
      res.sendStatus(403);
      return;
    }
    res.set(
      "Content-Security-Policy",
      "default-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
    );
    next();
  });
  app.use("/api", (req, res) => {
    if (backend) backend.emit("request", req, res);
    else res.sendStatus(503);
  });
  // Expo embeds pnpm paths in the exported font URLs. Mount only that asset directory.
  const fonts = "/assets/node_modules/.pnpm";
  app.use(fonts, express.static(resolve(root, "dist" + fonts)));
  app.use(express.static(resolve(root, "dist")));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing QA port");
  const origin = "http://127.0.0.1:" + address.port;
  const driver: Driver = {
    platform: "web",
    async open(input) {
      world?.close();
      world = new World(":memory:");
      backend = api(world);
      return localWeb(origin, token).open({
        ...input,
        app: { ...input.app, launch: { web: { url: origin, reset: [] } } },
      });
    },
  };
  return {
    driver,
    url: origin + "/ready",
    async close() {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      world?.close();
    },
  };
}

export async function runHumboldt(
  store: Store,
  targets = browsers,
  signal = AbortSignal.timeout(300000),
) {
  if (
    process.platform !== "linux" ||
    targets.some((t) => !browsers.includes(t))
  )
    throw Error("Linux web only");
  const local = await fixture();
  try {
    const engine = new Engine(
      store,
      { ...defaultParts, driver: async () => local.driver },
      () => process.pid,
    );
    // Freeze the per-run URL before another invocation registers the same app.
    const unlock = await store.lock(signal);
    let runId: string;
    try {
      await engine.call("qa_app_add", {
        id: patio.appId,
        name: "Huerta Humboldt · demo",
        revision,
        launch: { web: { url: local.url } },
      });
      await engine.call("qa_case_save", patio);
      ({ runId } = (await engine.call("qa_run", {
        appId: patio.appId,
        revision,
        caseIds: [patio.id],
        targets,
      })) as { runId: string });
    } finally {
      unlock();
    }
    await engine.execute(runId, signal);
    return await store.run(runId);
  } finally {
    await local.close();
  }
}
