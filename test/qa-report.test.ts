import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  testCase,
  type Cell,
  type Run,
  type Scalar,
  type Target,
  type Verdict,
} from "../src/qa/contract.js";
import { buildReport, compareRuns } from "../src/qa/report.js";
import * as sample from "../examples/qa/sample/generate.js";

const recipe = {
  steps: {
    open: [{ type: "goto", path: "/" }],
    back: [{ type: "back" }],
  },
  checks: {
    // The case lists the later check first, to prove step order wins.
    position: { type: "firstInView", on: { by: "testId", value: "row" } },
    opened: { type: "text", on: { by: "testId", value: "title" } },
  },
};
const demo = testCase.parse({
  id: "scroll",
  appId: "chat",
  title: "Conservar la posición",
  goal: "Volver al mismo chat",
  steps: [
    { id: "open", title: "Abrir el chat" },
    { id: "back", title: "Volver a la lista" },
  ],
  checks: [
    {
      id: "position",
      title: "Primer chat visible",
      afterStep: "back",
      expected: "Chat 20",
    },
    {
      id: "opened",
      title: "Chat abierto",
      afterStep: "open",
      expected: "Chat 20",
    },
  ],
  recipes: { web: recipe, android: recipe },
});

function cell(
  target: Target,
  verdicts: Verdict[],
  extra: Partial<Cell> = {},
  actual: Scalar = "Chat 00",
): Cell {
  const ran = verdicts[0] !== "skipped";
  const failed = verdicts.filter((v) => v === "failed").length;
  return {
    caseId: "scroll",
    target,
    status: "finished",
    verdict: verdicts[0],
    ...(verdicts[0] === "failed" &&
      verdicts.length > 1 && {
        reproduction:
          failed === verdicts.length ? "reproducible" : "intermittent",
      }),
    evidenceComplete: ran,
    environment: {
      platform: target === "android-emulator" ? "android" : "web",
      os: "test",
      engine: "1",
      device: "test",
      kind: "browser",
      viewport: { width: 1, height: 1 },
      locale: "es-AR",
    },
    attempts: ran
      ? verdicts.map((verdict, i) => ({
          number: i + 1,
          verdict,
          startedAt: "2026-12-13T15:00:00Z",
          steps: [
            { id: "open", startMs: 500, endMs: 1000, status: "done" },
            verdict === "blocked"
              ? { id: "back", startMs: 0, endMs: 0, status: "not-run" }
              : {
                  id: "back",
                  startMs: 61_000 + i,
                  endMs: 62_000,
                  status: "done",
                },
          ],
          checks:
            verdict === "blocked"
              ? []
              : [
                  {
                    id: "position",
                    expected: "Chat 20",
                    actual: verdict === "failed" ? actual : "Chat 20",
                    status: verdict === "failed" ? "mismatched" : "matched",
                    atMs: 62_000,
                  },
                  {
                    id: "opened",
                    expected: "Chat 20",
                    actual: "Chat 20",
                    status: "matched",
                    atMs: 1000,
                  },
                ],
          video: `${target}-${i + 1}.webm`,
        }))
      : [],
    ...extra,
  };
}
const run = (id: string, cells: Cell[], extra: Partial<Run> = {}): Run => ({
  id,
  status: "finished",
  startedAt: "2026-12-13T15:00:00Z",
  app: {
    id: "chat",
    name: "Chat",
    revision: (id === "after" ? "b" : "a").repeat(40),
    launch: { web: { reset: [], url: "http://localhost" } },
  },
  cases: [demo],
  targets: cells.map((c) => c.target),
  cells,
  ...extra,
});
const fail3: Verdict[] = ["failed", "failed", "failed"];
const noVideo = (c: Cell): Cell => ({
  ...c,
  evidenceComplete: false,
  attempts: c.attempts.map(({ video: _, ...a }) => a),
});
const chromium = (
  verdicts: Verdict[],
  extra: Partial<Cell> = {},
  actual?: Scalar,
) => cell("web-chromium", verdicts, extra, actual);

