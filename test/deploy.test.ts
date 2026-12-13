import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SignJWT, generateKeyPair, exportJWK, createLocalJWKSet } from "jose";
import { verifyWith } from "../src/auth.js";
import { serverConfig } from "../src/config.js";
import { http } from "../src/http.js";
import { offline } from "../src/offline.js";
import { Operations } from "../src/operations.js";
import { Registry } from "../src/provider.js";
import { schemas } from "../src/schema.js";
import { Store } from "../src/store.js";

const publicEnv = {
  DEVICES_BIND: "0.0.0.0",
  DEVICES_LIVE: "1",
  DEVICES_URL: "https://devices.example.test",
  WORKOS_ISSUER: "https://test.authkit.app",
  DEVICES_OWNER: "owner",
  DEVICES_DATA: resolve("test-data"),
  COMPUTER_API_KEY: "synthetic-key",
  DEVICES_REVISION: "0123456789abcdef0123456789abcdef01234567",
};

test("public bind fails closed for unsafe deployment settings", () => {
  const invalid: Array<[NodeJS.ProcessEnv, RegExp]> = [
    [{ DEVICES_BIND: "::" }, /DEVICES_BIND/],
    [{ DEVICES_LIVE: undefined }, /DEVICES_LIVE/],
    [{ DEVICES_URL: undefined }, /HTTPS DEVICES_URL/],
    [{ DEVICES_URL: "http://127.0.0.1:8787" }, /HTTPS DEVICES_URL/],
    [{ DEVICES_URL: "https://devices.example.test/mcp" }, /INVALID_URL/],
    [{ WORKOS_ISSUER: undefined }, /HTTPS WORKOS_ISSUER/],
    [{ WORKOS_ISSUER: "http://test.authkit.app" }, /HTTPS WORKOS_ISSUER/],
    [{ DEVICES_OWNER: undefined }, /DEVICES_OWNER/],
    [{ DEVICES_OWNER: " " }, /DEVICES_OWNER/],
    [{ DEVICES_DATA: undefined }, /absolute DEVICES_DATA/],
    [{ DEVICES_DATA: "relative-data" }, /absolute DEVICES_DATA/],
    [{ COMPUTER_API_KEY: undefined }, /No provider credentials/],
    [{ COMPUTER_API_KEY: " " }, /No provider credentials/],
    [{ DEVICES_ALLOW_BOOKINGS: "yes" }, /DEVICES_ALLOW_BOOKINGS/],
    [{ DEVICES_REVISION: "0123456" }, /DEVICES_REVISION/],
  ];
  for (const [override, reason] of invalid) {
    assert.throws(() => serverConfig({ ...publicEnv, ...override }), reason);
  }
});

test("booking defaults preserve local use and require an explicit public opt-in", () => {
  const local = serverConfig({});
  assert.equal(local.bind, "127.0.0.1");
  assert.equal(local.live, false);
  assert.equal(local.allowBookings, true);
  assert.equal(
    serverConfig({ DEVICES_ALLOW_BOOKINGS: "0" }).allowBookings,
    false,
  );
  assert.equal(serverConfig(publicEnv).allowBookings, false);
  assert.equal(
    serverConfig({ ...publicEnv, DEVICES_ALLOW_BOOKINGS: "0" }).allowBookings,
    false,
  );
  assert.equal(
    serverConfig({ ...publicEnv, DEVICES_ALLOW_BOOKINGS: "1" }).allowBookings,
    true,
  );
});

