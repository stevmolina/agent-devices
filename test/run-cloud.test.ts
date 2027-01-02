import assert from "node:assert/strict";
import { test } from "node:test";
import { Readable } from "node:stream";
import { download, publicLookup } from "../src/download.js";
import {
  BookingConflict,
  NotCreated,
  Registry,
  type Action,
} from "../src/provider.js";
import { quotePrice } from "../src/routing.js";
import { runCloud } from "../src/run-cloud.js";

const secret = "synthetic-key";
const key = "allocation-key";
const mp4 = Buffer.from([0, 0, 0, 8, ...Buffer.from("ftypisom")]);
const png = (width: number, height: number) => {
  const data = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(data);
  data.writeUInt32BE(width, 16);
  data.writeUInt32BE(height, 20);
  return data;
};
const node = (label: string, extra: object = {}) => ({
  id: label,
  path: "0",
  role: "text",
  label,
  value: null,
  identifier: null,
  bounds: { x: 1, y: 2, width: 3, height: 4 },
  states: {
    enabled: true,
    focused: null,
    selected: null,
    checked: null,
    expanded: null,
    focusable: null,
    clickable: null,
    scrollable: null,
    editable: false,
    secure: false,
    ...extra,
  },
  native: {
    platform: "android",
    className: "android.widget.EditText",
    packageName: null,
    resourceId: null,
    contentDescription: null,
    checkable: false,
    longClickable: false,
    password: false,
  },
  children: [],
});

