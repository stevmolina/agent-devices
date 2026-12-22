import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { buildBoard } from "./board.js";
import type { Comparison, Report, Target } from "./contract.js";
import { Engine } from "./engine.js";
import { InputError, Store } from "./store.js";

// Shiply one-command local QA for UI PRs. Local only, no cloud targets.
// Defaults: desktop Chromium + emulated Pixel (web-pixel is browser-emulation).
export const defaultUiTargets: Target[] = ["web-chromium", "web-pixel"];
export const defaultTimeoutMs = 600_000;

export type UiExitCode = 0 | 1 | 2 | 3;
export type FirstMismatch = {
  caseId: string;
  target: Target;
  checkId: string;
  stepId: string;
  expected: unknown;
  actual: unknown;
  video?: string;
  atMs: number;
  text: string;
};
export type UiResult = {
  runId: string;
  beforeRunId?: string;
  status: string;
  timedOut: boolean;
  exitCode: UiExitCode;
  counts: Report["counts"];
  firstMismatch?: FirstMismatch;
  boardFolder: string;
  videosExported: number;
  runFolder: string;
  summary: string;
  comparison?: Comparison & { folder: string };
  text: string;
};

const clock = (ms: number) =>
  `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

export function exportBoardFolder(
  store: Store,
  runIds: string[],
  runs: Awaited<ReturnType<Store["run"]>>[],
) {
  const { board, videos } = buildBoard(runs);
  const folder = join(store.root, "board", runIds.join("_"));
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  for (const v of videos)
    copyFileSync(join(store.runFolder(v.runId), v.from), join(folder, v.to));
  writeFileSync(join(folder, "results.json"), JSON.stringify(board, null, 2), {
    mode: 0o600,
  });
  return { folder, videos: videos.length };
}

function firstMismatchOf(
  report: Report,
  runFolder: string,
): FirstMismatch | undefined {
  const f = report.failures[0];
  if (!f) return undefined;
  const video = f.video ? join(runFolder, f.video) : undefined;
  const text = `${f.caseId} on ${f.target}: check "${f.checkId}" after step "${f.stepId}" expected ${JSON.stringify(f.expected)}, got ${JSON.stringify(f.actual)} at ${clock(f.atMs)}${video ? ` in ${video}` : " (no video)"} [${f.reproduction}]`;
  return {
    caseId: f.caseId,
    target: f.target,
    checkId: f.checkId,
    stepId: f.stepId,
    expected: f.expected,
    actual: f.actual,
    ...(video && { video }),
    atMs: f.atMs,
    text,
  };
}

export async function runUiQa(opts: {
  appId?: string;
  revision?: string;
  caseIds?: string[];
  targets?: Target[];
  repeatOf?: string;
  timeoutMs?: number;
  pollMs?: number;
  engine?: Engine;
  store?: Store;
}): Promise<UiResult> {
  const store = opts.store ?? opts.engine?.store ?? new Store();
  const original = opts.repeatOf ? await store.run(opts.repeatOf) : undefined;
  const targets = opts.targets?.length
    ? [...new Set(opts.targets)]
    : (original?.targets ?? [...defaultUiTargets]);
  const bad = targets.filter((t) => !t.startsWith("web-"));
  if (bad.length)
    throw new InputError(
      `Only browser profiles are allowed in local UI QA: ${bad.join(", ")}. Use web-chromium/web-pixel.`,
    );
  if (
    !opts.repeatOf &&
    (!opts.appId || !opts.revision || !opts.caseIds?.length)
  )
    throw new InputError(
      "ui needs --app, --revision and --case, or --repeat-of with --revision",
    );
  const engine = opts.engine ?? new Engine(store);
  const timeoutMs = opts.timeoutMs ?? defaultTimeoutMs;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new InputError("timeoutMs must be positive");

  const started = (
    opts.repeatOf
      ? await engine.call("qa_run", {
          repeatOf: opts.repeatOf,
          ...(opts.revision ? { revision: opts.revision } : {}),
          ...(opts.caseIds?.length ? { caseIds: opts.caseIds } : {}),
          targets,
        })
      : await engine.call("qa_run", {
          appId: opts.appId,
          revision: opts.revision,
          caseIds: opts.caseIds,
          targets,
        })
  ) as { runId: string };

  const runId = started.runId;
  const deadline = Date.now() + timeoutMs;
  let timedOut = false;
  for (;;) {
    const run = await store.run(runId);
    if (run.status !== "running") break;
    if (Date.now() >= deadline) {
      timedOut = true;
      await engine.cancel(runId).catch(() => {});
      // Bounded extra wait for worker to record interruption.
      const grace = Date.now() + 5_000;
      while (Date.now() < grace) {
        if ((await store.run(runId)).status !== "running") break;
        await sleep(opts.pollMs ?? 250);
      }
      break;
    }
    await sleep(opts.pollMs ?? 250);
  }

  const run = await store.run(runId);
  const report = (await engine.call("qa_report", { runId })) as Report & {
    folder: string;
  };
  const runsForBoard = opts.repeatOf
    ? [await store.run(opts.repeatOf), run]
    : [run];
  const board = exportBoardFolder(
    store,
    opts.repeatOf ? [opts.repeatOf, runId] : [runId],
    runsForBoard,
  );
  const firstMismatch = firstMismatchOf(report, report.folder);

  let comparison: UiResult["comparison"];
  if (opts.repeatOf) {
    comparison = (await engine.call("qa_compare", {
      beforeRunId: opts.repeatOf,
      afterRunId: runId,
    })) as Comparison & { folder: string };
  }

  let exitCode: UiExitCode;
  if (timedOut || run.status !== "finished") exitCode = 2;
  else if (report.counts.failed > 0) exitCode = 1;
  else if (
    report.counts.skipped ||
    report.counts.blocked ||
    report.counts.incompleteEvidence ||
    report.counts.queued ||
    report.counts.running ||
    !report.counts.passed
  )
    exitCode = 2;
  else if (comparison) {
    const outcomes = comparison.cells.map((c) => c.outcome);
    exitCode = outcomes.some((o) => o === "still-failing" || o === "broken")
      ? 1
      : outcomes.some((o) => o === "inconclusive")
        ? 2
        : 0;
  } else exitCode = 0;

  const lines = [
    timedOut
      ? `Timed out after ${timeoutMs}ms waiting for run ${runId}.`
      : `Run ${runId}: ${run.status}.`,
    `Counts: passed=${report.counts.passed} failed=${report.counts.failed} blocked=${report.counts.blocked} skipped=${report.counts.skipped} incompleteEvidence=${report.counts.incompleteEvidence}`,
    firstMismatch
      ? `First mismatch: ${firstMismatch.text}`
      : "First mismatch: none.",
    `Board: ${board.folder} (${board.videos} video${board.videos === 1 ? "" : "s"})`,
    `Evidence: ${report.folder}`,
  ];
  if (comparison)
    lines.push(
      `Comparison: ${comparison.cells.map((c) => c.outcome).join(", ")}`,
    );
  lines.push(`Exit: ${exitCode}`);
  return {
    runId,
    ...(opts.repeatOf && { beforeRunId: opts.repeatOf }),
    status: run.status,
    timedOut,
    exitCode,
    counts: report.counts,
    ...(firstMismatch && { firstMismatch }),
    boardFolder: board.folder,
    videosExported: board.videos,
    runFolder: report.folder,
    summary: report.summary,
    ...(comparison && { comparison }),
    text: lines.join("\n"),
  };
}

export function parseUiArgs(argv: string[]) {
  const out: {
    appId?: string;
    revision?: string;
    caseIds: string[];
    targets?: Target[];
    repeatOf?: string;
    timeoutMs?: number;
    json?: boolean;
  } = { caseIds: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const next = () => {
      const v = argv[++i];
      if (!v) throw new InputError(`Missing value for ${a}`);
      return v;
    };
    if (a === "--app") out.appId = next();
    else if (a === "--revision") out.revision = next();
    else if (a === "--case") out.caseIds.push(next());
    else if (a === "--targets")
      out.targets = next()
        .split(",")
        .map((s) => s.trim()) as Target[];
    else if (a === "--repeat-of") out.repeatOf = next();
    else if (a === "--timeout-ms") out.timeoutMs = Number(next());
    else if (a === "--json") out.json = true;
    else throw new InputError(`Unknown ui option ${a}`);
  }
  return out;
}

export const uiUsage = `Usage: pnpm qa ui --app <id> --revision <40hex> --case <caseId> [--case <id>] [--targets web-chromium,web-pixel] [--timeout-ms 600000] [--json]
Repeat after fix: pnpm qa ui --repeat-of <runId> --revision <fixed-40hex> [--timeout-ms 600000] [--json]
Exit: 0 passed/fixed, 1 first mismatch (app failure), 2 blocked/incomplete/timed-out/inconclusive, 3 bad input`;