test("public HTTP exposes revision, enforces the owner, and lists disabled booking tools", async (t) => {
  const server = createServer();
  const client = new Client({ name: "devices-deploy-test", version: "1" });
  const dir = mkdtempSync(join(tmpdir(), "ad-deploy-"));
  const db = new Store(dir);
  t.after(async () => {
    await client.close();
    server.closeAllConnections();
    server.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const host = "127.0.0.1:" + addr.port;
  const base = "http://" + host;
  const config = serverConfig({ ...publicEnv, DEVICES_URL: "https://" + host });
  assert(config.issuer && config.owner);
  const resource = config.origin + "/mcp";
  const provider = offline();
  const acquire = t.mock.method(provider, "acquire");
  const registry = new Registry([provider]);
  const ops = new Operations(db, () => registry);
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwks = createLocalJWKSet({ keys: [await exportJWK(publicKey)] });
  const sign = (subject: string) =>
    new SignJWT({})
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(publicEnv.WORKOS_ISSUER)
      .setSubject(subject)
      .setAudience(resource)
      .setExpirationTime("2m")
      .sign(privateKey);
  const ownerToken = await sign(config.owner);
  const otherToken = await sign("another-owner");
  server.on(
    "request",
    http(ops, {
      issuer: config.issuer,
      resource,
      verify: verifyWith(config.issuer, resource, jwks),
      allowedOwner: config.owner,
      allowBookings: config.allowBookings,
      revision: config.revision,
    }),
  );
  const post = (path: string, token: string, body: object) =>
    fetch(base + path, {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(body),
    });

  const health = await fetch(base + "/healthz");
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), {
    ok: true,
    revision: config.revision,
  });
  assert.equal(
    (await fetch("http://localhost:" + addr.port + "/healthz")).status,
    403,
  );
  assert.equal(
    (
      await fetch(base + "/healthz", {
        headers: { origin: "https://wrong.example.test" },
      })
    ).status,
    403,
  );

  const created = await post("/api/v1/task_create", ownerToken, {
    goal: "Verify the public booking lock",
    key: "booking-lock",
  });
  assert.equal(created.status, 200);
  const { task } = await created.json();
  db.save(
    db.get(config.owner, task),
    new Map([["main.txt", Buffer.from("example")]]),
  );

  const status = await post("/api/v1/task_status", ownerToken, { task });
  assert.equal(status.status, 200);
  const taskStatus = await status.json();
  assert.equal(taskStatus.task, task);
  const mcpStatus = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "task_status", arguments: { task } },
  };
  for (const [path, body] of [
    ["/api/v1/task_status", { task }],
    ["/mcp", mcpStatus],
  ] as const) {
    const denied = await post(path, otherToken, body);
    assert.equal(denied.status, 401);
    assert.deepEqual(await denied.json(), { error: "UNAUTHORIZED" });
  }

  await client.connect(
    new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
      requestInit: { headers: { authorization: "Bearer " + ownerToken } },
    }),
  );
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map(({ name }) => name).sort(),
    Object.keys(schemas).sort(),
  );
  const result = await client.callTool({
    name: "task_status",
    arguments: { task },
  });
  assert.equal(result.isError, undefined);
  assert.deepEqual(result.structuredContent, taskStatus);
  const target = { os: "linux", kind: "vm" };
  const bookingArgs = {
    device_acquire: {
      task,
      key: "acquire",
      minutes: 1,
      ...target,
      capabilities: ["files"],
    },
    task_resume: {
      task,
      key: "resume",
      minutes: 1,
      ifRevision: 1,
      destination: target,
    },
  };
  for (const [name, args] of Object.entries(bookingArgs)) {
    assert.match(
      tools.find((tool) => tool.name === name)?.description ?? "",
      /Bookings are disabled/,
    );
    const rest = await post("/api/v1/" + name, ownerToken, args);
    assert.equal(rest.status, 400);
    assert.deepEqual(await rest.json(), { error: "BOOKINGS_DISABLED" });
    const mcp = await client.callTool({ name, arguments: args });
    assert.equal(mcp.isError, true);
    assert.deepEqual(mcp.content, [
      { type: "text", text: "BOOKINGS_DISABLED" },
    ]);
  }
  assert.equal(acquire.mock.callCount(), 0);
  assert.deepEqual(db.get(config.owner, task).leases, []);
});
