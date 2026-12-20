import { setTimeout as sleep } from "node:timers/promises";
import type { Live, Send } from "./watch.js";
import { maxFrameBytes } from "./watch.js";

export function watchPage(
  target: string,
  live: Live,
  page: {
    capture(): Promise<Buffer>;
    tap(x: number, y: number): Promise<void>;
  },
  signal: AbortSignal,
  idleMs = 30_000,
) {
  signal.throwIfAborted();
  let closed = false;
  let safe = false;
  let pending: ReturnType<typeof Promise.withResolvers<void>> | undefined;
  let pausedUntil = 0;
  let expiry: NodeJS.Timeout | undefined;
  let nextFrame: NodeJS.Timeout | undefined;
  let tapping: Promise<void> | undefined;
  let unblock: (() => void) | undefined;

  function releaseStep() {
    if (!closed && (pausedUntil || tapping)) return;
    unblock?.();
    unblock = undefined;
  }
  function releasePause() {
    clearTimeout(expiry);
    pausedUntil = 0;
    releaseStep();
  }
  function renewPause() {
    clearTimeout(expiry);
    pausedUntil = performance.now() + idleMs;
    expiry = setTimeout(releasePause, idleMs);
  }
  function grantPause() {
    if (!safe || !pending) return;
    renewPause();
    pending.resolve();
    pending = undefined;
  }
  const send: Send = async (action, x, y) => {
    if (closed) throw Error("Profile is closed");
    if (pausedUntil && performance.now() >= pausedUntil) releasePause();
    if (action === "pause") {
      if (pending || pausedUntil || tapping)
        throw Error("Pause is already in use");
      const request = Promise.withResolvers<void>();
      pending = request;
      grantPause();
      return request.promise;
    }
    if (!pausedUntil) throw Error("Profile is not paused");
    if (action === "heartbeat") {
      renewPause();
      return;
    }
    if (action === "resume") {
      releasePause();
      // Do not advance to the next agent step while a submitted click is in flight.
      await tapping?.catch(() => {});
      return;
    }
    if (
      action !== "tap" ||
      x === undefined ||
      y === undefined ||
      !(x >= 0 && x <= 1 && y >= 0 && y <= 1)
    )
      throw Error("Invalid tap coordinates");
    if (tapping) throw Error("Another tap is in progress");
    tapping = page.tap(x, y).finally(() => {
      tapping = undefined;
      releaseStep();
    });
    await tapping;
  };
  async function capture() {
    try {
      const jpeg = await page.capture();
      if (!closed && jpeg.length <= maxFrameBytes)
        live.frame(target, jpeg.toString("base64"));
    } catch {
      // A slow frame must not change the evidence or verdict.
    } finally {
      if (!closed) nextFrame = setTimeout(() => void capture(), 500);
    }
  }
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(nextFrame);
    releasePause();
    pending?.reject(Error("Profile is closed"));
    pending = undefined;
    signal.removeEventListener("abort", close);
    live.active(target, null);
  }
  signal.addEventListener("abort", close, { once: true });
  live.active(target, send);
  void capture();
  return {
    async betweenSteps(holdMs: number) {
      safe = true;
      try {
        grantPause();
        if (holdMs > 0) await sleep(holdMs, undefined, { signal });
        if (!closed && (pausedUntil || tapping))
          await new Promise<void>((done) => {
            unblock = done;
          });
        signal.throwIfAborted();
      } finally {
        safe = false;
      }
    },
    close,
  };
}
