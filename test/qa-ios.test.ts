import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { app as appSchema, Blocked } from "../src/qa/contract.js";
import { ios, search } from "../src/qa/ios.js";
import { schemas, type Command } from "../src/schema.js";

const frame = (x: number, y: number, width = 100, height = 40) => ({
  x,
  y,
  width,
  height,
});
const tree = [
  {
    type: "Application",
    AXLabel: "Huerta",
    frame: frame(0, 0, 400, 800),
    children: [
      {
        type: "Button",
        AXLabel: "Agregar",
        AXUniqueId: "add",
        frame: frame(10, 100),
        children: [
          {
            type: "StaticText",
            AXLabel: "Agregar",
            frame: frame(20, 110, 50, 20),
          },
        ],
      },
      {
        type: "TextField",
        AXLabel: "Cantidad",
        AXValue: "2",
        frame: frame(10, 200),
      },
      { type: "StaticText", AXLabel: "Tomate", frame: frame(10, 900) },
      { type: "StaticText", AXLabel: "Total 25", frame: frame(10, 300) },
    ],
  },
];
const app = appSchema.parse({
  id: "huerta",
  name: "Huerta",
  revision: "a".repeat(40),
  launch: { ios: { url: "https://huerta.example/app" } },
});
const base64 = (v: unknown) =>
  Buffer.from(JSON.stringify(v)).toString("base64");