test("counts each verdict and keeps missing, queued and running cells", () => {
  const targets: Target[] = [
    "web-webkit",
    "web-chromium",
    "web-firefox",
    "web-pixel",
    "web-iphone",
    "android-emulator",
  ];
  const cells = [
    cell("android-emulator", ["blocked"], { reason: "No arrancó." }),
    cell("web-chromium", fail3),
    cell("web-webkit", ["passed"]),
    cell("web-firefox", ["skipped"], { reason: "Excluido" }),
    cell("web-pixel", [], { status: "running", verdict: undefined }),
  ];
  const r = buildReport(run("before", cells, { targets, status: "running" }));
  assert.deepEqual(
    r.rows[0].cells.map((c) => c.target),
    targets,
  );
  assert.equal(r.rows[0].cells[4].status, "queued");
  assert.deepEqual(r.counts, {
    passed: 1,
    failed: 1,
    blocked: 1,
    skipped: 1,
    queued: 1,
    running: 1,
    incompleteEvidence: 0,
  });
  assert.deepEqual(r.differences, [
    { caseId: "scroll", passed: ["web-webkit"], failed: ["web-chromium"] },
  ]);
  assert.ok(!("cells" in r.run) && !("cases" in r.run));
  assert.match(r.summary, /sigue en curso/);
  assert.match(r.summary, /Motivo: No arrancó\.\n/);
});

test("a failure names the first mismatch by step, its values and its video", () => {
  const failing = chromium(fail3);
  assert.deepEqual(buildReport(run("before", [failing])).failures, [
    {
      caseId: "scroll",
      target: "web-chromium",
      reproduction: "reproducible",
      attempt: 1,
      stepId: "back",
      checkId: "position",
      expected: "Chat 20",
      actual: "Chat 00",
      video: "web-chromium-1.webm",
      atMs: 62_000,
    },
  ]);
  const both = structuredClone(failing);
  Object.assign(both.attempts[0].checks[1], {
    status: "mismatched",
    actual: null,
  });
  const r = buildReport(run("before", [both]));
  assert.equal(r.failures[0].checkId, "opened");
  assert.match(r.summary, /esperaba «Chat 20», no apareció nada/);
});

test("the summary separates a general bug from a platform difference", () => {
  const summary = (...cells: Cell[]) =>
    buildReport(run("before", cells)).summary;
  const android = (v: Verdict[]) => cell("android-emulator", v);
  assert.match(summary(chromium(fail3), android(fail3)), /error general/);
  assert.match(
    summary(chromium(["passed"]), android(fail3)),
    /Puede ser una diferencia/,
  );
  for (const text of [
    summary(chromium(fail3)),
    summary(chromium(fail3), android(["blocked"])),
  ])
    assert.doesNotMatch(text, /error general|diferencia|Pista/);
  const flaky = summary(
    chromium(["passed"]),
    android(["failed", "passed", "passed"]),
  );
  assert.match(flaky, /intermitente: falló en 1 de 3/);
  assert.match(flaky, /puede no depender del destino/);
});

test("phone profiles are never called Android or iOS", () => {
  const r = buildReport(
    run("before", [cell("web-pixel", fail3), cell("web-iphone", fail3)]),
  );
  assert.match(r.summary, /perfil Pixel \(navegador\)/);
  assert.doesNotMatch(r.summary, /android|ios\b/i);
});

test("an interrupted run and missing videos are stated", () => {
  const r = buildReport(
    run("before", [noVideo(chromium(["passed"]))], {
      status: "interrupted",
      targets: ["web-chromium", "web-firefox"],
    }),
  );
  assert.equal(r.counts.incompleteEvidence, 1);
  assert.equal(r.counts.queued, 1);
  assert.match(r.summary, /1 sin ejecutar/);
  assert.match(r.summary, /se interrumpió/);
  assert.match(r.summary, /Evidencia incompleta/);
});

test("a verdict without its checks is not a pass or a failure", () => {
  for (const verdict of ["passed", "failed"] as const) {
    const bad = chromium([verdict]);
    bad.attempts[0].checks = [];
    const r = buildReport(run("before", [bad]));
    assert.equal(r.counts.blocked, 1);
    assert.deepEqual(r.failures, []);
  }
});

const compare = (b: Cell, a: Cell, after: Partial<Run> = {}) =>
  compareRuns(run("before", [b]), run("after", [a], after));

test("each comparison outcome", () => {
  for (const [b, a, expected] of [
    [fail3, ["passed"], "fixed"],
    [fail3, fail3, "still-failing"],
    [["passed"], fail3, "broken"],
    [["passed"], ["passed"], "passing"],
    [["failed", "passed", "passed"], ["passed"], "inconclusive"],
    [["failed"], ["passed"], "inconclusive"],
    [["blocked"], ["passed"], "inconclusive"],
    [["passed"], ["blocked"], "inconclusive"],
    [["skipped"], fail3, "inconclusive"],
    [fail3, ["skipped"], "inconclusive"],
  ] as [Verdict[], Verdict[], string][]) {
    const r = compare(chromium(b), chromium(a));
    assert.equal(r.cells[0].outcome, expected, `${b} then ${a}`);
    assert.equal(r.comparable, true);
    assert.match(r.summary, /1 prueba:/);
  }
});

