// Invented sample data for building the interface. No app was tested.
// Run `pnpm exec tsx examples/qa/sample/generate.ts` to rewrite the JSON files.
import { writeFileSync } from "node:fs";
import {
  platformOf,
  testCase,
  type Attempt,
  type Cell,
  type Environment,
  type Run,
  type Scalar,
  type Target,
  type TestCase,
} from "../../../src/qa/contract.js";
import { buildReport, compareRuns } from "../../../src/qa/report.js";

const targets: Target[] = [
  "web-chromium",
  "web-webkit",
  "web-pixel",
  "android-emulator",
];
const desktop = { width: 1280, height: 720 };
const web = { platform: "web", os: "macOS 26", locale: "es-AR" } as const;
const environments: Partial<Record<Target, Environment>> = {
  "web-chromium": {
    ...web,
    engine: "Chromium 143",
    device: "Desktop browser",
    kind: "browser",
    viewport: desktop,
  },
  "web-webkit": {
    ...web,
    engine: "WebKit 26",
    device: "Desktop browser",
    kind: "browser",
    viewport: desktop,
  },
  "web-pixel": {
    ...web,
    engine: "Chromium 143",
    device: "Pixel profile in a desktop browser",
    kind: "browser-emulation",
    viewport: { width: 412, height: 839 },
  },
  "android-emulator": {
    platform: "android",
    os: "Android 16",
    engine: "Android 16",
    device: "Pixel emulator",
    kind: "emulator",
    viewport: { width: 412, height: 915 },
    locale: "es-AR",
  },
};

function makeCase(
  id: string,
  title: string,
  steps: [string, string][],
  checks: [string, string, string, Scalar][],
  platforms: ("web" | "android")[] = ["web", "android"],
): TestCase {
  const recipe = {
    steps: Object.fromEntries(
      steps.map(([step]) => [
        step,
        [{ type: "tap", on: { by: "testId", value: step } }],
      ]),
    ),
    checks: Object.fromEntries(
      checks.map(([check]) => [
        check,
        { type: "text", on: { by: "testId", value: check } },
      ]),
    ),
  };
  return testCase.parse({
    id,
    appId: "sample-chat",
    title,
    goal: title,
    data: { account: "sample-user" },
    steps: steps.map(([step, name]) => ({ id: step, title: name })),
    checks: checks.map(([check, name, afterStep, expected]) => ({
      id: check,
      title: name,
      afterStep,
      expected,
    })),
    recipes: Object.fromEntries(platforms.map((p) => [p, recipe])),
  });
}
const cases = [
  makeCase(
    "keep-scroll",
    "Volver a la lista conserva la posición",
    [
      ["open-list", "Abrir la lista de chats"],
      ["scroll-list", "Bajar hasta el chat 20"],
      ["open-chat", "Abrir el chat 20"],
      ["go-back", "Volver a la lista"],
    ],
    [
      ["chat-opened", "Chat abierto", "open-chat", "Chat 20"],
      ["first-visible", "Primer chat visible", "go-back", "Chat 20"],
    ],
  ),
  makeCase(
    "unread-total",
    "El contador baja al leer un mensaje",
    [
      ["open-list", "Abrir la lista de chats"],
      ["read-chat", "Leer un chat sin leer"],
    ],
    [["unread", "Mensajes sin leer", "read-chat", 2]],
  ),
  makeCase(
    "search",
    "Buscar un contacto por nombre",
    [
      ["open-search", "Abrir el buscador"],
      ["type-name", "Escribir «Ana»"],
    ],
    [["result", "Primer resultado", "type-name", "Ana Prueba"]],
  ),
  makeCase(
    "export-chat",
    "Exportar un chat desde la web",
    [
      ["open-chat", "Abrir un chat"],
      ["export", "Pedir la exportación"],
    ],
    [["exported", "Aviso de exportación", "export", "Archivo listo"]],
    ["web"],
  ),
];

