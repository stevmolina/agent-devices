import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SignJWT, generateKeyPair, exportJWK, createLocalJWKSet } from "jose";
import { http } from "../src/http.js";
import { verifyWith } from "../src/auth.js";
import { Store } from "../src/store.js";
import { Operations } from "../src/operations.js";
import { Registry } from "../src/provider.js";
import { offline } from "../src/offline.js";
import { createServer } from "node:http";
import { schemas } from "../src/schema.js";
import { marker } from "../src/marker.js";

test("real Streamable HTTP client and CLI share signed identity, artifacts and task", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ad-http-"));
  const db = new Store(dir);
  const registry = new Registry([offline()]);
  const ops = new Operations(db, () => registry);
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const base = "http://127.0.0.1:" + addr.port,
    resource = base + "/mcp",
    issuer = "https://test.authkit.app";
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwks = createLocalJWKSet({ keys: [await exportJWK(publicKey)] });
  server.on(
    "request",
    http(ops, { issuer, resource, verify: verifyWith(issuer, resource, jwks) }),
  );
  t.after(() => {
    server.closeAllConnections();
    server.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const sign = (sub: string, aud = resource, iss = issuer, exp = "2m") =>
    new SignJWT({})
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(iss)
      .setSubject(sub)
      .setAudience(aud)
      .setExpirationTime(exp)
      .sign(privateKey);
  const alice = await sign("alice"),
    bob = await sign("bob");
  const post = (
    path: string,
    token: string,
    body: object = {},
    headers: Record<string, string> = {},
  ) =>
    fetch(base + path, {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    });
  for (const bad of [
    "",
    alice.slice(0, -6) + "abcdef",
    await sign("alice", "computer"),
    await sign("alice", resource, "https://other"),
    await sign("alice", resource, issuer, "-1m"),
    await sign("pokebots:test"),
    await sign(""),
  ]) {
    for (const path of ["/mcp", "/api/v1/task_status"]) {
      const res = await post(path, bad);
      assert.equal(res.status, 401);
      assert.match(
        res.headers.get("www-authenticate")!,
        /oauth-protected-resource/,
      );
    }
  }
  assert.equal(
    (await post("/mcp", alice, {}, { origin: "https://wrong" })).status,
    403,
  );
  assert.equal(
    (
      await (
        await fetch(base + "/.well-known/oauth-protected-resource/mcp")
      ).json()
    ).resource,
    resource,
  );
  const client = new Client({ name: "devices-test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(resource), {
      requestInit: { headers: { authorization: "Bearer " + alice } },
    }),
  );
  t.after(() => client.close());
  const tools = await client.listTools();
  assert.deepEqual(
    tools.tools.map((t) => t.name).sort(),
    Object.keys(schemas).sort(),
  );
  const invoke = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    assert(!r.isError, JSON.stringify(r.content));
    return r.structuredContent as Record<string, unknown>;
  };
  const { task } = await invoke("task_create", { goal: "handoff", key: "one" });
  assert.equal(
    (await (await post("/api/v1/task_status", bob, { task })).json()).error,
    "NOT_FOUND",
  );
  assert.equal(
    (await post("/api/v1/task_status", alice, { task, owner: "bob" })).status,
    400,
  );
  const { lease } = await invoke("device_acquire", {
    task,
    key: "edit",
    minutes: 2,
    os: "linux",
    kind: "vm",
    capabilities: ["files"],
  });
  await invoke("device_act", {
    task,
    lease,
    action: {
      type: "write",
      path: "main.swift",
      text: marker("Pampa").toString(),
    },
  });
  await invoke("task_checkpoint", {
    task,
    lease,
    ifRevision: 0,
    include: ["main.swift"],
    next: "build-ios",
  });
  await invoke("device_release", { task, lease });
  for (const n of [1, 2]) {
    const r = await invoke("task_resume", {
      task,
      ifRevision: n,
      key: "resume" + n,
      minutes: 2,
    });
    await invoke("device_release", { task, lease: r.lease });
  }
  const result = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "src/cli.ts", "task_status", JSON.stringify({ task })],
    { env: { ...process.env, DEVICES_URL: base, DEVICES_TOKEN: alice } },
  );
  const status = JSON.parse(result.stdout);
  assert.equal(status.observed, "Pampa");
  assert.equal(status.revision, 3);
  assert(status.leases.every((l: { state: string }) => l.state === "released"));
  assert(!result.stdout.includes(alice));
  for (let i = 0; i < 2; i++) {
    const run = await promisify(execFile)(
      process.execPath,
      ["--import", "tsx", "src/cli.ts", "handoff", "Cardenal", "same-key"],
      { env: { ...process.env, DEVICES_URL: base, DEVICES_TOKEN: alice } },
    );
    const receipt = JSON.parse(run.stdout);
    assert.equal(receipt.observed, "Cardenal");
    assert.equal(receipt.leases.length, 3);
    assert(
      receipt.leases.every((l: { state: string }) => l.state === "released"),
    );
  }

  const studio = await invoke("task_create", {
    goal: "Open Offset with Tide in the simulator",
    key: "offset",
  });
  const first = await invoke("device_acquire", {
    task: studio.task,
    key: "step-0",
    minutes: 5,
    os: "linux",
    kind: "vm",
    capabilities: ["files"],
    expectedProvider: "fixture",
  });
  await invoke("device_act", {
    task: studio.task,
    lease: first.lease,
    action: { type: "studio", word: "Tide" },
  });
  await invoke("task_checkpoint", {
    task: studio.task,
    lease: first.lease,
    ifRevision: 0,
    next: "build-ios",
    include: ["Offset.swift", "Seed.swift"],
  });
  await invoke("device_release", { task: studio.task, lease: first.lease });
  for (let i = 0; i < 2; i++) {
    const run = await promisify(execFile)(
      process.execPath,
      ["--import", "tsx", "src/cli.ts", "studio", "Tide", "offset"],
      { env: { ...process.env, DEVICES_URL: base, DEVICES_TOKEN: alice } },
    );
    const receipt = JSON.parse(run.stdout);
    assert.equal(receipt.observed, "Tide");
    assert.equal(receipt.task, studio.task);
    assert.equal(receipt.leases.length, 3);
    assert(
      receipt.leases.every((l: { state: string }) => l.state === "released"),
    );
  }
});
