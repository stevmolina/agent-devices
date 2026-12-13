import type { Cell, Run, Scalar, TestCase, Verdict } from "./contract.js";

// Recorded video can show a result slightly after the check reads it.
const videoLagMs = 500;

// Converts saved runs to the import format of studio/preview/report.html.
const statuses: Record<Verdict, string> = {
  passed: "Passed",
  failed: "Failed",
  blocked: "Blocked",
  skipped: "Skipped",
};
const seconds = (ms: number) => `${Math.max(1, Math.round(ms / 1000))}s`;
const show = (v: Scalar | undefined) =>
  v === undefined ? "not observed" : v === null ? "nothing" : String(v) || '""';

export type Board = {
  demo: false;
  runs: {
    id: string;
    revision: string;
    finishedAt: string;
    duration: string;
    targets: {
      name: string;
      type: string;
      environment: string;
      duration: string;
      interventions: null;
      costUSD: null;
      release: string;
    }[];
    apps: {
      name: string;
      cases: {
        name: string;
        expected: string;
        steps: string[];
        results: ReturnType<typeof result>[];
      }[];
    }[];
  }[];
};

// The case keeps its placeholders, but the board shows the real values.
function expected(item: TestCase, value: Scalar): Scalar {
  if (typeof value !== "string") return value;
  const lone = /^\$\{data\.([^}]+)\}$/.exec(value);
  if (lone) return item.data[lone[1]!] ?? null;
  return value.replace(/\$\{data\.([^}]+)\}/g, (_, name: string) =>
    String(item.data[name]),
  );
}

// The board compares by video file name, so each name is unique across runs.
const videoName = (run: Run, cell: Cell, video: string) =>
  [run.id, cell.caseId, cell.target].join("_") +
  video.slice(video.lastIndexOf("."));

function result(
  run: Run,
  item: TestCase,
  cell: Cell | undefined,
  align?: string,
) {
  if (!cell) return null;
  const first = cell.attempts[0];
  const status =
    cell.status === "finished" && cell.verdict
      ? statuses[cell.verdict]!
      : "Not run";
  const seen = first?.checks.filter((c) => c.status !== "not-run") ?? [];
  const title = (id: string) =>
    item.checks.find((c) => c.id === id)?.title ?? id;
  const values = seen.map((c) => `${title(c.id)}: ${show(c.actual)}`);
  const reason = cell.reason ?? first?.reason;
  const incomplete = !["Passed", "Failed"].includes(status);
  const at =
    seen.find((c) => c.status === "mismatched")?.atMs ??
    seen.find((c) => c.id === align)?.atMs;
  const log = [
    cell.reproduction &&
      `${cell.reproduction}: ${cell.attempts.filter((a) => a.verdict === "failed").length} of ${cell.attempts.length} attempts failed`,
    reason,
  ].filter(Boolean);
  return {
    status,
    actual:
      (incomplete && reason) || values.join("\n") || reason || "No result",
    ...(log.length && { log: log.join("\n") }),
    ...(first?.video && { video: videoName(run, cell, first.video) }),
    ...(at !== undefined && { second: Math.max(0, at + videoLagMs) / 1000 }),
  };
}

// Pass the run to show first, then the one to compare it with.
export function buildBoard(runs: Run[]) {
  const videos: { runId: string; from: string; to: string }[] = [];
  const board: Board = { demo: false, runs: [] };
  for (const run of runs) {
    const ended = run.finishedAt ?? run.startedAt;
    for (const cell of run.cells) {
      const video = cell.attempts[0]?.video;
      if (video)
        videos.push({
          runId: run.id,
          from: video,
          to: videoName(run, cell, video),
        });
    }
    const repeated = (c: TestCase) =>
      run.cases.some((other) => other !== c && other.title === c.title);
    board.runs.push({
      id: run.id,
      revision: run.app.revision.slice(0, 12),
      finishedAt: ended,
      duration: seconds(Date.parse(ended) - Date.parse(run.startedAt)),
      targets: run.targets.map((target) => {
        const cells = run.cells.filter((c) => c.target === target);
        const env = cells.find((c) => c.environment)?.environment;
        const ms = cells
          .flatMap((c) => c.attempts)
          .map((a) => Math.max(0, ...a.steps.map((s) => s.endMs)))
          .reduce((sum, n) => sum + n, 0);
        return {
          name: target,
          type:
            target === "android-emulator"
              ? "emulator"
              : target === "ios-simulator"
                ? "simulator"
                : "browser profile",
          environment: env
            ? `${env.engine} · ${env.device} · ${env.os} · ${env.locale} · ${env.viewport.width}×${env.viewport.height}`
            : "Not opened",
          duration: seconds(ms),
          interventions: null,
          costUSD: null,
          release: "Local session",
        };
      }),
      apps: [
        {
          name: run.app.name,
          cases: run.cases.map((item) => ({
            name: repeated(item) ? `${item.title} (${item.id})` : item.title,
            expected: item.checks
              .map((c) => `${c.title}: ${show(expected(item, c.expected))}`)
              .join("\n"),
            steps: item.steps.map((s) => s.title),
            results: run.targets.map((target) =>
              result(
                run,
                item,
                run.cells.find(
                  (c) => c.caseId === item.id && c.target === target,
                ),
                runs
                  .find((other) => other !== run)
                  ?.cells.find(
                    (c) => c.caseId === item.id && c.target === target,
                  )
                  ?.attempts[0]?.checks.find((c) => c.status === "mismatched")
                  ?.id,
              ),
            ),
          })),
        },
      ],
    });
  }
  return { board, videos };
}
