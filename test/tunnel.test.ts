import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, connect, type Server, type Socket } from "node:net";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  dialer,
  proxy,
  publicAddress,
  type DialerOptions,
  type TcpMessage,
} from "../src/qa/tunnel.js";

const site = "93.184.216.34";

async function listen(t: TestContext, onSocket: (socket: Socket) => void) {
  const open = new Set<Socket>();
  const server: Server = createServer((socket) => {
    open.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => open.delete(socket));
    onSocket(socket);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    for (const socket of open) socket.destroy();
    server.close();
  });
  return (server.address() as { port: number }).port;
}

// Both ends in one process, with the stdio pipe replaced by a queued call.
async function tunnel(t: TestContext, options: DialerOptions) {
  let inside: Awaited<ReturnType<typeof proxy>> | undefined;
  const out = dialer((m) => queueMicrotask(() => inside!.receive(m)), options);
  inside = await proxy((m) => queueMicrotask(() => out.receive(m)));
  t.after(() => {
    out.close();
    inside!.close();
  });
  return { dialer: out, port: inside.port };
}

async function talk(t: TestContext, port: number, send: string) {
  const socket = connect(port, "127.0.0.1");
  t.after(() => socket.destroy());
  socket.on("error", () => {});
  await once(socket, "connect");
  socket.write(send);
  return socket;
}

async function all(socket: Socket) {
  const chunks: Buffer[] = [];
  socket.on("data", (d) => chunks.push(d));
  await once(socket, "close");
  return Buffer.concat(chunks);
}

test("only globally routable addresses are public", () => {
  const refused = {
    "this network": "0.1.2.3",
    loopback: "127.0.0.1",
    "rfc1918 10": "10.1.2.3",
    "rfc1918 172": "172.31.0.1",
    "rfc1918 192": "192.168.1.1",
    "cgnat and tailnet": "100.64.0.1",
    "tailscale dns": "100.100.100.100",
    "link local and metadata": "169.254.169.254",
    "azure platform": "168.63.129.16",
    multicast: "224.0.0.1",
    reserved: "240.0.0.1",
    broadcast: "255.255.255.255",
    "documentation 1": "192.0.2.1",
    "documentation 2": "198.51.100.7",
    "documentation 3": "203.0.113.9",
    benchmarking: "198.19.0.1",
    "v6 unspecified": "::",
    "v6 loopback": "::1",
    ula: "fd00::1",
    "tailnet v6": "fd7a:115c:a1e0::1",
    "v6 link local": "fe80::1",
    "v6 zone": "fe80::1%eth0",
    "v6 multicast": "ff02::1",
    "mapped private": "::ffff:10.0.0.1",
    "mapped loopback": "::ffff:7f00:1",
    "mapped public": "::ffff:93.184.216.34",
    nat64: "64:ff9b::a00:1",
    "local nat64": "64:ff9b:1::a00:1",
    "6to4 private": "2002:0a00:0001::1",
    teredo: "2001:0:4136:e378::1",
    "v6 documentation": "2001:db8::1",
    "v6 documentation 2": "3fff::1",
    "not an address": "example.com",
  };
  for (const [name, address] of Object.entries(refused))
    assert.equal(publicAddress(address), false, name);
  for (const address of [site, "8.8.8.8", "2606:4700:4700::1111"])
    assert.equal(publicAddress(address), true, address);
});

async function answer(options: DialerOptions, host: string, port = 443) {
  const got = Promise.withResolvers<TcpMessage>();
  const out = dialer(got.resolve, options);
  out.receive({ type: "tcp", op: "open", stream: 1, host, port });
  const reply = await got.promise;
  out.close();
  return reply.op;
}

test("the dialer refuses names, ports and its own hosts", async () => {
  let connects = 0;
  const zones: Record<string, string[]> = {
    "good.test": [site],
    "mixed.test": [site, "10.0.0.1"],
    "rebind.test": ["::ffff:127.0.0.1"],
    "own.test": ["198.41.0.4"],
    "alias.test": ["198.41.0.4"],
  };
  const options: DialerOptions = {
    blocked: ["own.test"],
    async resolve(host) {
      const found = zones[host];
      if (!found) throw Error("ENOTFOUND");
      return found;
    },
    connect() {
      connects++;
      throw Error("must not connect");
    },
  };
  for (const host of [
    "mixed.test",
    "rebind.test",
    "own.test",
    "OWN.test.",
    "alias.test",
    "198.41.0.4",
    "127.0.0.1",
    "[::1]",
    "169.254.169.254",
    "missing.test",
    "bad host/name",
  ])
    assert.equal(await answer(options, host), "close", host);
  for (const port of [22, 8080, 25, 3000])
    assert.equal(await answer(options, "good.test", port), "close");
  assert.equal(connects, 0);
});

