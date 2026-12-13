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
  const choices: ({ provider: string; quoteId?: string } | null)[] = [];
  for (const target of targets) {
    const plan = await call("device_plan", target);
    const { offers } = plan;
    const selected =
      "selected" in plan
        ? plan.selected
        : Array.isArray(offers) && offers.find((o) => o.reason === null);
    choices.push(selected || null);
    requireThat(
      allowCharges || !selected || selected.provider === "fixture",
      "Live bookings require --allow-charges",
    );
  }
  const { task, leases } = await call("task_create", {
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
    const step = "step-" + i;
    const saved = Array.isArray(leases)
      ? leases.find((l) => l.key === step)
      : undefined;
    // A prior reservation may have consumed the remaining budget.
    // Always permit recovery of that step before checking new bookings.
    if (!saved)
      requireThat(choices.slice(i).every(Boolean), "UNSUPPORTED_TARGET");
    const expectedProvider = saved?.provider ?? choices[i]!.provider;
    requireThat(
      allowCharges || expectedProvider === "fixture",
      "Live bookings require --allow-charges",
    );
    const args = {
      task,
      key: step,
      minutes: 5,
      expectedProvider,
      quoteId: saved ? saved.requestedQuoteId : choices[i]!.quoteId,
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
        expectedProvider === "limrun" &&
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
