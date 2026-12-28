import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { z } from "zod";
import { Budget } from "../budget.js";
import {
  Registry,
  requireThat,
  type Action,
  type Target,
} from "../provider.js";
import type { Run, Cell } from "./contract.js";
import { simulate, simulationConfig } from "./simulated.js";

export function changedFiles() {
  const files = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8" }).split("\0").filter(Boolean);
  return [
    ...new Set([
      ...files("diff", "--no-renames", "--name-only", "-z", "HEAD", "--"),
      ...files("ls-files", "--others", "--exclude-standard", "-z"),
    ]),
  ];
}

export const settings = z.strictObject({
  user: z.string().trim().min(1).max(128),
  dailyCents: z.int().min(0).max(1000).default(0),
  minutes: z.int().min(1).max(15).default(2),
  iosBuildReady: z.boolean().default(false),
  rates: simulationConfig.prefault({}),
});
type Settings = z.input<typeof settings>;
export function userFolder(root: string, user: string) {
  return join(root, createHash("sha256").update(user.trim()).digest("hex"));
}

export function destinations(files: string[], iosBuildReady = false) {
  const paths = files
    .filter((f) => !f.match(/\.(md|txt)$/i))
    .map((f) => f.replaceAll("\\", "/").toLowerCase());
  const touched = (pattern: RegExp) => paths.some((p) => pattern.test(p));
  const shared = touched(/(^|\/)shared\/native\/|\.native\.[jt]sx?$/);
  const mac = touched(/(^|\/)macos\/|\.macos\.[jt]sx?$/);
  const ios =
    shared ||
    touched(
      /(^|\/)ios\/|\.ios\.[jt]sx?$|\.xcodeproj\/|(^|\/)podfile(\.lock)?$/,
    ) ||
    paths.some((p) => /\.swift$/.test(p) && !/(^|\/)macos\//.test(p));
  const android =
    shared ||
    touched(
      /(^|\/)android\/|\.android\.[jt]sx?$|\.(kt|gradle|kts)$|androidmanifest\.xml$/,
    );
  const jobs: { target: Target; why: string; action: Action }[] = [];
  const build = ios && !iosBuildReady;
  if (mac || build)
    jobs.push({
      target: {
        os: "macos",
        kind: "sandbox",
        capabilities: [build ? "build-ios" : "inspect"],
      },
      why: build ? "Falta compilar para iOS" : "Cambió código de Mac",
      action: build
        ? { type: "build-ios", source: Buffer.alloc(0) }
        : { type: "inspect" },
    });
  if (ios)
    jobs.push({
      target: { os: "ios", kind: "simulator", capabilities: ["inspect"] },
      why: "Cambió código nativo de iOS",
      action: { type: "inspect" },
    });
  if (android)
    jobs.push({
      target: { os: "android", kind: "emulator", capabilities: ["inspect"] },
      why: "Cambió código nativo de Android",
      action: { type: "inspect" },
    });
  return jobs;
}

export function needsRetry(cell: Cell) {
  return (
    cell.status !== "finished" ||
    cell.verdict !== "passed" ||
    !cell.evidenceComplete ||
    !cell.attempts.length ||
    cell.attempts.some(
      (a) =>
        a.verdict !== "passed" ||
        !a.video ||
        !a.steps.length ||
        a.steps.some((s) => s.status !== "done" || !s.screenshot),
    )
  );
}

// Only the in-memory instances created here can be selected. No live catalog input.
export async function coordinate(
  root: string,
  options: Settings,
  files: string[],
  linux: () => Promise<Run>,
) {
  const config = settings.parse(options);
  const run = await linux();
  if (
    run.status !== "finished" ||
    !run.cells.length ||
    run.cells.some(needsRetry)
  )
    return {
      status: "stopped",
      why: "Linux falló o falta evidencia",
      jobs: [],
      minutes: 0,
      cents: 0,
    };
  const work = destinations(files, config.iosBuildReady);
  if (!work.length)
    return {
      status: "linux-only",
      why: "Sin cambios nativos detectados",
      jobs: [],
      minutes: 0,
      cents: 0,
    };
  const sims = [
    simulate("nomac", config.rates),
    simulate("runCloud", config.rates),
  ];
  const registry = new Registry(sims.map((s) => s.provider));
  const jobs = work.map(({ target, why }) => {
    const offer = registry.select(target, { minutes: config.minutes });
    requireThat(offer.reservationCents !== null, "UNKNOWN_PRICE");
    return {
      os: target.os,
      kind: target.kind,
      why,
      provider: offer.provider,
      minutes: config.minutes,
      cents: offer.reservationCents,
      explanation: offer.explanation,
    };
  });
  const cents = jobs.reduce((sum, j) => sum + j.cents, 0);
  const budget = new Budget(
    join(userFolder(root, config.user), "simulation.sqlite"),
    Date.now,
    config.dailyCents,
  );
  try {
    const { daily, monthly } = budget.status();
    const plan = {
      jobs,
      minutes: jobs.length * config.minutes,
      cents,
      remainingBefore: Math.min(
        daily.remainingCents ?? Infinity,
        monthly.remainingCents ?? Infinity,
      ),
      native: "pending",
    };
    if (
      config.minutes > config.rates.maxMinutes ||
      cents > plan.remainingBefore
    )
      return {
        ...plan,
        status: "blocked",
        why:
          config.minutes > config.rates.maxMinutes
            ? "Duración excesiva"
            : "Presupuesto simulado insuficiente",
      };
    // One atomic hold per user for the entire plan, including concurrent runs.
    if (cents) budget.reserve(randomUUID(), cents);
    for (const [i, { target, action }] of work.entries()) {
      const provider = registry.get(jobs[i].provider);
      const remote = await provider.acquire({
        target,
        key: randomUUID(),
        minutes: config.minutes,
      });
      try {
        await provider.act(remote, action);
      } finally {
        requireThat(await provider.release(remote), "RELEASE_UNCONFIRMED");
      }
    }
    return {
      ...plan,
      status: "simulated",
      remainingAfter: plan.remainingBefore - cents,
      sessions: sims.map((s) => ({
        provider: s.provider.id,
        events: s.events,
        active: s.active(),
      })),
    };
  } finally {
    budget.close();
  }
}
