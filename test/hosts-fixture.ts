// A server with linked computers behind real HTTP, and a fake host loop.
import { once } from "node:events";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catalogs } from "../src/catalog.js";
import { Events } from "../src/events.js";
import { HostFleet, type Timing } from "../src/hosts.js";
import { http } from "../src/http.js";
import { Operations } from "../src/operations.js";
import { offline } from "../src/offline.js";
import { Store } from "../src/store.js";
import { linkScopes, type LinkScope } from "../src/access.js";

export const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
export const mp4 = Buffer.concat([
  Buffer.from([0, 0, 0, 24]),
  Buffer.from("ftypisom0123456789abcdef"),
]);

export async function setup(
  timing: Partial<Timing> = {},
  options: { heartbeatMs?: number; recheckMs?: number; idleMs?: number } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "ad-hosts-"));
  const store = new Store(dir);
  const events = new Events(5);
  const revoked = new Set<string>();
  const hosts = new HostFleet(
    join(dir, "hosts.sqlite"),
    store,
    events,
    { pollMs: 100, ...timing },
    (id) => !revoked.has(id.slice(id.indexOf("-") + 1)),
  );
  const { person } = catalogs([offline()], {});
  const ops = new Operations(
    store,
    (subject) => person(hosts.provider(subject)).registry,
    undefined,
    options.idleMs ?? 180_000,
  );
  // Test tokens: "alice" signs in as alice, "alice+app" is a linked app of
  // alice with every scope, "alice+app:devices,replays" with those only.
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error();
  const base = "http://127.0.0.1:" + address.port;
  server.on(
    "request",
    http(ops, {
      issuer: "https://example.test",
      resource: base + "/mcp",
      hosts,
      events,
      heartbeatMs: options.heartbeatMs,
      recheckMs: options.recheckMs,
      async verify(token) {
        const [subject, rest] = token.split("+");
        if (!rest) return subject;
        const [id, scopes] = rest.split(":");
        if (revoked.has(id)) throw Error("LINK_REVOKED");
        return {
          subject,
          link: {
            id: subject + "-" + id,
            scopes: new Set((scopes?.split(",") ?? linkScopes) as LinkScope[]),
          },
        };
      },
    }),
  );
  const request = (
    token: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    fetch(base + "/api/v1/" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: "Bearer " + token,
        "content-type": Buffer.isBuffer(body)
          ? "video/mp4"
          : "application/json",
        ...headers,
      },
      body:
        body === undefined
          ? undefined
          : Buffer.isBuffer(body)
            ? new Uint8Array(body)
            : JSON.stringify(body),
    });
  const json = async (token: string, path: string, body?: unknown) => {
    const res = await request(token, path, body);
    const value = await res.json();
    if (!res.ok) throw Error(value.error);
    return value;
  };
  const loops: (() => Promise<void>)[] = [];
  return {
    base,
    store,
    ops,
    hosts,
    events,
    revoked,
    request,
    json,
    fakeHost(token: string, name = "Studio Mac", id: string = randomUUID()) {
      const host = fakeHost(request, token, name, id);
      loops.push(host.stop);
      return host;
    },
    async close() {
      await Promise.all(loops.map((stop) => stop()));
      server.closeAllConnections();
      server.close();
      hosts.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export const simulator = {
  id: "UDID-1",
  name: "iPhone 17 Pro",
  os: "ios",
  kind: "simulator",
  model: "iphone",
  osVersion: "26.0",
  capabilities: ["screen", "tap", "input"],
};

type Command = {
  id: string;
  device: string;
  lease: string;
  action: { type: string };
  deadline: number;
};

function fakeHost(
  request: (token: string, path: string, body?: unknown) => Promise<Response>,
  token: string,
  name: string,
  id: string,
) {
  let running: Promise<void> | undefined;
  let stopping = false;
  const host = {
    id,
    devices: [simulator] as object[],
    commands: [] as Command[],
    leases: [] as { lease: string; task: string }[],
    // Return nothing to leave a command unanswered.
    answer: (c: Command): object | undefined =>
      c.action.type === "screen"
        ? { ok: true, data: png.toString("base64") }
        : { ok: true },
    async poll(replies: object[] = []) {
      const res = await request(token, "host/poll", {
        host: { id, name },
        devices: host.devices,
        replies,
      });
      const body = await res.json();
      if (!res.ok) throw Error(body.error);
      host.commands.push(...body.commands);
      host.leases = body.leases;
      return body as { commands: Command[]; leases: object[] };
    },
    async start() {
      stopping = false;
      await host.poll();
      let replies: object[] = [];
      running = (async () => {
        while (!stopping) {
          const { commands } = await host.poll(replies);
          replies = commands.flatMap((c) => {
            const answer = host.answer(c);
            return answer ? [{ id: c.id, ...answer }] : [];
          });
        }
        if (replies.length) await host.poll(replies);
      })();
    },
    async stop() {
      stopping = true;
      await running;
      running = undefined;
    },
  };
  return host;
}

export async function until(check: () => unknown, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw Error("Timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

export const iphone = {
  os: "ios",
  kind: "simulator",
  model: "iphone",
  capabilities: ["screen", "tap"],
};
export async function book(
  json: (token: string, path: string, body?: unknown) => Promise<any>,
  token: string,
  goal = "Check the app on an iPhone",
  target: object = iphone,
) {
  const key = randomUUID();
  const { task } = await json(token, "task_create", { goal, key });
  const lease = await json(token, "device_acquire", {
    ...target,
    task,
    key,
    minutes: 5,
  });
  return { task, lease: lease.lease as string };
}