// What each attempt saw at the last check. "ok" means the expected value.
type Seen = { seen: Scalar[]; noVideo?: boolean } | { blocked: string } | "ok";
function makeCell(
  c: TestCase,
  target: Target,
  result: Seen,
  stepMs: number,
): Cell {
  const base = { caseId: c.id, target, status: "finished" } as const;
  if (!c.recipes[platformOf(target)])
    return {
      ...base,
      verdict: "skipped",
      evidenceComplete: false,
      attempts: [],
      reason: "El caso no tiene pasos para Android",
    };
  const blocked =
    typeof result === "object" && "blocked" in result
      ? result.blocked
      : undefined;
  const last = c.checks.at(-1)!;
  const seen =
    typeof result === "object" && "seen" in result
      ? result.seen
      : [last.expected];
  const noVideo =
    typeof result === "object" && "noVideo" in result && result.noVideo;
  const attempts = seen.map((value, i): Attempt => {
    const folder = `${c.id}/${target}/attempt-${i + 1}`;
    const verdict = blocked
      ? "blocked"
      : value === last.expected
        ? "passed"
        : "failed";
    return {
      number: i + 1,
      verdict,
      startedAt: new Date(
        Date.parse("2026-12-13T15:00:00Z") + i * 60_000,
      ).toISOString(),
      steps: c.steps.map((s, n) => {
        const stopped = blocked && n === c.steps.length - 1;
        return {
          id: s.id,
          startMs: 1200 + n * stepMs,
          endMs: 1200 + (n + 1) * stepMs - 200,
          status: stopped ? "blocked" : "done",
          ...(stopped
            ? { error: blocked }
            : { screenshot: `${folder}/${s.id}.png` }),
        };
      }),
      checks: c.checks.map((check) => {
        if (blocked)
          return { id: check.id, expected: check.expected, status: "not-run" };
        const actual = check === last ? value : check.expected;
        const step = c.steps.findIndex((s) => s.id === check.afterStep);
        return {
          id: check.id,
          expected: check.expected,
          actual,
          status: actual === check.expected ? "matched" : "mismatched",
          atMs: 1200 + (step + 1) * stepMs - 200,
        };
      }),
      ...(!noVideo && {
        video: `${folder}/video.${target === "android-emulator" ? "mp4" : "webm"}`,
      }),
      ...(blocked && { reason: blocked }),
    };
  });
  const failed = attempts.filter((a) => a.verdict === "failed").length;
  return {
    ...base,
    verdict: attempts[0].verdict,
    ...(attempts[0].verdict === "failed" && {
      reproduction:
        failed === attempts.length ? "reproducible" : "intermittent",
    }),
    evidenceComplete: !noVideo,
    environment: environments[target],
    attempts,
    ...(blocked && { reason: blocked }),
  };
}
function makeRun(
  id: string,
  revision: string,
  stepMs: number,
  results: Record<string, Seen[]>,
  repeatOf?: string,
): Run {
  return {
    id,
    status: "finished",
    startedAt: "2026-12-13T15:00:00.000Z",
    finishedAt: "2026-12-13T15:12:00.000Z",
    app: {
      id: "sample-chat",
      name: "Chat de ejemplo (datos inventados)",
      revision: revision.repeat(5),
      launch: {
        web: { reset: [], url: "http://127.0.0.1:4173" },
        android: {
          reset: [],
          apk: "sample-chat.apk",
          packageName: "com.example.samplechat",
          reversePorts: [],
        },
      },
    },
    cases,
    targets,
    ...(repeatOf && { repeatOf }),
    cells: cases.flatMap((c) =>
      targets.map((t, i) => makeCell(c, t, results[c.id][i], stepMs)),
    ),
  };
}

const threeTimes = (value: Scalar) => ({ seen: [value, value, value] });
// Results follow the order of `targets`.
export const before = makeRun("sample-before", "3f9c2a1b", 3200, {
  "keep-scroll": ["ok", "ok", threeTimes("Chat 00"), threeTimes("Chat 00")],
  "unread-total": [
    threeTimes(3),
    threeTimes(3),
    threeTimes(3),
    { seen: [3, 2, 3] },
  ],
  search: ["ok", "ok", "ok", "ok"],
  "export-chat": [
    { seen: ["Archivo listo"], noVideo: true },
    { blocked: "El botón Exportar no respondió en 15 segundos" },
    "ok",
    "ok",
  ],
});
export const after = makeRun(
  "sample-after",
  "7d04e8c6",
  2500,
  {
    "keep-scroll": ["ok", "ok", "ok", "ok"],
    "unread-total": [threeTimes(3), threeTimes(3), threeTimes(3), "ok"],
    search: ["ok", threeTimes(null), "ok", "ok"],
    "export-chat": ["ok", "ok", "ok", "ok"],
  },
  "sample-before",
);
export const report = buildReport(before);
export const comparison = compareRuns(before, after);

if (import.meta.main)
  for (const [name, value] of Object.entries({ report, comparison }))
    writeFileSync(
      new URL(`${name}.json`, import.meta.url),
      `${JSON.stringify(value, null, 2)}\n`,
    );
