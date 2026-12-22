import assert from "node:assert/strict";
import { test } from "node:test";
import { Events, type Event } from "../src/events.js";
import { setup, book, until } from "./hosts-fixture.js";

async function listen(
  s: Awaited<ReturnType<typeof setup>>,
  token: string,
  since?: number,
) {
  const stop = new AbortController();
  const res = await fetch(
    s.base + "/api/v1/events" + (since === undefined ? "" : "?since=" + since),
    {
      headers: { authorization: "Bearer " + token },
      signal: stop.signal,
    },
  );
  const stream = { status: res.status, text: "", ended: false, stop };
  if (res.ok)
    void (async () => {
      const decoder = new TextDecoder();
      try {
        for await (const chunk of res.body as any)
          stream.text += decoder.decode(chunk);
        stream.ended = true;
      } catch {
        // Stopped by the test.
      }
    })();
  return Object.assign(stream, {
    events: () =>
      [...stream.text.matchAll(/^data: (.*)$/gm)].map(
        (m) => JSON.parse(m[1]) as Event,
      ),
    cursor: () =>
      Number([...stream.text.matchAll(/^id: (\d+)$/gm)].at(-1)?.[1]),
  });
}

test("the change feed says what changed, recovers and resets", async (t) => {
  const s = await setup({ offlineMs: 200 }, { heartbeatMs: 50, recheckMs: 50 });
  t.after(s.close);
  const app = await listen(s, "alice+phone");
  const other = await listen(s, "bob+phone");
  await until(() => app.cursor());
  const start = app.cursor();
  const host = s.fakeHost("alice+mac");
  await host.start();
  const pair = await book(s.json, "alice", "Secret goal text");
  await until(() =>
    app.events().some((e) => e.type === "session" && e.lease === pair.lease),
  );
  assert(app.events().some((e) => e.type === "devices"));
  // Nothing about the session itself.
  assert(!app.text.includes("Secret"));
  for (const event of app.events())
    assert.deepEqual(
      Object.keys(event).filter(
        (k) => !["seq", "type", "task", "lease"].includes(k),
      ),
      [],
    );
  await until(() => app.text.includes(": ping"));
  app.stop.abort();

  // Going offline is a change too, and it is replayed from the cursor.
  const cursor = app.cursor();
  await host.stop();
  await new Promise((r) => setTimeout(r, 400));
  const back = await listen(s, "alice+phone", cursor);
  await until(() => back.events().some((e) => e.type === "devices"));
  assert(back.events().every((e) => e.seq > cursor && e.type !== "reset"));
  back.stop.abort();
  const all = await listen(s, "alice+phone", start);
  await until(() => all.events().length > 2);
  assert.deepEqual(
    all.events().map((e) => e.seq),
    all.events().map((_, i) => start + 1 + i),
  );
  all.stop.abort();
  // A cursor from before a restart.
  const old = await listen(s, "alice+phone", 5);
  await until(() => old.events().length);
  assert.equal(old.events()[0].type, "reset");
  old.stop.abort();

  assert.deepEqual(other.events(), []);
  other.stop.abort();

  // At most 8 streams for a person.
  await until(() => !s.events.full("alice"));
  const open: Awaited<ReturnType<typeof listen>>[] = [];
  for (let i = 0; i < 8; i++) open.push(await listen(s, "alice+phone"));
  assert.equal((await listen(s, "alice+phone")).status, 429);
  assert.equal((await listen(s, "bob+phone")).status, 200);
  // A removed link closes its streams.
  s.revoked.add("phone");
  await until(() => open.every((stream) => stream.ended));
});

test("a gap larger than the buffer resets", () => {
  const events = new Events(0, 3);
  const seen: Event[] = [];
  const first = events.subscribe("a", undefined, () => {});
  first.close();
  for (let i = 0; i < 5; i++) {
    events.publish("a", { type: "devices" });
    events.subscribe("a", undefined, () => {}).close();
  }
  events.subscribe("a", first.seq, (e) => seen.push(e)).close();
  assert.deepEqual(seen, [{ seq: first.seq + 5, type: "reset" }]);
  seen.length = 0;
  events.subscribe("a", first.seq + 2, (e) => seen.push(e)).close();
  assert.equal(seen.length, 3);
});
