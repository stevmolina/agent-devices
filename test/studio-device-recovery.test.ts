import assert from "node:assert/strict";
import test from "node:test";
import {
  bookingStatus,
  controlRecovery,
} from "../studio/preview/devices.js";

test("the booking timer keeps ticking from the last known expiry while offline", () => {
  const device = { state: "ready", until: 5_000 };
  assert.deepEqual(bookingStatus(device, true, 1_000), {
    timer: "0:04 left",
    message: "Reconnecting. Last known time left.",
    stopping: false,
  });
  assert.equal(bookingStatus(device, true, 6_000).timer, "0:00 left");
  assert.equal(bookingStatus(device, false, 1_000).message, "");
});

test("automatic release remains pending even after the timer runs out", () => {
  const device = { state: "cleanup", until: 5_000 };
  assert.deepEqual(bookingStatus(device, false, 6_000), {
    timer: "0:00 left",
    message: "Still stopping. Shiply retries automatically.",
    stopping: true,
  });
});

test("paused control guidance covers both steps and clears after resume", () => {
  const watching = { controllable: true, mine: false };
  assert.equal(
    controlRecovery({ paused: true }, watching),
    "To resume your agent, choose Take control, then Give back control.",
  );
  assert.equal(
    controlRecovery({ paused: true }, { ...watching, mine: true }),
    "Choose Give back control to resume your agent.",
  );
  assert.equal(controlRecovery({ paused: false }, watching), "");
  assert.equal(controlRecovery({ paused: true }, undefined), "");
});