// One device in memory, behind the SDK's real transport.
function service(platform: "ios" | "android" = "android") {
  const calls: { method: string; path: string; body: any; key: string }[] = [];
  const state = {
    status: "",
    tags: {} as Record<string, string>,
    recording: "",
    focused: true,
    // iPhone: the field, and how many pastes get lost first.
    text: "",
    lost: 0,
    clipboard: "",
    loading: 0,
    stuck: false,
    create: [] as (() => Response | never)[],
  };
  const session = () => ({
    id: "one",
    orgId: "org",
    platform,
    status: state.status,
    tags: state.tags,
    url: "https://viewer.example/?token=private",
    stream: { codec: "auto", viewerCodec: "auto", hostCodec: "auto" },
    codec: "auto",
    createdAt: "2027-01-02T00:00:00Z",
    metering: {
      status: "accruing",
      billedSeconds: 61,
      currency: "USD",
      totalUsd: "0.020333",
      endedAt: state.status === "released" ? "2027-01-02T00:01:01Z" : null,
    },
  });
  const film = () => ({
    id: "rec-1",
    sessionId: "one",
    platform,
    status: state.recording,
    byteSize: mp4.length,
    createdAt: "2027-01-02T00:00:01Z",
  });
  const transport = (async (url: string, init: RequestInit = {}) => {
    const { origin, pathname } = new URL(url);
    assert.equal(origin, "https://api.run.cloud");
    const method = init.method ?? "GET";
    const headers = new Headers(init.headers);
    assert.equal(headers.get("authorization"), "Bearer " + secret);
    assert(init.signal);
    assert.equal(
      init.redirect,
      pathname.endsWith("/download") ? "follow" : "error",
    );
    const body =
      typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    const path = pathname.replace("/run-cloud/", "");
    calls.push({
      method,
      path,
      body,
      key: headers.get("idempotency-key") ?? "",
    });
    const at = platform + "/one";
    if (method === "POST" && path === platform) {
      const reply = state.create.shift();
      if (reply) return reply();
      state.status = "active";
      state.tags = body.tags;
      return Response.json(session());
    }
    if (method === "GET" && (path === "simulators" || path === platform))
      return Response.json(state.status ? [session()] : []);
    if (path === at) {
      if (method === "DELETE" && !state.stuck) state.status = "released";
      return Response.json(session());
    }
    if (path === at + "/recordings") {
      if (method === "POST") state.recording = "recording";
      return Response.json(
        method === "POST" ? film() : state.recording ? [film()] : [],
      );
    }
    if (path === at + "/recordings/rec-1/stop") state.recording = "ready";
    if (path.startsWith(at + "/recordings/rec-1"))
      return path.endsWith("/download")
        ? new Response(mp4, { headers: { "content-type": "video/mp4" } })
        : Response.json({ ...film(), events: [] });
    if (path === at + "/screenshot")
      return new Response(
        platform === "ios" ? png(1170, 2532) : png(1080, 2400),
        { headers: { "content-type": "image/png" } },
      );
    if (path.startsWith(at + "/accessibility")) {
      const empty = state.loading-- > 0;
      return Response.json({
        schemaVersion: 1,
        platform,
        capturedAt: "2027-01-02T00:00:00Z",
        screen: {
          width: empty ? 0 : 390,
          height: empty ? 0 : 844,
          unit: platform === "ios" ? "points" : "pixels",
        },
        nodeCount: 1,
        truncated: false,
        roots: [
          platform === "ios"
            ? {
                ...node("Save", { editable: true }),
                value: state.text,
                native: {
                  platform: "ios",
                  type: "Button",
                  roleDescription: null,
                  subrole: null,
                  title: null,
                  help: null,
                },
              }
            : node("Save", { editable: true, focused: state.focused }),
        ],
      });
    }
    if (path === at + "/interactions") {
      const { action } = body;
      if (action === "setClipboard") state.clipboard = body.text;
      if (action === "pressKey" && platform === "ios" && state.lost-- <= 0)
        state.text += state.clipboard;
      return Response.json({
        ok: true,
        requestId: headers.get("x-run-cloud-request-id") ?? body.requestId,
        sessionId: "one",
        platform,
        action,
        status: "completed",
        acceptedAt: "2027-01-02T00:00:00Z",
        completedAt: "2027-01-02T00:00:00Z",
        durationMs: 1,
        ...(action === "tap" || action === "swipe"
          ? { result: { pointCount: 1 } }
          : {}),
      });
    }
    if (path === at + "/app/launch" || path.endsWith("launch"))
      return Response.json({
        ok: true,
        platform,
        sessionId: "one",
        bundleId: body.bundleId,
      });
    throw new Error("Unexpected call " + method + " " + path);
  }) as typeof fetch;
  const provider = runCloud(secret, { transport });
  const target = provider.targets.find((t) => t.os === platform)!;
  return {
    calls,
    state,
    provider,
    transport,
    target,
    book: (input: object = {}) =>
      provider.acquire({ target, key, minutes: 5, ...input }),
    actions: () =>
      calls.filter((c) => c.path.endsWith("/interactions")).map((c) => c.body),
  };
}
const failed = (status: number, code: string) => () =>
  Response.json(
    { error: { code, message: "https://viewer.example/?token=private" } },
    { status },
  );

test("one key books one bounded device, also for concurrent callers", async () => {
  const s = service();
  let dispatched = 0;
  const dispatch = () => {
    // Nothing may exist before the coordinator has written its record.
    assert(!s.calls.some((c) => c.method === "POST"));
    dispatched++;
  };
  const [a, b] = await Promise.all([
    s.book({ dispatch }),
    s.book({ dispatch }),
  ]);
  assert.equal(a, b);
  assert.match(a, /^android:one:[a-f0-9]{32}$/);
  assert.equal(dispatched, 1);
  const creates = s.calls.filter(
    (c) => c.method === "POST" && c.path === "android",
  );
  assert.equal(creates.length, 1);
  assert.equal(creates[0].body.hardTimeout, "5m");
  assert(!JSON.stringify(s.calls).includes(key));
  assert.equal(s.state.recording, "recording");
  await assert.rejects(s.book({ minutes: 6 }), /conflict/);
  // A restarted server finds the same device and cannot book a second one.
  const fresh = runCloud(secret, { transport: s.transport });
  assert.equal(await fresh.reconcile!(key), a);
  await assert.rejects(
    fresh.acquire({ target: s.target, key, minutes: 5 }),
    BookingConflict,
  );
});

