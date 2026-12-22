import { lookup } from "node:dns/promises";
import { BlockList, connect, createServer, isIP, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { z } from "zod";

// TCP over the worker's stdio, so a container without a network can open public
// sites. The container names a host and port. Only the coordinator resolves and
// connects. Nothing here logs a host, an address or a URL.

export const chunkBytes = 32 * 1024;
export const windowBytes = 256 * 1024;
export const maxStreams = 64;
export const maxTunnelBytes = 200 * 1024 * 1024;

const stream = z.int().positive();
export const tcpMessage = z.discriminatedUnion("op", [
  z.strictObject({
    type: z.literal("tcp"),
    op: z.literal("open"),
    stream,
    host: z.string().min(1).max(253),
    port: z.int().min(1).max(65535),
  }),
  z.strictObject({ type: z.literal("tcp"), op: z.literal("opened"), stream }),
  z.strictObject({
    type: z.literal("tcp"),
    op: z.literal("data"),
    stream,
    data: z.string().max(Math.ceil(chunkBytes / 3) * 4),
  }),
  z.strictObject({
    type: z.literal("tcp"),
    op: z.literal("credit"),
    stream,
    bytes: z.int().positive().max(windowBytes),
  }),
  z.strictObject({ type: z.literal("tcp"), op: z.literal("end"), stream }),
  z.strictObject({ type: z.literal("tcp"), op: z.literal("close"), stream }),
]);
export type TcpMessage = z.infer<typeof tcpMessage>;
export type TcpSend = (message: TcpMessage) => void;

type Flow = { socket: Socket; credit: number; inbound: number };

// Both ends of the pipe. Each direction of a stream may have one window of
// bytes in flight. Credit comes back when the other socket took them.
export class Mux {
  private flows = new Map<number, Flow>();
  constructor(
    private send: TcpSend,
    private count: (bytes: number) => boolean = () => true,
  ) {}
  get size() {
    return this.flows.size;
  }
  has(id: number) {
    return this.flows.has(id);
  }
  attach(id: number, socket: Socket, first?: Buffer) {
    const flow = { socket, credit: windowBytes, inbound: 0 };
    this.flows.set(id, flow);
    const forward = (data: Buffer) => {
      if (this.flows.get(id) !== flow) return;
      if (!this.count(data.length)) return this.drop(id);
      for (let at = 0; at < data.length; at += chunkBytes)
        this.send({
          type: "tcp",
          op: "data",
          stream: id,
          data: data.subarray(at, at + chunkBytes).toString("base64"),
        });
      flow.credit -= data.length;
      if (flow.credit <= 0) socket.pause();
    };
    socket.on("error", () => {});
    socket.on("end", () => {
      if (this.flows.get(id) === flow)
        this.send({ type: "tcp", op: "end", stream: id });
    });
    socket.on("close", () => {
      if (this.flows.get(id) !== flow) return;
      this.flows.delete(id);
      this.send({ type: "tcp", op: "close", stream: id });
    });
    if (first?.length) forward(first);
    socket.on("data", forward);
    if (flow.credit > 0) socket.resume();
  }
  receive(message: TcpMessage) {
    const flow = this.flows.get(message.stream);
    if (!flow) return;
    const { socket } = flow;
    if (message.op === "data") {
      const data = Buffer.from(message.data, "base64");
      flow.inbound += data.length;
      // A peer that ignores the window loses the stream.
      if (flow.inbound > windowBytes * 2 || !this.count(data.length))
        return this.drop(message.stream);
      socket.write(data, (error) => {
        if (error || this.flows.get(message.stream) !== flow) return;
        flow.inbound -= data.length;
        if (data.length)
          this.send({
            type: "tcp",
            op: "credit",
            stream: message.stream,
            bytes: data.length,
          });
      });
    } else if (message.op === "credit") {
      flow.credit += message.bytes;
      if (flow.credit > 0) socket.resume();
    } else if (message.op === "end") socket.end();
    else if (message.op === "close") {
      // Let what was already written reach the socket.
      this.flows.delete(message.stream);
      socket.end();
      socket.resume();
      setTimeout(() => socket.destroy(), 2000).unref();
    }
  }
  drop(id: number) {
    const flow = this.flows.get(id);
    if (!flow) return;
    this.flows.delete(id);
    flow.socket.destroy();
    this.send({ type: "tcp", op: "close", stream: id });
  }
  destroy() {
    for (const { socket } of this.flows.values()) socket.destroy();
    this.flows.clear();
  }
}

const v4 = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT, which includes tailnets
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local and cloud metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
  ["168.63.129.16", 32], // Azure platform address
] as const)
  v4.addSubnet(net, bits, "ipv4");