test("fixed needs a playable video on both sides", () => {
  const unplayable = { evidenceComplete: false };
  for (const [b, a, reason] of [
    [noVideo(chromium(fail3)), chromium(["passed"]), /video válido de antes/],
    [chromium(fail3), noVideo(chromium(["passed"])), /video válido de después/],
    [chromium(fail3), chromium(["passed"], unplayable), /válido de después/],
  ] as const) {
    const r = compare(b, a);
    assert.equal(r.cells[0].outcome, "inconclusive");
    assert.match(r.summary, reason);
  }
});

test("the comparison uses the failing attempt with video and aligns steps", () => {
  const b = chromium(fail3, { evidenceComplete: false });
  delete b.attempts[0].video;
  const a = chromium(["passed"]);
  a.attempts[0].steps = a.attempts[0].steps.filter((s) => s.id !== "open");
  const [c] = compare(b, a).cells;
  assert.equal(c.outcome, "fixed");
  assert.equal(c.beforeVideo, "runs/before/web-chromium-2.webm");
  assert.equal(c.afterVideo, "runs/after/web-chromium-1.webm");
  assert.deepEqual(c.steps, [
    { id: "open", beforeMs: 500 },
    { id: "back", beforeMs: 61_001, afterMs: 61_000 },
  ]);
  assert.deepEqual(c.checks[0], {
    id: "position",
    expected: "Chat 20",
    before: "Chat 00",
    after: "Chat 20",
  });
});

test("any change in the setup is explained and prevents fixed", () => {
  const pass = chromium(["passed"]);
  const app = run("after", []).app;
  const other = { ...demo, id: "other", title: "Otro caso" };
  const env = { ...pass.environment!, locale: "en-US" };
  for (const [a, extra, reason] of [
    [pass, { cases: [{ ...demo, data: { n: 1 } }] }, /cambió: los datos/],
    [
      pass,
      { cases: [{ ...demo, recipes: { web: demo.recipes.web } }] },
      /forma de ejecutar/,
    ],
    [pass, { cases: [demo, other] }, /Otro caso» solo está en .*después/],
    [
      pass,
      { targets: ["web-chromium", "web-firefox"] },
      /Firefox solo está en .*después/,
    ],
    [{ ...pass, environment: env }, {}, /cambió el entorno: el idioma/],
    [{ ...pass, environment: undefined }, {}, /No se registró el entorno/],
    [pass, { app: { ...app, id: "mail", name: "Mail" } }, /apps distintas/],
  ] as [Cell, Partial<Run>, RegExp][]) {
    const r = compare(chromium(fail3), a, extra);
    assert.equal(r.comparable, false);
    assert.match(r.differencesInSetup.join("\n"), reason);
    assert.equal(r.cells[0].outcome, "inconclusive");
  }
});

test("the same revision is comparable but cannot be fixed", () => {
  const b = run("before", [chromium(fail3)]);
  const r = compareRuns(b, {
    ...run("after", [chromium(["passed"])]),
    app: b.app,
  });
  assert.equal(r.comparable, true);
  assert.equal(r.cells[0].outcome, "inconclusive");
  assert.match(r.summary, /la app no cambió/);
});

test("an unfinished cell stays in the comparison as inconclusive", () => {
  const r = compare(chromium(fail3), chromium(["passed"]), {
    cells: [],
    status: "interrupted",
  });
  assert.equal(r.cells[0].outcome, "inconclusive");
  assert.equal(r.cells[0].steps[0].beforeMs, 500);
  assert.match(r.summary, /no terminó en la corrida de después/);
});

test("the sample files match the generator and cover every result", () => {
  for (const name of ["report", "comparison"] as const)
    assert.deepEqual(
      JSON.parse(readFileSync(`examples/qa/sample/${name}.json`, "utf8")),
      JSON.parse(JSON.stringify(sample[name])),
    );
  const { counts } = sample.report;
  assert.ok(counts.passed && counts.failed && counts.blocked && counts.skipped);
  assert.equal(new Set(sample.comparison.cells.map((c) => c.outcome)).size, 5);
});

test("a partial repeat of the original run can be fixed", () => {
  const failed = cell("android-emulator", ["failed", "failed", "failed"]);
  const before = run("before", [cell("web-chromium", ["passed"]), failed]);
  const after = run("after", [cell("android-emulator", ["passed"])]);
  const repeat = compareRuns(before, { ...after, repeatOf: before.id });
  assert.equal(repeat.comparable, true);
  assert.deepEqual(
    repeat.cells.map((c) => [c.target, c.outcome]),
    [["android-emulator", "fixed"]],
  );
  assert.match(repeat.summary, /compara 1 de las 2 pruebas/);
  assert.equal(compareRuns(before, after).comparable, false);
});
