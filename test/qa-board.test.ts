import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildBoard } from "../src/qa/board.js";
import * as sample from "../examples/qa/sample/generate.js";

// Uses the board's own validator, so a format change on either side fails here.
const source = readFileSync("studio/preview/report.js", "utf8");
const body = /function valid\(d\) \{[\s\S]*?\n\}/.exec(source)![0];
const valid = new Function(
  `const statuses = ["Passed","Failed","Blocked","Skipped","Not run"]; ${body}; return valid;`,
)() as (value: unknown) => boolean;

const runs = [sample.before, sample.after];

test("saved runs load in the QA board with unique local videos", () => {
  const { board, videos } = buildBoard(runs);
  assert.equal(valid(JSON.parse(JSON.stringify(board))), true);
  assert.equal(new Set(videos.map((v) => v.to)).size, videos.length);
  assert.ok(videos.every((v) => !v.to.includes("/")));
});

test("cells that never ran stay incomplete", () => {
  const run = structuredClone(runs[0]!);
  run.cells[0] = {
    caseId: run.cells[0]!.caseId,
    target: run.cells[0]!.target,
    status: "queued",
    evidenceComplete: false,
    attempts: [],
  };
  const results = buildBoard([run]).board.runs[0]!.apps[0]!.cases.flatMap(
    (c) => c.results,
  );
  assert.ok(results.some((r) => r?.status === "Not run"));
});