// IPv6 is an allow list: global unicast only. That refuses loopback,
// unspecified, ULA, link-local, multicast, IPv4-mapped and NAT64 forms.
const global6 = new BlockList();
global6.addSubnet("2000::", 3, "ipv6");
const v6 = new BlockList();
for (const [net, bits] of [
  ["2001::", 23], // Teredo, benchmarking, ORCHID and other protocol blocks
  ["2001:db8::", 32],
  ["2002::", 16], // 6to4 carries an IPv4 address
  ["3fff::", 20],
] as const)
  v6.addSubnet(net, bits, "ipv6");

export function publicAddress(address: string) {
  if (address.includes("%")) return false;
  const family = isIP(address);
  if (family === 4) return !v4.check(address, "ipv4");
  if (family === 6)
    return global6.check(address, "ipv6") && !v6.check(address, "ipv6");
  return false;
}

export type Resolve = (host: string) => Promise<string[]>;
export type Connect = (address: string, port: number) => Socket;
export type DialerOptions = {
  // The coordinator's own public hosts, by name or address.
  blocked?: readonly string[];
  resolve?: Resolve;
  connect?: Connect;
  maxBytes?: number;
  maxStreams?: number;
  idleMs?: number;
  connectMs?: number;
};

const dns: Resolve = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);
const plain = (host: string) => host.toLowerCase().replace(/\.$/, "");
// One spelling per address, so two forms of it compare equal.
function canonical(address: string) {
  return isIP(address) === 6
    ? new URL("http://[" + address + "]").hostname.slice(1, -1)
    : address;
}

// Coordinator side, one per session.
export function dialer(send: TcpSend, options: DialerOptions = {}) {
  const resolve = options.resolve ?? dns;
  const open =
    options.connect ?? ((host, port) => connect({ host, port }) as Socket);
  const limit = options.maxBytes ?? maxTunnelBytes;
  const blocked = (options.blocked ?? []).map(plain);
  let used = 0;
  let stopped = false;
  const waiting = new Map<number, Socket | null>();
  const mux = new Mux(send, (bytes) => {
    used += bytes;
    if (used <= limit) return true;
    // Past the cap nothing more goes through this session.
    queueMicrotask(close);
    stopped = true;
    return false;
  });

  async function own() {
    const addresses = new Set(
      Object.values(networkInterfaces())
        .flat()
        .flatMap((i) => (i ? [canonical(i.address.split("%")[0])] : [])),
    );
    for (const host of blocked)
      if (isIP(host)) addresses.add(canonical(host));
      else
        for (const a of await resolve(host).catch(() => []))
          addresses.add(canonical(a));
    return addresses;
  }

  async function addresses(host: string, port: number) {
    if (port !== 80 && port !== 443) return [];
    const name = plain(host.replace(/^\[(.*)\]$/, "$1"));
    if (!/^[a-z0-9_.:-]+$/.test(name) || blocked.includes(name)) return [];
    const found = isIP(name) ? [name] : await resolve(name);
    const mine = await own();
    // One bad answer refuses the whole name.
    return found.every((a) => publicAddress(a) && !mine.has(canonical(a)))
      ? found
      : [];
  }

  // The checked address itself, so there is no second lookup to rebind.
  function attempt(id: number, address: string, port: number) {
    return new Promise<Socket | undefined>((done) => {
      const socket = open(address, port);
      waiting.set(id, socket);
      const fail = () => {
        clearTimeout(timer);
        socket.destroy();
        done(undefined);
      };
      const timer = setTimeout(fail, options.connectMs ?? 8000);
      socket.once("error", fail);
      socket.once("close", fail);
      socket.once("connect", () => {
        clearTimeout(timer);
        socket.off("error", fail);
        socket.off("close", fail);
        done(socket);
      });
    });
  }

  async function dial(id: number, host: string, port: number) {
    if (waiting.has(id) || mux.has(id)) return;
    const refuse = () => send({ type: "tcp", op: "close", stream: id });
    if (
      stopped ||
      mux.size + waiting.size >= (options.maxStreams ?? maxStreams)
    )
      return refuse();
    waiting.set(id, null);
    try {
      for (const address of (await addresses(host, port)).slice(0, 3)) {
        if (stopped || !waiting.has(id)) break;
        const socket = await attempt(id, address, port);
        if (!socket) continue;
        if (stopped || !waiting.has(id)) return void socket.destroy();
        socket.setTimeout(options.idleMs ?? 60_000, () => socket.destroy());
        waiting.delete(id);
        send({ type: "tcp", op: "opened", stream: id });
        return mux.attach(id, socket);
      }
    } catch {
      // A name that does not resolve is refused like any other.
    }
    if (waiting.delete(id)) refuse();
  }

  function close() {
    stopped = true;
    for (const socket of waiting.values()) socket?.destroy();
    waiting.clear();
    mux.destroy();
  }

  return {
    receive(message: TcpMessage) {
      if (message.op === "open")
        void dial(message.stream, message.host, message.port);
      else if (message.op === "close" && waiting.has(message.stream)) {
        waiting.get(message.stream)?.destroy();
        waiting.delete(message.stream);
      } else mux.receive(message);
    },
    close,
    get bytes() {
      return used;
    },
  };
}

