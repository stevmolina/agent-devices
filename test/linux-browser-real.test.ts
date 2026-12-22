// The real worker as a local child process: a real browser, the real Huerta
// export, the real tunnel. The container itself is not covered here.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { linuxBrowser } from "../src/linux-browser.js";
import type { Browser, Provider } from "../src/provider.js";

const child = () => {
  const worker = spawn(
    process.execPath,
    ["--import", "tsx", "scripts/session-worker.ts"],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  return Duplex.from({ readable: worker.stdout, writable: worker.stdin });
};
// Headless runs use the shell build, so ask by launching.
const ready =
  process.platform === "linux" &&
  existsSync("artifacts/huerta/dist/index.html") &&
  (await chromium.launch().then(
    async (b) => (await b.close(), true),
    () => false,
  ));

type Element = {
  id?: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

async function find(p: Provider, id: string, wanted: (e: Element) => unknown) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const { text } = await p.act(id, { type: "elements" });
    const found = (JSON.parse(text!) as Element[]).find(wanted);
    if (found) return found;
    await sleep(250);
  }
  throw Error("Element not found");
}
// A public site on a fake DNS. It can redirect anywhere.
async function network(t: TestContext) {
  const site = createServer((req, res) => {
    const to = new URL(req.url!, "http://site.test").searchParams.get("to");
    if (to) return void res.writeHead(302, { location: to }).end();
    res.end("<title>Tunnelled</title><h1>Through the tunnel</h1>");
  });
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  t.after(() => {
    site.closeAllConnections();
    site.close();
  });
  const dialled: string[] = [];
  const resolved: string[] = [];
  const p = linuxBrowser({
    connect: child,
    tunnel: {
      async resolve(host) {
        resolved.push(host);
        if (host === "site.test") return ["93.184.216.34"];
        if (host === "inside.test") return ["10.0.0.1"];
        throw Error("offline test");
      },
      connect(address) {
        dialled.push(address);
        return connect((site.address() as { port: number }).port);
      },
    },
  });
  return { p, dialled, resolved };
}

// A private name, private literals and a public page that redirects to them.
// The fake site answers every connection, so a leak would show its text.
async function refused(p: Provider, id: string, dialled: string[]) {
  const inward = [
    "http://inside.test/",
    "http://10.0.0.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://100.100.100.100/",
  ];
  for (const url of [
    ...inward,
    ...inward.map((to) => "http://site.test/go?to=" + encodeURIComponent(to)),
  ]) {
    await p.act(id, { type: "open-url", url });
    assert.doesNotMatch(
      (await p.act(id, { type: "inspect" })).text!,
      /Through the tunnel/,
      url,
    );
  }
  assert(dialled.every((a) => a === "93.184.216.34"));
}

async function tap(p: Provider, id: string, testId: string) {
  const e = await find(p, id, (e) => e.id === testId);
  await p.act(id, {
    type: "tap",
    x: Math.round(e.x + e.width / 2),
    y: Math.round(e.y + e.height / 2),
  });
}

async function waitForText(p: Provider, id: string, expected: RegExp) {
  let page = "";
  for (let attempt = 0; attempt < 20; attempt++) {
    page = (await p.act(id, { type: "inspect" })).text!;
    if (expected.test(page)) return;
    await sleep(250);
  }
  assert.match(page, expected);
}

test(
  "books a room in Huerta, opens a site by tunnel and records it",
  { skip: !ready && "needs artifacts/huerta and Chromium", timeout: 120_000 },
  async (t) => {
    const { p, dialled, resolved } = await network(t);
    const id = await p.acquire({
      target: {
        os: "linux",
        kind: "container",
        browser: "pixel" satisfies Browser,
        capabilities: [],
      },
      key: "real",
      minutes: 2,
    });
    t.after(() => p.release(id));
    const before = (await p.act(id, { type: "screen" })).data!;
    assert.equal(before.subarray(0, 3).toString("hex"), "ffd8ff");
    await tap(p, id, "today.bookRoom");
    await tap(p, id, "rooms.room.patio");
    const after = (await p.act(id, { type: "screen" })).data!;
    assert(!after.equals(before), "the frame did not change");
    await tap(p, id, "booking.confirm");
    await waitForText(p, id, /Reserva confirmada/);
    if (process.env.SHOT)
      await writeFile(
        process.env.SHOT,
        (await p.act(id, { type: "screen" })).data!,
      );
    // The fixture is on loopback and never went to the dialer.
    assert(!resolved.includes("127.0.0.1") && !resolved.includes("localhost"));
    assert.deepEqual(dialled, []);

    await p.act(id, { type: "open-url", url: "http://site.test/" });
    assert.match(
      (await p.act(id, { type: "inspect" })).text!,
      /Through the tunnel/,
    );
    assert(dialled.length && dialled.every((a) => a === "93.184.216.34"));
    await refused(p, id, dialled);

    assert.equal(await p.release(id), true);
    const video = await p.replay(id);
    assert(video, "no video");
    assert.equal(video.mime, "video/mp4");
    assert(video.data.length < 24 * 1024 * 1024);
    const dir = await mkdtemp(join(tmpdir(), "replay-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, "replay.mp4");
    await writeFile(file, video.data);
    const { stdout } = await promisify(execFile)(
      process.env.FFPROBE ?? "ffprobe",
      [
        ...["-v", "error", "-select_streams", "v:0"],
        ...["-show_entries", "stream=codec_name,width,height:format=duration"],
        ...["-of", "json", file],
      ],
    );
    const probe = JSON.parse(stdout);
    assert.equal(probe.streams[0].codec_name, "h264");
    assert(Number(probe.format.duration) > 1);
    t.diagnostic(
      `video ${video.data.length} bytes, ${probe.format.duration}s, ${probe.streams[0].width}x${probe.streams[0].height}`,
    );
  },
);

for (const [profile, width] of [
  ["chromium", 1280],
  ["firefox", 1280],
  ["webkit", 1280],
  ["iphone", 390],
  ["compact", 320],
] as const)
  test(
    profile + " shows the fixture, uses the tunnel and records",
    { skip: !ready && "needs artifacts/huerta and Chromium", timeout: 120_000 },
    async (t) => {
      const { p, dialled, resolved } = await network(t);
      const id = await p.acquire({
        target: {
          os: "linux",
          kind: "container",
          browser: profile,
          capabilities: [],
        },
        key: profile,
        minutes: 2,
      });
      t.after(() => p.release(id));
      const info = JSON.parse((await p.act(id, { type: "info" })).text!);
      assert.equal(info.width, width);
      await tap(p, id, "today.bookRoom");
      await waitForText(p, id, /Sala Patio/);
      // The fixture loaded over loopback, never through the dialer.
      assert.deepEqual([dialled, resolved], [[], []]);
      await p.act(id, { type: "open-url", url: "http://site.test/" });
      assert.match(
        (await p.act(id, { type: "inspect" })).text!,
        /Through the tunnel/,
      );
      await refused(p, id, dialled);
      await p.release(id);
      const video = await p.replay(id);
      assert.equal(video?.mime, "video/mp4");
    },
  );