test("a lost reply repeats with the same key, a clear refusal never does", async () => {
  const s = service();
  s.state.create.push(() => {
    throw new TypeError("fetch failed");
  });
  await s.book();
  const creates = s.calls.filter(
    (c) => c.method === "POST" && c.path === "android",
  );
  assert.equal(creates.length, 2);
  assert(creates[0].key && creates[0].key === creates[1].key);

  for (const [status, code, expected] of [
    [401, "unauthorized", "RUN_CLOUD_KEY_REJECTED"],
    [402, "payment_required", "RUN_CLOUD_BILLING"],
    [503, "simulator_capacity_unavailable", "RUN_CLOUD_NO_CAPACITY"],
  ] as const) {
    const t = service();
    t.state.create.push(failed(status, code));
    await assert.rejects(
      t.book(),
      (e) => e instanceof NotCreated && e.message === expected,
    );
    assert.equal(
      t.calls.filter((c) => c.method === "POST").length,
      1,
      expected,
    );
  }

  // After a lost reply, a refusal proves nothing about the first try.
  const u = service();
  u.state.create.push(
    failed(500, "internal"),
    failed(503, "simulator_capacity_unavailable"),
  );
  await assert.rejects(u.book(), (e) => !(e instanceof NotCreated));
});

test("release needs proof, then returns the video and the metered cost", async () => {
  const s = service();
  const lease = await s.book();
  assert.equal(await s.provider.actualCents!(lease), undefined);
  s.state.stuck = true;
  assert.equal(await s.provider.release(lease), false);
  s.state.stuck = false;
  // After a restart too, because the provider keeps the video.
  const fresh = runCloud(secret, { transport: s.transport });
  assert.equal(await fresh.release(lease), true);
  assert.deepEqual(await fresh.replay!(lease), {
    data: mp4,
    mime: "video/mp4",
  });
  assert.equal(await fresh.actualCents!(lease), 3);
  const stop = s.calls.findIndex((c) => c.path.endsWith("/stop"));
  const remove = s.calls.findIndex((c) => c.method === "DELETE");
  assert(stop > 0 && stop < remove);
});

test("release never ends a device that Shiply did not book", async () => {
  const s = service();
  const lease = await s.book();
  s.state.tags = { "shiply-allocation": "0".repeat(32) };
  assert.equal(await s.provider.release(lease), false);
  assert(!s.calls.some((c) => c.method === "DELETE"));
});

test("coordinates are points on iPhone and pixels on Android", async () => {
  const phone = service("ios");
  const lease = await phone.book();
  await phone.provider.act(lease, { type: "tap", x: 195, y: 422 });
  assert.deepEqual(
    { x: phone.actions()[0].x, y: phone.actions()[0].y },
    { x: 0.5, y: 0.5 },
  );
  const info = await phone.provider.act(lease, { type: "info" });
  assert.equal(JSON.parse(info.data!.toString()).screenWidth, 390);

  const s = service();
  const other = await s.book();
  await s.provider.act(other, { type: "tap", x: 540, y: 600 });
  assert.equal(s.actions()[0].y, 0.25);
  await assert.rejects(
    s.provider.act(other, { type: "tap", x: 5000, y: 1 }),
    /OUTSIDE_SCREEN/,
  );
  await s.provider.act(other, {
    type: "scroll",
    direction: "down",
    amount: 600,
    x: 540,
    y: 1200,
  });
  const { from, to } = s.actions().at(-1);
  assert.deepEqual([from.y, to.y], [0.5, 0.25]);
});

test("Android text is pasted only into a focused field", async () => {
  const s = service();
  const lease = await s.book();
  await s.provider.act(lease, { type: "type", text: "qa 'x' áé" });
  assert.deepEqual(
    s.actions().map((a) => a.action),
    ["setClipboard", "pressKey"],
  );
  assert.equal(s.actions()[0].text, "qa 'x' áé");
  s.state.focused = false;
  await assert.rejects(
    s.provider.act(lease, { type: "type", text: "lost" }),
    /NO_FOCUSED_FIELD/,
  );
  assert.equal(s.actions().length, 2);
});