// Container side: a small HTTP and CONNECT proxy on loopback.
export async function proxy(send: TcpSend) {
  const mux = new Mux(send);
  const waiting = new Map<
    number,
    { socket: Socket; ready: () => void; fail: () => void }
  >();
  const sockets = new Set<Socket>();
  let last = 0;

  function request(socket: Socket, head: Buffer, rest: Buffer) {
    const lines = head.toString("latin1").split("\r\n");
    const [method, target, version] = lines[0].split(" ");
    let url: URL | null = null;
    const tunnel = method === "CONNECT";
    url = URL.parse(tunnel ? "http://" + target : target);
    if (!url || !version || url.protocol !== "http:") return socket.destroy();
    const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
    // URL drops the default port, which for CONNECT is still meant.
    const port = url.port
      ? Number(url.port)
      : tunnel && !/:80$/.test(target)
        ? 0
        : 80;
    if (!host || !port || host.length > 253) return socket.destroy();
    let first = rest;
    if (!tunnel) {
      const upgrade = lines.some((l) => /^upgrade:/i.test(l));
      const kept = lines
        .slice(1)
        .filter(
          (l) =>
            l &&
            !/^proxy-/i.test(l) &&
            (upgrade || !/^(connection|keep-alive):/i.test(l)),
        );
      first = Buffer.concat([
        Buffer.from(
          [
            `${method} ${url.pathname}${url.search} ${version}`,
            ...kept,
            ...(upgrade ? [] : ["Connection: close"]),
            "",
            "",
          ].join("\r\n"),
          "latin1",
        ),
        rest,
      ]);
    }
    const stream = ++last;
    waiting.set(stream, {
      socket,
      ready() {
        if (tunnel) socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        mux.attach(stream, socket, first);
      },
      fail() {
        socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
      },
    });
    socket.once("close", () => {
      if (!waiting.delete(stream)) return;
      send({ type: "tcp", op: "close", stream });
    });
    send({ type: "tcp", op: "open", stream, host, port });
  }

  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let seen = Buffer.alloc(0);
    const read = (data: Buffer) => {
      seen = Buffer.concat([seen, data]);
      const end = seen.indexOf("\r\n\r\n");
      if (end === -1) {
        if (seen.length > 16 * 1024) socket.destroy();
        return;
      }
      socket.off("data", read);
      socket.pause();
      request(socket, seen.subarray(0, end), seen.subarray(end + 4));
    };
    socket.on("data", read);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  return {
    port,
    receive(message: TcpMessage) {
      const pending = waiting.get(message.stream);
      if (!pending) return mux.receive(message);
      if (message.op === "opened") {
        waiting.delete(message.stream);
        pending.ready();
      } else if (message.op === "close") {
        waiting.delete(message.stream);
        pending.fail();
      }
    },
    close() {
      mux.destroy();
      waiting.clear();
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}
