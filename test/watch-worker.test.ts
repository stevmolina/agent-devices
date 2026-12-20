import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { duplexPair, Readable } from "node:stream";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { observation } from "../src/qa/contract.js";
import { spawn } from "node:child_process";
import { isolated, workerStream, type Send } from "../src/qa/isolated.js";
import { browsers } from "../src/qa/humboldt.js";
import { watchPage } from "../src/qa/watch-page.js";
import { maxCommandBytes, record, records } from "../src/qa/watch.js";
import { localWeb } from "../src/qa/web.js";

const jpeg = Buffer.from([255, 216, 255, 217]);
const input = { changes: ["web/home.ts"], iosBuildReady: false };
const evidence = {
  revision: "a".repeat(40),
  status: "linux-only",
  minutes: 0,
  cents: 0,
  profiles: browsers.map((target) => ({
    target,
    engine: "Fixture",
    passed: true,
    checks: 11,
    video: "example-video",
    shots: [{ step: "inicio", data: "example-screenshot" }],
  })),
};

test(
  "two live Linux browsers produce JPEGs and record a normalized tap on only one",
  {
    timeout: 40_000,
  },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "shiply-watch-"));
    const server = createServer((_, res) => {
      res.setHeader("Content-Type", "text/html");
      res.end(`<!doctype html><button style="position:fixed;inset:45% 45%"
      onclick="document.querySelector('output').textContent='clicked'">Click</button>
      <output>waiting</output>`);
    });
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, t.signal]);
    const profiles = ["web-chromium", "web-firefox"] as const;
    const controls = new Map<string, Send>();
    const frames = new Map<string, Buffer>();
    const captured = Promise.withResolvers<void>();
    const live = {
      active(target: string, send: Send | null) {
        if (send) controls.set(target, send);
        else controls.delete(target);
      },
      frame(target: string, value: string) {
        frames.set(target, Buffer.from(value, "base64"));
        if (frames.size === profiles.length) captured.resolve();
      },
    };
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    assert(address && typeof address === "object");
    const url = "http://127.0.0.1:" + address.port;
    const driver = localWeb(url, "fixture", live);
    const opening = profiles.map((target) =>
      driver.open({
        target,
        signal,
        videoPath: join(dir, target + ".webm"),
        app: {
          id: "fixture",
          name: "Fixture",
          revision: "0".repeat(40),
          launch: { web: { url, reset: [] } },
        },
      }),
    );
    try {
      const [chromium, firefox] = await Promise.all(opening);
      await Promise.race([
        captured.promise,
        sleep(5_000, undefined, { signal }).then(() => {
          throw Error("Both browsers must send a live frame");
        }),
      ]);
      for (const frame of frames.values())
        assert.deepEqual(frame.subarray(0, 3), jpeg.subarray(0, 3));
      const send = controls.get("web-chromium")!;
      const pause = send("pause");
      const next = chromium.betweenSteps!(0);
      await pause;
      await send("tap", 0.5, 0.5);
      const observe = observation.parse({
        type: "text",
        on: { by: "css", value: "output" },
      });
      assert.equal(await chromium.observe(observe), "clicked");
      assert.equal(await firefox.observe(observe), "waiting");
      await send("resume");
      await next;
      for (const [index, session] of [chromium, firefox].entries()) {
        assert.deepEqual(await session.close(), { video: true });
        const video = await readFile(join(dir, profiles[index] + ".webm"));
        assert.equal(video.subarray(0, 4).toString("hex"), "1a45dfa3");
      }
      assert.equal(controls.size, 0);
    } finally {
      controller.abort();
      const sessions = await Promise.allSettled(opening);
      await Promise.all(
        sessions.map((s) => s.status === "fulfilled" && s.value.close()),
      );
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test("pause waits for a step boundary, affects one profile, and drains an in-flight tap", async () => {
  const signal = new AbortController().signal;
  const controls = new Map<string, Send>();
  const frames = new Map<string, string>();
  const live = {
    active(target: string, send: Send | null) {
      if (send) controls.set(target, send);
      else controls.delete(target);
    },
    frame(target: string, value: string) {
      frames.set(target, value);
    },
  };
  const tapping = Promise.withResolvers<void>();
  const taps: number[][] = [];
  const page = {
    capture: async () => jpeg,
    async tap(x: number, y: number) {
      taps.push([x, y]);
      await tapping.promise;
    },
  };
  const first = watchPage("web-chromium", live, page, signal);
  const second = watchPage("web-firefox", live, page, signal);
  try {
    assert.equal(controls.size, 2);
    const send = controls.get("web-chromium")!;
    let granted = false;
    const pause = send("pause").then(() => {
      granted = true;
    });
    await second.betweenSteps(0);
    assert.equal(granted, false);
    await assert.rejects(send("pause"), /already in use/);
    await assert.rejects(send("tap", 0.5, 0.5), /not paused/);
    await assert.rejects(
      controls.get("web-firefox")!("tap", 0.5, 0.5),
      /not paused/,
    );
    assert.equal(frames.get("web-chromium"), jpeg.toString("base64"));
    assert.equal(frames.get("web-firefox"), jpeg.toString("base64"));

    let continued = false;
    const nextStep = first.betweenSteps(0).then(() => {
      continued = true;
    });
    await pause;
    assert.equal(continued, false);
    await assert.rejects(send("tap", 1.01, 0.5), /Invalid tap/);
    const tap = send("tap", 0.5, 0.9);
    await assert.rejects(send("tap", 0, 0), /Another tap/);
    const resume = send("resume");
    await assert.rejects(send("tap", 0.5, 0.5), /not paused/);
    assert.equal(continued, false);
    tapping.resolve();
    await Promise.all([tap, nextStep, resume]);
    assert.deepEqual(taps, [[0.5, 0.9]]);
    first.close();
    await assert.rejects(send("pause"), /closed/);
    assert.deepEqual([...controls.keys()], ["web-firefox"]);
  } finally {
    first.close();
    second.close();
  }
});

test("heartbeats extend only an active pause, which expires after inactivity", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let send!: Send;
  const signal = new AbortController().signal;
  const view = watchPage(
    "web-chromium",
    {
      active(_, control) {
        if (control) send = control;
      },
      frame() {},
    },
    { capture: async () => jpeg, tap: async () => {} },
    signal,
  );
  try {
    await assert.rejects(send("heartbeat"), /not paused/);
    const pause = send("pause");
    let continued = false;
    const nextStep = view.betweenSteps(0).then(() => {
      continued = true;
    });
    await pause;
    t.mock.timers.tick(20_000);
    await send("heartbeat");
    t.mock.timers.tick(20_000);
    assert.equal(continued, false);
    t.mock.timers.tick(10_000);
    await nextStep;
    await assert.rejects(send("tap", 0.5, 0.5), /not paused/);
  } finally {
    view.close();
  }
});