test("it connects to the address it checked, with one lookup", async (t) => {
  const port = await listen(t, (s) => s.end());
  let lookups = 0;
  const dialled: string[] = [];
  const reply = await answer(
    {
      // A rebinding name: public on the first answer, loopback afterwards.
      async resolve() {
        return ++lookups === 1 ? [site] : ["127.0.0.1"];
      },
      connect(address) {
        dialled.push(address);
        return connect(port, "127.0.0.1");
      },
    },
    "rebind.test",
  );
  assert.equal(reply, "opened");
  assert.deepEqual(dialled, [site]);
  assert.equal(lookups, 1);
});

test("CONNECT and plain HTTP carry bytes both ways", async (t) => {
  const body = randomBytes(3 * 1024 * 1024);
  let head = "";
  const port = await listen(t, (s) => {
    s.once("data", (d) => {
      head = d.toString();
      if (head.startsWith("GET /page?q=1"))
        return void s.end("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nhello");
      s.write(body);
      s.on("data", (more) => s.end(more));
    });
  });
  const { port: via } = await tunnel(t, {
    resolve: async () => [site],
    connect: () => connect(port, "127.0.0.1"),
  });

  const plain = await talk(
    t,
    via,
    "GET http://site.test/page?q=1 HTTP/1.1\r\nHost: site.test\r\nProxy-Connection: keep-alive\r\n\r\n",
  );
  assert.match((await all(plain)).toString(), /200 OK[\s\S]*hello$/);
  assert.match(head, /Connection: close/);
  assert.doesNotMatch(head, /Proxy-/);

  const secure = await talk(t, via, "CONNECT site.test:443 HTTP/1.1\r\n\r\n");
  const chunks: Buffer[] = [];
  let size = 0;
  secure.on("data", (d) => {
    chunks.push(d);
    size += d.length;
  });
  const prefix = "HTTP/1.1 200 Connection Established\r\n\r\n".length;
  secure.write("start");
  // A reader that stalls must pause the sender, then get everything.
  secure.pause();
  await sleep(200);
  secure.resume();
  while (size < prefix + body.length) await sleep(10);
  secure.write("last");
  await once(secure, "close");
  const received = Buffer.concat(chunks).subarray(prefix);
  assert(received.subarray(0, body.length).equals(body));
  assert.equal(received.subarray(body.length).toString(), "last");
});

test("refused hosts and the stream cap answer 502", async (t) => {
  const port = await listen(t, (s) => s.write(Buffer.alloc(64 * 1024)));
  const { port: via } = await tunnel(t, {
    resolve: async (host) => [host === "private.test" ? "10.0.0.1" : site],
    connect: () => connect(port, "127.0.0.1"),
    maxStreams: 2,
  });
  const open = async (host: string) => {
    const socket = await talk(t, via, `CONNECT ${host}:443 HTTP/1.1\r\n\r\n`);
    const [first] = await once(socket, "data");
    return { socket, status: String(first).slice(9, 12) };
  };
  assert.equal((await open("private.test")).status, "502");
  assert.equal((await open("a.test")).status, "200");
  assert.equal((await open("b.test")).status, "200");
  assert.equal((await open("c.test")).status, "502", "stream cap");
});

test("the byte cap closes every stream and refuses new ones", async (t) => {
  const port = await listen(t, (s) => s.write(Buffer.alloc(400 * 1024)));
  const { port: via } = await tunnel(t, {
    resolve: async () => [site],
    connect: () => connect(port, "127.0.0.1"),
    maxBytes: 100 * 1024,
  });
  const first = await talk(t, via, "CONNECT a.test:443 HTTP/1.1\r\n\r\n");
  assert((await all(first)).length < 200 * 1024);
  const next = await talk(t, via, "CONNECT a.test:443 HTTP/1.1\r\n\r\n");
  assert.match((await all(next)).toString(), /502/);
});

test("an idle connection is closed", async (t) => {
  const port = await listen(t, () => {});
  const { port: via } = await tunnel(t, {
    resolve: async () => [site],
    connect: () => connect(port, "127.0.0.1"),
    idleMs: 100,
  });
  const socket = await talk(t, via, "CONNECT a.test:443 HTTP/1.1\r\n\r\n");
  assert.match((await all(socket)).toString(), /200/);
});
