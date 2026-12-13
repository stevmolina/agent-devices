import { studioFiles } from "./studio.js";
import { requireThat } from "./provider.js";
import type { Command } from "./schema.js";

// A command-line recipe, strictly a client of the same authenticated API.
// Retry with the same key. Never create a fresh reservation for an uncertain step.
export async function handoff(
  call: (name: Command, body: object) => Promise<Record<string, unknown>>,
  word: string,
  key: string,
  allowCharges: boolean,
  recipe: "marker" | "studio" = "marker",
  tryStudio?: (milliseconds: number) => Promise<void>,
) {
  requireThat(/^[A-Za-z]{1,24}$/.test(word), "INVALID_WORD");
  const targets = [
    { os: "linux", kind: "vm", capabilities: ["files"] },
    { os: "macos", kind: "sandbox", capabilities: ["build-ios"] },
    {
      os: "ios",
      kind: "simulator",
      capabilities: ["install", "inspect", "screen"],
    },
  ];
  const providers: string[] = [];
  for (const target of targets) {
    const { offers } = await call("device_plan", target);
    const selected =
      Array.isArray(offers) && offers.find((o) => o.reason === null);
    requireThat(selected, "UNSUPPORTED_TARGET");
    providers.push(selected.provider);
    requireThat(
      allowCharges || selected.provider === "fixture",
      "Live bookings require --allow-charges",
    );
  }
  const { task } = await call("task_create", {
    goal:
      (recipe === "studio" ? "Open Offset with " : "Show ") +
      word +
      " in the simulator",
    key,
  });
  requireThat(typeof task === "string", "NO_TASK");
  const status = () => call("task_status", { task });
  for (let i = 0; i < 3; i++) {
    // Replay just our own operation key after a disconnect, never release a different lease.
    const args = {
      task,
      key: "step-" + i,
      minutes: 5,
      expectedProvider: providers[i],
    };
    const booked =
      i === 0
        ? await call("device_acquire", { ...args, ...targets[0] })
        : await call("task_resume", { ...args, ifRevision: i });
    if (booked.state === "released" && Number((await status()).revision) > i)
      continue;
    requireThat(
      booked.state === "ready",
      "Previous booking unavailable. Inspect task_status.",
    );
    const lease = booked.lease;
    try {
      if (i === 0 && (await status()).revision === 0) {
        await call("device_act", {
          task,
          lease,
          action: { type: recipe, word },
        });
        await call("task_checkpoint", {
          task,
          lease,
          ifRevision: 0,
          include: recipe === "studio" ? studioFiles : ["main.swift"],
          next: "build-ios",
        });
      }
      if (
        i === 2 &&
        recipe === "studio" &&
        providers[i] === "limrun" &&
        tryStudio
      ) {
        // No new booking or extension. Leave time to request verified release.
        const ms = Math.min(
          120_000,
          Number(booked.until) - Date.now() - 15_000,
        );
        if (ms > 0) await tryStudio(ms);
      }
    } finally {
      const result = await call("device_release", { task, lease });
      requireThat(result.state === "released", "CLEANUP_PENDING");
    }
  }
  const result = await status();
  requireThat(
    result.observed === word && result.next === "done",
    "VERIFY_FAILED",
  );
  return result;
}