test("the job abort closes a profile and rejects a pending pause or paused step", async () => {
  for (const grant of [false, true]) {
    const abort = new AbortController();
    let send!: Send;
    let closed = false;
    const view = watchPage(
      "web-chromium",
      {
        active(_, control) {
          if (control) send = control;
          else closed = true;
        },
        frame() {},
      },
      { capture: async () => jpeg, tap: async () => {} },
      abort.signal,
    );
    const pause = send("pause");
    const result = grant ? view.betweenSteps(0) : pause;
    if (grant) await pause;
    const stopped = assert.rejects(result, grant ? /deadline/ : /closed/);
    abort.abort(Error("deadline"));
    await stopped;
    assert.equal(closed, true);
    await assert.rejects(send("tap", 0, 0), /closed/);
  }
});

test("the bidirectional worker keeps controls scoped while delivering unchanged evidence", async () => {
  const [host, worker] = duplexPair();
  const closed: string[] = [];
  const frames: string[] = [];
  const secondActive = Promise.withResolvers<Send>();
  const firstActive = Promise.withResolvers<Send>();
  const job = isolated(
    input,
    {
      active(target, send) {
        if (!send) closed.push(target);
        else if (target === "web-chromium") firstActive.resolve(send);
        else secondActive.resolve(send);
      },
      frame(target, image) {
        frames.push(target);
        assert.equal(image, jpeg.toString("base64"));
      },
    },
    () => host,
  );
  const messages = records(worker, maxCommandBytes);
  try {
    assert.deepEqual((await messages.next()).value, {
      type: "start",
      input,
      live: true,
    });
    worker.write('{"type":"active","target":');
    worker.write('"web-chromium"}\n');
    worker.write(record({ type: "active", target: "web-firefox" }));
    worker.write(
      record({
        type: "frame",
        target: "web-chromium",
        jpeg: jpeg.toString("base64"),
      }),
    );
    const first = await firstActive.promise;
    const second = await secondActive.promise;
    await assert.rejects(first("tap", -1, 0.5));
    const pause = first("pause");
    const tap = second("tap", 0.2, 0.7);
    assert.deepEqual((await messages.next()).value, {
      type: "command",
      id: 1,
      target: "web-chromium",
      action: "pause",
    });
    assert.deepEqual((await messages.next()).value, {
      type: "command",
      id: 2,
      target: "web-firefox",
      action: "tap",
      x: 0.2,
      y: 0.7,
    });
    worker.write(record({ type: "ack", id: 1 }));
    worker.write(
      record({ type: "ack", id: 2, error: "Profile is not paused" }),
    );
    await Promise.all([pause, assert.rejects(tap, /not paused/)]);
    const resume = first("resume");
    assert.deepEqual((await messages.next()).value, {
      type: "command",
      id: 3,
      target: "web-chromium",
      action: "resume",
    });
    worker.write(record({ type: "closed", target: "web-chromium" }));
    await assert.rejects(resume, /closed/);
    await assert.rejects(first("pause"), /closed/);
    worker.end(record({ type: "result", value: evidence }));
    assert.deepEqual(await job, evidence);
    assert.deepEqual(frames, ["web-chromium"]);
    assert.deepEqual(closed, ["web-chromium", "web-firefox"]);
  } finally {
    worker.destroy();
  }
});

test("transport rejects a missing result and bounds both partial and complete records", async () => {
  const [host, worker] = duplexPair();
  const job = isolated(input, undefined, () => host);
  worker.resume();
  worker.end();
  await assert.rejects(job, /Isolated Linux run failed/);
  const next = (chunks: string[]) => records(Readable.from(chunks), 4).next();
  await assert.rejects(next(["123", "45\n"]), /too large/);
  await assert.rejects(next(["123"]), /Incomplete/);
  assert.deepEqual((await next(["1234\n"])).value, 1234);
});

test("worker may close input before final output drains, but must exit successfully", async () => {
  const receive = (code: number) =>
    isolated(input, undefined, () => {
      const child = spawn(process.execPath, [
        "-e",
        `
      process.stdin.once("data", () => {
        process.stdin.destroy();
        setTimeout(() => {
          process.stdout.write(${JSON.stringify(record({ type: "result", value: evidence }))});
          process.exitCode = ${code};
        }, 40);
      })
    `,
      ]);
      return workerStream(child, () => {});
    });
  assert.deepEqual(await receive(0), evidence);
  await assert.rejects(receive(1), /Isolated Linux run failed/);
});
