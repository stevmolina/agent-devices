import assert from "node:assert/strict";
import { test } from "node:test";

import { deviceFlow } from "../studio/preview/device-flow.js";
import { savedScreenAction, taskOutcome } from "../studio/preview/history.js";

test("task history distinguishes released, stopping and unbooked devices", () => {
  assert.equal(
    taskOutcome({ state: "released", leases: [] }),
    "Device stopped",
  );
  assert.equal(
    taskOutcome({ state: "cleanup", leases: [{ state: "ready" }] }),
    "Still stopping",
  );
  assert.equal(taskOutcome({ state: "unbooked", leases: [] }), "No booking");
  assert.equal(taskOutcome({ state: null, next: "done", leases: [] }), "Done");
});

test("saved-screen actions identify the frame and expire with it", () => {
  const frame = { id: "booking-one-screen", expires: Date.now() + 60_000 };
  assert.match(
    savedScreenAction(frame, String, "See last screen"),
    /data-saved-screen="booking-one-screen"/,
  );
  assert.equal(
    savedScreenAction({ ...frame, expires: 0 }, String, "See last screen"),
    "",
  );
});

test("task views keep the exact saved screen after stop, excluding other bookings and legacy screens", async (t) => {
  const priorDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: new EventTarget(),
  });
  const task = "task-one";
  const lease = "lease-one";
  const saved = {
    id: "screen-one",
    task,
    lease,
    os: "android",
    expires: Date.now() + 60_000,
  };
  let released = false;
  t.mock.method(
    globalThis,
    "fetch",
    async (url: string, options: RequestInit) => {
      assert.equal(url, "/studio-api/live");
      if (options.method === "POST") {
        assert.deepEqual(JSON.parse(String(options.body)), {
          task,
          lease,
          op: "stop",
        });
        released = true;
        return Response.json({ state: "released" });
      }
      return Response.json({
        execute: true,
        tasks: [{ task, leases: [] }],
        clips: [],
        frames: [
          { ...saved, task: "task-two", lease: "lease-two", id: "screen-two" },
          { ...saved, task: null, lease: "lease-legacy", id: "screen-legacy" },
          ...(released ? [saved] : []),
        ],
      });
    },
  );
  const flow = deviceFlow({
    selectedTask: task,
    toast: () => {},
    onChange: () => {},
  });
  try {
    await flow.refresh();
    assert.deepEqual(flow.state.frames, []);
    assert.deepEqual(await flow.stop({ task, lease }), { state: "released" });
    assert.deepEqual(flow.state.frames, [{ ...saved, name: "Android phone" }]);
  } finally {
    flow.close();
    if (priorDocument)
      Object.defineProperty(globalThis, "document", priorDocument);
    else Reflect.deleteProperty(globalThis, "document");
  }
});