test("iPhone text is checked, and sent again when the keyboard ate it", async () => {
  const s = service("ios");
  const lease = await s.book();
  await s.provider.act(lease, { type: "type", text: "Kate áé" });
  assert.equal(s.state.text, "Kate áé");
  s.state.lost = 1;
  await s.provider.act(lease, { type: "type", text: "!" });
  assert.equal(s.state.text, "Kate áé!");
  s.state.lost = 9;
  await assert.rejects(
    s.provider.act(lease, { type: "type", text: "lost" }),
    /TEXT_NOT_ENTERED/,
  );
});

test("an iPhone app that is still opening is read once it has a screen", async () => {
  const s = service("ios");
  const lease = await s.book();
  s.state.loading = 2;
  const { data } = await s.provider.act(lease, { type: "elements" });
  const [item] = JSON.parse(data!.toString());
  assert.equal(item.AXLabel, "Save");
  assert.equal(item.type, "Button");
  assert.deepEqual(item.frame, { x: 1, y: 2, width: 3, height: 4 });
});

test("provider errors never carry signed links, and no shell is offered", async () => {
  const s = service();
  const lease = await s.book();
  const broken = runCloud(secret, {
    transport: (async () => failed(400, "bad")()) as unknown as typeof fetch,
  });
  await assert.rejects(
    broken.act(lease, { type: "launch", appId: "a.b" }),
    (e: Error) => !/token|viewer|synthetic/.test(e.message),
  );
  for (const action of [
    { type: "exec", cmd: "id" },
    { type: "read", path: "a.txt" },
    { type: "record", state: "start" },
  ] as Action[])
    await assert.rejects(s.provider.act(lease, action), /Unsupported/);
  await assert.rejects(s.provider.act("ios:../x:1", { type: "screen" }));
});

test("the price covers the booking and one spare minute, and expires", () => {
  const { provider, target } = service();
  const now = Date.UTC(2027, 0, 2);
  const quote = quotePrice(provider, target, 5, 0, now);
  assert.equal(quote.reservationCents, 13);
  assert(quote.expectedCents! > 10 && quote.expectedCents! < 10.2);
  assert.equal(
    quotePrice(provider, target, 5, 0, Date.UTC(2027, 3, 2)).stale,
    true,
  );
  const plan = new Registry([provider]).plan({
    ...target,
    capabilities: ["exec"],
  });
  assert.equal(plan[0].reason, "missing capability");
});

test("app links are fetched only from public HTTPS hosts and within the size", async () => {
  const replies = (...list: [number, object, string?][]) => {
    const seen: string[] = [];
    const request = ((url: URL, options: any, done: (r: any) => void) => {
      assert.equal(options.lookup, publicLookup);
      seen.push(url.href);
      const [statusCode, headers, body = ""] = list.shift()!;
      const res = Object.assign(
        Readable.from(body ? [Buffer.from(body)] : []),
        {
          statusCode,
          headers,
          complete: true,
        },
      );
      queueMicrotask(() => done(res));
      return { on: () => undefined };
    }) as any;
    return { request, seen };
  };
  const ok = replies([302, { location: "/next.apk" }], [200, {}, "PK-app"]);
  assert.equal(
    (await download("https://a.example/app.apk", 100, ok)).toString(),
    "PK-app",
  );
  assert.deepEqual(ok.seen[1], "https://a.example/next.apk");
  for (const url of [
    "http://a.example/x",
    "https://127.0.0.1/x",
    "https://[::1]/x",
    "https://2130706433/x",
    "https://user:pw@a.example/x",
    "https://a.example:8080/x",
    "file:///etc/passwd",
  ])
    await assert.rejects(download(url, 100, replies()), /INVALID_URL/, url);
  await assert.rejects(
    download(
      "https://a.example/x",
      100,
      replies([302, { location: "http://169.254.169.254/" }]),
    ),
    /INVALID_URL/,
  );
  await assert.rejects(
    download("https://a.example/x", 3, replies([200, {}, "PK-app"])),
    /DOWNLOAD_FAILED/,
  );
  await assert.rejects(
    new Promise((resolve, reject) =>
      publicLookup("localhost", { all: true }, (e, a) =>
        e ? reject(e) : resolve(a),
      ),
    ),
    /Refused/,
  );
});
