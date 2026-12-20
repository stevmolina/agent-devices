import { readFileSync } from "node:fs";
import { join } from "node:path";
import { linuxReport } from "../src/qa/linux-report.js";
import { needsRetry } from "../src/qa/linux-first.js";
import { change, result } from "../src/qa/beta.js";
process.umask(0o077);
process.env.DEVICES_ZERO_COST = "1";
const input = change.parse(JSON.parse(readFileSync(0, "utf8")));
const { run, folder, plan } = await linuxReport(
  "/tmp/runs",
  { ...input, user: "fixture", dailyCents: 12 },
  () => [],
  AbortSignal.timeout(300000),
);
const read = (path: string) =>
  readFileSync(join(folder, path)).toString("base64");
const profiles = run.cells.map((cell) => {
  const a = cell.attempts[0];
  return {
    target: cell.target,
    engine: cell.environment?.engine ?? "unavailable",
    passed: !needsRetry(cell),
    checks: a?.checks.filter((c) => c.status === "matched").length ?? 0,
    video: a?.video ? read(a.video) : null,
    shots:
      a?.steps.flatMap((s) =>
        s.screenshot ? [{ step: s.id, data: read(s.screenshot) }] : [],
      ) ?? [],
  };
});
process.stdout.write(
  JSON.stringify(
    result.parse({
      revision: run.app.revision,
      status: plan.status,
      minutes: plan.minutes,
      cents: plan.cents,
      profiles,
    }),
  ),
);
