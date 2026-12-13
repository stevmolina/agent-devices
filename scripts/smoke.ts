import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { login } from "../src/login.js";
import { requireThat } from "../src/provider.js";

// This only authenticates, lists tools and plans. It cannot acquire a lease.
async function smoke() {
  const computer = process.argv.includes("--computer");
  const url = new URL(
    computer ? "https://computer.mcpbox.dev/mcp" : "/mcp",
    process.env.DEVICES_URL ?? "http://127.0.0.1:8787",
  );
  requireThat(
    url.protocol === "https:" || url.hostname === "127.0.0.1",
    "HTTPS required",
  );
  const token = computer
    ? await login(url)
    : (process.env.DEVICES_TOKEN ?? (await login(url)));
  const headers = { authorization: "Bearer " + token };
  const client = new Client({ name: "devices-smoke", version: "1" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(url, { requestInit: { headers } }),
    );
    const { tools } = await client.listTools();
    console.log("MCP initialized. Tools:", tools.length);
    if (computer) {
      const r = await fetch(new URL("/api/v1/machines", url), {
        headers,
        redirect: "error",
      });
      requireThat(
        r.ok && Array.isArray((await r.json()).machines),
        "Invalid machine list",
      );
      console.log("Agent Computer REST list passed");
    } else {
      const r = await client.callTool({
        name: "device_plan",
        arguments: { os: "linux", kind: "vm", capabilities: ["files"] },
      });
      requireThat(
        !r.isError &&
          Array.isArray((r.structuredContent as { offers?: unknown })?.offers),
        "Invalid plan",
      );
      console.log("MCP device_plan passed");
    }
  } finally {
    await client.close();
  }
}
smoke().catch(() => {
  console.error("Authenticated smoke check failed");
  process.exitCode = 1;
});
