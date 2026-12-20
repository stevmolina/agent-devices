import { linuxReport } from "../src/qa/linux-report.js";
import { changedFiles } from "../src/qa/linux-first.js";
import { userInfo } from "node:os";

process.umask(0o077);
process.env.DEVICES_ZERO_COST = "1";
process.env.QA_STEP_PAUSE_MS ??= "950";
const stop = new AbortController();
for (const name of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.once(name, () => stop.abort());
const input = JSON.parse(process.argv[2] ?? "{}");
const result = await linuxReport(
  ".devices/linux",
  { user: userInfo().username, ...input },
  changedFiles,
  AbortSignal.any([stop.signal, AbortSignal.timeout(300000)]),
);
console.log(result.report.summary, result.plan, result.folder + "/index.html");
if (["stopped", "blocked"].includes(result.plan.status)) process.exitCode = 1;