async function setup(t: TestContext, fail?: (command: string) => boolean) {
  const calls: [string, any][] = [];
  let state = "none";
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    const name = req.url!.split("/").at(-1) as Command;
    // Every request must be valid for the real service.
    const args: any = schemas[name].parse(JSON.parse(body));
    calls.push([name, args]);
    const reply = (value: object, code = 200) =>
      res
        .writeHead(code, { "content-type": "application/json" })
        .end(JSON.stringify(value));
    assert.equal(req.headers.authorization, "Bearer synthetic");
    if (fail?.(args.action?.type ?? name)) {
      if (name === "device_acquire") state = "cleanup";
      return reply({ error: "OPERATION_FAILED" }, 502);
    }
    switch (name) {
      case "device_plan":
        return reply({ offers: [{ reason: null }] });
      case "task_create":
        return reply({ task: "7e95f19b-74bd-4035-8383-2fbd6766ca64" });
      case "device_acquire":
        state = "ready";
        return reply({ lease: "87b4342a-4c7d-4d84-8866-99481f4347da" });
      case "device_release":
        state = "released";
        return reply({ state });
      case "task_status":
        return reply({
          leases:
            state === "none"
              ? []
              : [{ lease: "87b4342a-4c7d-4d84-8866-99481f4347da", state }],
        });
      default:
        switch (args.action.type) {
          case "info":
            return reply({
              base64: base64({
                model: "iPhone 17",
                screenWidth: 400,
                screenHeight: 800,
              }),
            });
          case "elements":
            return reply({ base64: base64(tree) });
          case "screen":
            return reply({ base64: Buffer.from("png").toString("base64") });
          case "record":
            return reply({ base64: Buffer.from("video").toString("base64") });
          default:
            return reply({});
        }
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const root = await mkdtemp(join(tmpdir(), "qa-ios-"));
  const env = { ...process.env };
  const { port } = server.address() as { port: number };
  Object.assign(process.env, {
    DEVICES_URL: `http://127.0.0.1:${port}`,
    DEVICES_TOKEN: "synthetic",
    QA_IOS_ALLOW_CHARGES: "1",
  });
  t.after(async () => {
    process.env = env;
    server.closeAllConnections();
    server.close();
    await rm(root, { recursive: true, force: true });
  });
  return {
    calls,
    root,
    released: () => state === "released",
    actions: () =>
      calls.filter(([n]) => n === "device_act").map(([, a]) => a.action),
    open: () =>
      ios.open({
        target: "ios-simulator",
        app,
        videoPath: join(root, "video.mp4"),
        signal: new AbortController().signal,
      }),
  };
}

test("an iPhone session books once, drives Safari and always releases", async (t) => {
  const x = await setup(t);
  const s = await x.open();
  assert.equal(s.environment.kind, "simulator");
  assert.equal(s.environment.device, "iPhone 17");
  const on = (by: any, value: string) => ({ by, value, exact: true });
  assert.equal(
    await s.observe({ type: "count", on: on("text", "Agregar") }),
    1,
  );
  assert.equal(
    await s.observe({ type: "visible", on: on("text", "Tomate") }),
    false,
  );
  assert.equal(
    await s.observe({ type: "value", on: on("label", "Cantidad") }),
    "2",
  );
  await assert.rejects(
    s.observe({ type: "visible", on: on("css", ".x") }),
    Blocked,
  );
  await s.act({ type: "tap", on: on("testId", "add") });
  await s.act({ type: "fill", on: on("label", "Cantidad"), text: "-3" });
  await s.act({ type: "scroll", direction: "down", screens: 1.5 });
  await assert.rejects(s.act({ type: "back" }), Blocked);
  await assert.rejects(
    s.act({ type: "goto", path: "https://other.example" }),
    Blocked,
  );
  await s.screenshot(join(x.root, "step.png"));
  assert.equal(await readFile(join(x.root, "step.png"), "utf8"), "png");
  // The stub sends no real video, so it does not count as evidence.
  assert.deepEqual(await s.close(), { video: false });
  await s.close();
  assert.equal(x.released(), true);
  const acquired = x.calls.filter(([n]) => n === "device_acquire");
  assert.equal(acquired.length, 1);
  assert.equal(acquired[0][1].minutes, 3);
  assert.deepEqual(
    x.actions().filter((a) => a.type !== "elements"),
    [
      { type: "info" },
      { type: "record", state: "start" },
      { type: "launch", appId: "com.apple.mobilesafari" },
      { type: "open-url", url: "https://huerta.example/app" },
      { type: "tap", x: 60, y: 120 },
      { type: "tap", x: 60, y: 220 },
      { type: "press-key", key: "a", modifier: "command" },
      { type: "press-key", key: "backspace" },
      { type: "type", text: "-3" },
      { type: "scroll", direction: "down", amount: 640, x: 200, y: 400 },
      { type: "scroll", direction: "down", amount: 320, x: 200, y: 400 },
      { type: "screen" },
      { type: "record", state: "stop" },
    ],
  );
});

test("nothing is booked without permission to spend", async (t) => {
  const x = await setup(t);
  delete process.env.QA_IOS_ALLOW_CHARGES;
  await assert.rejects(x.open(), Blocked);
  assert.equal(x.calls.length, 0);
});

test("a failed or uncertain start still releases the iPhone", async (t) => {
  for (const step of ["device_acquire", "open-url"])
    await t.test(step, async (t) => {
      const x = await setup(t, (name) => name === step);
      await assert.rejects(x.open(), Blocked);
      assert.equal(x.released(), true);
    });
});

test("an unreadable screen is never an empty screen", () => {
  const screen = { left: 0, top: 0, right: 400, bottom: 800 };
  const on = { by: "text" as const, value: "x", exact: true };
  for (const bad of [[], {}, [{ type: "Button" }]])
    assert.throws(() => search(bad, screen, on), Blocked);
});

test("reject local addresses and credentials before booking and at the service", () => {
  for (const url of [
    "https://127.0.0.1",
    "https://[::1]",
    "https://10.0.0.1",
    "https://test.localhost",
    "https://u:p@huerta.example",
    "http://huerta.example",
  ]) {
    assert.equal(
      appSchema.safeParse({ ...app, launch: { ios: { url } } }).success,
      false,
      url,
    );
    assert.equal(
      schemas.device_act.safeParse({
        task: "7e95f19b-74bd-4035-8383-2fbd6766ca64",
        lease: "87b4342a-4c7d-4d84-8866-99481f4347da",
        action: { type: "open-url", url },
      }).success,
      false,
      url,
    );
  }
});
