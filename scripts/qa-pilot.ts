// Exercise Studio's own sample shop without an account or a device booking.
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync } from "node:fs";
import { createStudio } from "../src/studio-web.js";
import { runUiQa } from "../src/qa/ui.js";
import { Engine } from "../src/qa/engine.js";

const revision = execFileSync("git", ["rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();
const css = (value: string) => ({ by: "css", value });
const tap = (selector: string) => ({ type: "tap", on: css(selector) });
const total = { type: "text", on: css(".cart strong") };
process.env.QA_DATA = ".devices/vista-pilot";
// Keep each verified price legible in the replay, even on fast runners.
process.env.QA_STEP_PAUSE_MS = "1000";
delete process.env.QA_DRIVERS;
const engine = new Engine();
const server = createStudio().listen(0, "127.0.0.1");
try {
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing Studio port");
  const appId = "shiply-vista";
  await engine.call("qa_app_add", {
    id: appId,
    name: "Vista",
    revision,
    launch: {
      web: { url: `http://127.0.0.1:${address.port}/sample-app.html` },
    },
  });
  await engine.call("qa_case_save", {
    id: "prints",
    appId,
    title: "Change print quantity",
    goal: "The bag total follows the number of prints",
    steps: [
      { id: "buy", title: "Add one print" },
      { id: "double", title: "Add a second copy" },
      { id: "remove", title: "Remove one copy" },
    ],
    checks: [
      { id: "one", title: "One print", afterStep: "buy", expected: "$12.50" },
      {
        id: "two",
        title: "Two prints",
        afterStep: "double",
        expected: "$25.00",
      },
      {
        id: "remaining",
        title: "One left",
        afterStep: "remove",
        expected: "$12.50",
      },
    ],
    recipes: {
      web: {
        steps: {
          buy: [tap(".buy")],
          double: [tap("[data-add]")],
          remove: [tap("[data-remove]")],
        },
        checks: { one: total, two: total, remaining: total },
      },
    },
  });
  const start = Date.now();
  const result = await runUiQa({
    engine,
    appId,
    revision,
    caseIds: ["prints"],
    timeoutMs: 90000,
  });
  console.log(result.text);
  process.exitCode = result.exitCode;
  const seconds = ((Date.now() - start) / 1000).toFixed(1);
  const run = await engine.store.run(result.runId);
  const summary = [
    "### Vista cart on desktop and emulated Pixel",
    `Finished in ${seconds}s with ${result.videosExported} replays. Blocked checks: ${result.counts.blocked}. Missing evidence: ${result.counts.incompleteEvidence}.`,
    ...run.cells.map(
      (cell) => `- ${cell.target} · ${cell.verdict ?? cell.status}`,
    ),
    "",
  ].join("\n");
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
} finally {
  server.close();
}
