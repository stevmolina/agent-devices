import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { catalogs } from "../src/catalog.js";
import { http } from "../src/http.js";
import { offline } from "../src/offline.js";
import { Operations } from "../src/operations.js";
import { Store } from "../src/store.js";
import type { Command } from "../src/schema.js";
import type { Offer } from "../src/routing.js";

const target = { os: "linux", kind: "vm", capabilities: ["files"] } as const;
test("planning and booking through Streamable HTTP MCP", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "route-mcp-"));
  const db = new Store(dir);
  const server = createServer();
  const client = new Client({ name: "routing-check", version: "1" });
  t.after(async () => {
    await client.close();
    server.closeAllConnections();
    server.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let creates = 0;
  const providers = ["Swift", "Value"].map((id) => {
    const provider = offline(id);
    const create = provider.acquire;
    provider.targets = [provider.targets[0]];
    provider.acquire = async (input) => {
      creates++;
      return create(input);
    };
    return provider;
  });
  const { registry } = catalogs(providers, {
    DEVICES_RATES: JSON.stringify({
      "Swift/linux/vm": {
        source: "Simulated",
        fixedCents: 18,
        startupSeconds: 1,
      },
      "Value/linux/vm": {
        source: "Simulated",
        fixedCents: 7,
        startupSeconds: 8,
      },
    }),
  });
  const ops = new Operations(db, () => registry);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const resource = "http://127.0.0.1:" + addr.port + "/mcp";
  server.on(
    "request",
    http(ops, {
      issuer: "https://example.invalid",
      resource,
      verify: async () => "local",
    }),
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(resource), {
      requestInit: { headers: { authorization: "Bearer synthetic" } },
    }),
  );
  async function call(name: Command, args: Record<string, unknown>) {
    const reply = await client.callTool({ name, arguments: args });
    assert(!reply.isError, JSON.stringify(reply.content));
    assert(reply.structuredContent);
    return reply.structuredContent as Record<string, unknown>;
  }
  async function show(...lines: string[]) {
    if (process.env.ROUTING_PROOF === "1") {
      console.log(lines.join("\n"));
      await wait(1800);
    }
  }
  const request = { ...target, minutes: 3 };
  const plan = await call("device_plan", request);
  const offers = plan.offers as Offer[];
  const choice = plan.selected as Offer;
  assert.equal(choice.provider, "Value");
  assert.equal(choice.estimatedCents, 7);
  assert.equal(creates, 0);
  assert.equal(typeof plan.summary, "string");
  assert.match(
    plan.summary as string,
    /^Preflight: Value \(linux vm\) for 3 minutes/,
  );
  assert.match(
    plan.summary as string,
    /estimated \$0\.070 total, \$0\.070 reservation if booked/,
  );
  assert.match(
    plan.summary as string,
    /cheapest that fits|only provider|ranked|best balance/,
  );
  assert.ok(plan.decision, "structured decision is preserved");
  assert.ok(plan.selected && plan.offers, "structured fields are preserved");
  await show(
    "Agent Devices   /   MCP on localhost",
    "Simulated providers and USD prices   |   Linux VM   |   Files   |   3 min",
    "",
    ...offers.map(
      (o) =>
        o.provider.padEnd(10) +
        "  $" +
        (o.estimatedCents! / 100).toFixed(2) +
        " estimated",
    ),
  );
  const quick = (await call("device_plan", { ...request, strategy: "fastest" }))
    .selected as Offer;
  assert.equal(quick.provider, "Swift");
  await show(
    "",
    "Cheapest       " + choice.provider + "     (default)",
    "Fastest        " + quick.provider,
  );
  const limited = await call("device_plan", { ...request, maxCents: 5 });
  assert.equal(limited.selected, null);
  assert.equal(limited.decision, null);
  assert.match(limited.summary as string, /^No device matches for 3 minutes\./);
  assert.match(
    limited.summary as string,
    /reservation exceeds your cost limit/,
  );
  assert.equal(creates, 0);
  await show(
    "Budget $0.05   " +
      (limited.selected === null ? "No eligible device" : "Unexpected match"),
    "Bookings after planning     " + creates,
  );
  const { task } = await call("task_create", {
    key: "flow",
    goal: "Test selection",
  });
  const booking = { ...request, task, key: "first", quoteId: choice.quoteId };
  const changed = await client.callTool({
    name: "device_acquire",
    arguments: { ...booking, minutes: 4 },
  });
  assert(changed.isError);
  assert.equal(creates, 0);
  const lease = await call("device_acquire", booking);
  assert.equal(lease.provider, choice.provider);
  await show(
    "",
    "Changed duration rejected   " + changed.isError,
    "Original quote booked       " + lease.provider + "  /  " + lease.state,
  );
  const second = await call("device_acquire", {
    ...target,
    task,
    key: "second",
    minutes: 1,
  });
  assert.equal(second.lease, lease.lease);
  assert.equal(second.reused, true);
  assert.equal(creates, 1);
  await show(
    "Same task reused lease      " + second.reused,
    "Total simulated bookings    " + creates,
  );
  const released = await call("device_release", { task, lease: lease.lease });
  assert.equal(released.state, "released");
  assert.equal(db.active().length, 0);
  await show(
    "Lease status                " + released.state,
    "Open leases                 " + db.active().length,
  );
});

test("public catalog masks negotiated prices and private inventory", () => {
  const privateProvider = offline("private");
  const live = offline("agent-computer");
  const { publicCatalog, registry } = catalogs([privateProvider, live], {
    DEVICES_OWNER: "alice",
    DEVICES_RATES: JSON.stringify({
      "agent-computer/linux/vm": { source: "Confidential", fixedCents: 13 },
      "private/linux/vm": { source: "Internal", fixedCents: 2 },
    }),
  });
  const request = live.targets[0];
  const publicView = publicCatalog.plan(request, { owner: "visitor" });
  assert(!JSON.stringify(publicView).includes("Confidential"));
  assert(!publicView.some((o) => o.provider === "private"));
  assert.equal(
    registry.select(request, {
      owner: "alice",
      strategy: "private-only",
      expectedProvider: "private",
    }).estimatedCents,
    2,
  );
  assert.throws(() =>
    registry.select(request, { owner: "visitor", strategy: "private-only" }),
  );
  assert.throws(() => catalogs([privateProvider], {}));
  assert.throws(() => catalogs([live], { DEVICES_IDLE_SECONDS: "0" }));
});
