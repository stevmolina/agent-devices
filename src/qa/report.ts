import { isDeepStrictEqual } from "node:util";
import type {
  Attempt,
  BuildReport,
  Cell,
  CompareRuns,
  Comparison,
  Failure,
  Report,
  Run,
  Scalar,
  Target,
  TestCase,
} from "./contract.js";

// Pure functions over saved runs. Summaries are in Spanish, for a chat.

// A phone profile runs in a desktop browser, so it is never Android or iOS.
const targetName: Record<Target, string> = {
  "web-chromium": "Chromium",
  "web-firefox": "Firefox",
  "web-webkit": "WebKit",
  "web-compact": "Chromium compacto (emulación web)",
  "web-pixel": "Chromium con perfil Pixel (navegador)",
  "web-iphone": "WebKit con perfil iPhone (navegador)",
  "android-emulator": "emulador Android",
  "ios-simulator": "simulador de iPhone",
};
const many = (n: number, one: string, more = `${one}s`) =>
  `${n} ${n === 1 ? one : more}`;
const list = (items: string[]) =>
  items.length < 2
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} y ${items.at(-1)}`;
const line = (text: string) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 200 ? `${flat.slice(0, 199)}…` : flat;
};
const sentence = (text: string) => line(text).replace(/\.$/, "");
const clock = (ms: number) =>
  `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
const show = (v: Scalar) => {
  if (typeof v === "string") return v.trim() ? `«${line(v)}»` : "texto vacío";
  if (typeof v === "boolean") return v ? "sí" : "no";
  return v === null ? "nada" : String(v);
};
const expectedText = (v: Scalar) =>
  v === null ? "no esperaba nada" : `esperaba ${show(v)}`;
const actualText = (v: Scalar) => {
  if (v === null) return "no apareció nada";
  return `${typeof v === "boolean" ? "el resultado fue" : "apareció"} ${show(v)}`;
};
const where = (title: string, target: Target) =>
  `«${line(title)}» en ${targetName[target]}`;

// The first mismatch in step order, then in the order the case lists checks.
function mismatch(attempt: Attempt, testCase: TestCase) {
  return testCase.steps
    .flatMap((s) => testCase.checks.filter((c) => c.afterStep === s.id))
    .flatMap((check) => {
      const result = attempt.checks.find(
        (r) => r.id === check.id && r.status === "mismatched",
      );
      return result ? [{ check, result }] : [];
    })[0];
}

// Prefer a failing attempt that can be watched.
function failingAttempt(cell: Cell, testCase: TestCase) {
  const failed = cell.attempts.filter(
    (a) => a.verdict === "failed" && mismatch(a, testCase),
  );
  return failed.find((a) => a.video) ?? failed[0];
}

// A verdict without the checks behind it is no verdict about the app.
function checked(cell: Cell, testCase: TestCase): Cell {
  if (cell.status !== "finished" || cell.verdict === "skipped") return cell;
  const result = {
    ...cell,
    evidenceComplete:
      cell.evidenceComplete &&
      cell.attempts.length > 0 &&
      cell.attempts.every((a) => a.video),
  };
  const proven =
    cell.verdict === "passed"
      ? cell.attempts[0]?.verdict === "passed" &&
        testCase.checks.every((c) =>
          cell.attempts[0].checks.some(
            (r) => r.id === c.id && r.status === "matched",
          ),
        )
      : cell.verdict === "failed"
        ? failingAttempt(cell, testCase) !== undefined
        : cell.verdict === "blocked";
  return proven
    ? result
    : {
        ...result,
        verdict: "blocked",
        reason: cell.reason ?? "faltan comprobaciones para dar un veredicto",
      };
}

export const buildReport: BuildReport = (run) => {
  const { cases, cells: _cells, ...rest } = run;
  const rows = cases.map((c) => ({
    caseId: c.id,
    title: c.title,
    cells: run.targets.map((target) =>
      checked(
        run.cells.find((x) => x.caseId === c.id && x.target === target) ?? {
          caseId: c.id,
          target,
          status: "queued",
          evidenceComplete: false,
          attempts: [],
        },
        c,
      ),
    ),
  }));
  const cells = rows.flatMap((r) => r.cells);
  const finished = cells.filter((c) => c.status === "finished");
  const having = (verdict: Cell["verdict"]) =>
    finished.filter((c) => c.verdict === verdict);
  const incomplete = finished.filter(
    (c) => c.verdict !== "skipped" && !c.evidenceComplete,
  );
  const counts: Report["counts"] = {
    passed: having("passed").length,
    failed: having("failed").length,
    blocked: having("blocked").length,
    skipped: having("skipped").length,
    queued: cells.filter((c) => c.status === "queued").length,
    running: cells.filter((c) => c.status === "running").length,
    incompleteEvidence: incomplete.length,
  };
  const caseOf = (caseId: string) => cases.find((c) => c.id === caseId)!;

  const failures = having("failed").map((cell): Failure => {
    const testCase = caseOf(cell.caseId);
    const attempt = failingAttempt(cell, testCase)!;
    const { check, result } = mismatch(attempt, testCase)!;
    return {
      caseId: cell.caseId,
      target: cell.target,
      reproduction: cell.reproduction ?? "unconfirmed",
      attempt: attempt.number,
      stepId: check.afterStep,
      checkId: check.id,
      expected: result.expected,
      actual: result.actual ?? null,
      ...(attempt.video && { video: attempt.video }),
      atMs:
        result.atMs ??
        attempt.steps.find((s) => s.id === check.afterStep)?.endMs ??
        0,
    };
  });
  const byCase = rows.map((r) => {
    const targets = (verdict: Cell["verdict"]) =>
      r.cells
        .filter((c) => c.status === "finished" && c.verdict === verdict)
        .map((c) => c.target);
    return {
      caseId: r.caseId,
      passed: targets("passed"),
      failed: targets("failed"),
    };
  });
  const differences = byCase.filter((c) => c.passed.length && c.failed.length);

  const lines = [
    `«${line(run.app.name)}», revisión ${run.app.revision.slice(0, 7)}: ${many(cells.length, "prueba")} (${many(cases.length, "caso")} en ${many(run.targets.length, "destino")}). ${totals(
      [
        [counts.passed, "pasó", "pasaron"],
        [counts.failed, "falló", "fallaron"],
        [counts.blocked, "bloqueada"],
        [counts.skipped, "omitida"],
        [counts.running, run.status === "running" ? "en curso" : "a medias"],
        [counts.queued, "sin ejecutar"],
      ],
    )}.`,
  ];
  const pending = counts.queued + counts.running;
  if (run.status === "interrupted")
    lines.push(
      "La corrida se interrumpió, así que el resultado es parcial. Lo que no terminó no cuenta como aprobado.",
    );
  else if (run.status === "running")
    lines.push("La corrida sigue en curso. Este resultado es parcial.");
  else if (pending)
    lines.push(
      "Faltan resultados. Lo que no se ejecutó no cuenta como aprobado.",
    );

  for (const c of byCase) {
    const testCase = caseOf(c.caseId);
    const own = failures.filter((f) => f.caseId === c.caseId);
    for (const f of own) {
      const cell = having("failed").find(
        (x) => x.caseId === f.caseId && x.target === f.target,
      )!;
      const check = testCase.checks.find((x) => x.id === f.checkId)!;
      const step = testCase.steps.find((s) => s.id === f.stepId)!;
      lines.push(
        `Falló ${where(testCase.title, f.target)}. ${sentence(check.title)}: ${expectedText(f.expected)}, ${actualText(f.actual)}. Paso «${line(step.title)}», ${
          f.video
            ? `minuto ${clock(f.atMs)} del video${cell.attempts.length > 1 ? ` del intento ${f.attempt}` : ""}`
            : "sin video"
        }. ${repeated(cell)}`,
      );
    }
    const gave = c.passed.length + c.failed.length;
    if (!own.length || gave < 2) continue;
    const partial = gave < run.targets.length;
    lines.push(
      c.passed.length
        ? `Pista: «${line(testCase.title)}» falla en ${list(c.failed.map((t) => targetName[t]))}, pero pasa en ${list(c.passed.map((t) => targetName[t]))}. ${
            own.every((f) => f.reproduction === "intermittent")
              ? "Como el fallo es intermitente, puede no depender del destino."
              : "Puede ser una diferencia entre plataformas o navegadores. Falta confirmar la causa."
          }`
        : `Pista: «${line(testCase.title)}» falla en los ${gave} destinos${partial ? " que dieron un resultado" : ""}. Puede ser un error general de la app. Falta confirmar la causa.`,
    );
  }
  for (const [verdict, label] of [
    ["blocked", "No se pudo probar"],
    ["skipped", "Se omitió"],
  ] as const) {
    const reasons = Map.groupBy(having(verdict), (c) =>
      sentence(
        c.reason ??
          c.attempts.find((a) => a.reason)?.reason ??
          "sin motivo registrado",
      ),
    );
    for (const [reason, group] of reasons)
      lines.push(
        `${label} ${list(group.map((c) => where(caseOf(c.caseId).title, c.target)))}. Motivo: ${reason}.`,
      );
  }
  if (incomplete.length)
    lines.push(
      `Evidencia incompleta: falta al menos un video de ${list(incomplete.map((c) => where(caseOf(c.caseId).title, c.target)))}.`,
    );
  return {
    run: rest,
    counts,
    rows,
    failures,
    differences,
    summary: lines.join("\n"),
  };
};

// Spanish totals, leaving out zeros.
function totals(parts: [number, string, string?][]) {
  const shown = parts.filter(([n]) => n > 0);
  if (!shown.length) return "No hay resultados";
  return list(
    shown.map(([n, one, more]) =>
      /[ao]da$/.test(one) && !more
        ? many(n, one)
        : `${n} ${n === 1 ? one : (more ?? one)}`,
    ),
  );
}

function repeated(cell: Cell) {
  const failed = cell.attempts.filter((a) => a.verdict === "failed").length;
  if (cell.reproduction === "reproducible")
    return `Se repitió en ${failed} de ${cell.attempts.length} intentos.`;
  if (cell.reproduction === "intermittent")
    return `Es intermitente: falló en ${failed} de ${cell.attempts.length} intentos.`;
  return "Falta confirmar si se repite.";
}

// Compare saved and in-memory runs alike: JSON drops undefined fields.
const same = (a: unknown, b: unknown) => {
  const plain = (v: unknown) =>
    v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  return isDeepStrictEqual(plain(a), plain(b));
};
function changed(a: object, b: object, names: Record<string, string>) {
  return Object.entries(names)
    .filter(
      ([key]) =>
        !same(
          (a as Record<string, unknown>)[key],
          (b as Record<string, unknown>)[key],
        ),
    )
    .map(([, name]) => name);
}

type Side = { cell?: Cell; testCase?: TestCase; attempt?: Attempt };
// When every attempt names a video and the evidence is still incomplete, one
// of them does not play and we cannot tell which.
const watchable = ({ cell, attempt }: Side) =>
  Boolean(
    attempt?.video &&
    (cell?.evidenceComplete || cell?.attempts.some((a) => !a.video)),
  );
const verdictOf = (cell?: Cell) =>
  cell?.status === "finished" ? cell.verdict : undefined;

export const compareRuns: CompareRuns = (original, after) => {
  // A repeat may cover only some cases or targets. Compare just those.
  const partial =
    after.repeatOf === original.id &&
    (original.cases.some((c) => !after.cases.some((x) => x.id === c.id)) ||
      original.targets.some((t) => !after.targets.includes(t)));
  const before: Run = partial
    ? {
        ...original,
        cases: original.cases.filter((c) =>
          after.cases.some((x) => x.id === c.id),
        ),
        targets: original.targets.filter((t) => after.targets.includes(t)),
      }
    : original;
  const side = (run: Run, useFailure: boolean) => {
    const cells = buildReport(run).rows.flatMap((r) => r.cells);
    return (caseId: string, target: Target): Side => {
      const testCase = run.cases.find((c) => c.id === caseId);
      const cell = cells.find(
        (c) => c.caseId === caseId && c.target === target,
      );
      if (!testCase || !cell) return {};
      const failed =
        useFailure && verdictOf(cell) === "failed"
          ? failingAttempt(cell, testCase)
          : undefined;
      return { cell, testCase, attempt: failed ?? cell.attempts[0] };
    };
  };
  const beforeSide = side(before, true);
  const afterSide = side(after, false);
  const caseIds = [
    ...new Set([...before.cases, ...after.cases].map((c) => c.id)),
  ];
  const targets = [...new Set([...before.targets, ...after.targets])];
  const sameRevision = before.app.revision === after.app.revision;

  const setup: string[] = [];
  const sameApp = before.app.id === after.app.id;
  if (!sameApp)
    setup.push(
      `Son apps distintas: «${line(before.app.name)}» y «${line(after.app.name)}».`,
    );
  const changedCases = new Set<string>();
  for (const id of caseIds) {
    const b = before.cases.find((c) => c.id === id);
    const a = after.cases.find((c) => c.id === id);
    if (!b || !a) {
      setup.push(
        `El caso «${line((b ?? a)!.title)}» solo está en la corrida de ${b ? "antes" : "después"}.`,
      );
      continue;
    }
    const fields = changed(b, a, {
      appId: "la app",
      title: "el título",
      goal: "el objetivo",
      data: "los datos",
      steps: "los pasos",
      checks: "las comprobaciones",
      recipes: "la forma de ejecutar los pasos",
    });
    if (!fields.length) continue;
    changedCases.add(id);
    setup.push(`En el caso «${line(b.title)}» cambió: ${list(fields)}.`);
  }
  for (const target of targets) {
    const inBefore = before.targets.includes(target);
    if (inBefore !== after.targets.includes(target))
      setup.push(
        `El destino ${targetName[target]} solo está en la corrida de ${inBefore ? "antes" : "después"}.`,
      );
  }

  const pairs = caseIds.flatMap((caseId) =>
    targets.flatMap((target) => {
      const b = beforeSide(caseId, target);
      const a = afterSide(caseId, target);
      if (!b.cell && !a.cell) return [];
      const title = (b.testCase ?? a.testCase)!.title;
      let environmentChanged = false;
      const be = b.cell?.environment;
      const ae = a.cell?.environment;
      if (be && ae) {
        const fields = changed(be, ae, {
          platform: "la plataforma",
          os: "el sistema",
          engine: "la versión del motor",
          device: "el dispositivo",
          kind: "el tipo de entorno",
          viewport: "el tamaño de pantalla",
          locale: "el idioma",
        });
        if (fields.length) {
          environmentChanged = true;
          setup.push(
            `En ${where(title, target)} cambió el entorno: ${list(fields)}.`,
          );
        }
      } else if (
        [b, a].every((s) =>
          ["passed", "failed"].includes(verdictOf(s.cell) ?? ""),
        )
      ) {
        environmentChanged = true;
        setup.push(`No se registró el entorno de ${where(title, target)}.`);
      }
      return [{ caseId, target, b, a, title, environmentChanged }];
    }),
  );
  const comparable = setup.length === 0;

  const notes: Record<Comparison["cells"][number]["outcome"], string[]> = {
    broken: [],
    "still-failing": [],
    fixed: [],
    inconclusive: [],
    passing: [],
  };
  const cells = pairs.map(
    ({ caseId, target, b, a, title, environmentChanged }) => {
      const { outcome, reason } = judge(b, a, {
        differs: !sameApp || changedCases.has(caseId) || environmentChanged,
        comparable,
        sameRevision,
      });
      const union = <T extends { id: string }>(pick: (c: TestCase) => T[]) => [
        ...new Map(
          [a.testCase, b.testCase]
            .flatMap((c) => (c ? pick(c) : []))
            .map((x) => [x.id, x]),
        ).values(),
      ];
      const started = (s: Side, id: string) => {
        const step = s.attempt?.steps.find((x) => x.id === id);
        return step && step.status !== "not-run" ? step.startMs : undefined;
      };
      const checks = union((c) => c.checks).map(({ id, expected }) => {
        const was = b.attempt?.checks.find((c) => c.id === id);
        const now = a.attempt?.checks.find((c) => c.id === id);
        return {
          id,
          expected: (was ?? now ?? { expected }).expected,
          ...(was?.actual !== undefined && { before: was.actual }),
          ...(now?.actual !== undefined && { after: now.actual }),
        };
      });

      const broke = outcome === "broken" || outcome === "still-failing";
      // Broken cells explain the failure after. The rest start from before.
      const shown = broke ? a : b;
      const found =
        shown.attempt && shown.testCase
          ? mismatch(shown.attempt, shown.testCase)
          : undefined;
      let note = where(title, target);
      if (found && outcome !== "inconclusive") {
        note += `. ${sentence(found.check.title)}: ${expectedText(found.result.expected)}. `;
        const actual = found.result.actual ?? null;
        note += broke
          ? `Ahora ${actualText(actual)}. ${repeated(a.cell!)}`
          : `Antes ${actualText(actual)} y ahora ${actualText(checks.find((c) => c.id === found.check.id)?.after ?? null)}.`;
      } else if (reason) note += `: ${reason}.`;
      notes[outcome].push(note);

      const path = (run: Run, s: Side) =>
        s.attempt?.video && `runs/${run.id}/${s.attempt.video}`;
      const beforeVideo = path(before, b);
      const afterVideo = path(after, a);
      return {
        caseId,
        target,
        outcome,
        checks,
        ...(beforeVideo && { beforeVideo }),
        ...(afterVideo && { afterVideo }),
        steps: union((c) => c.steps).map(({ id }) => {
          const beforeMs = started(b, id);
          const afterMs = started(a, id);
          return {
            id,
            ...(beforeMs !== undefined && { beforeMs }),
            ...(afterMs !== undefined && { afterMs }),
          };
        }),
      };
    },
  );

  const lines = [
    `Comparación de «${line(after.app.name)}»: antes ${before.app.revision.slice(0, 7)}, después ${after.app.revision.slice(0, 7)}. ${many(cells.length, "prueba")}: ${totals(
      [
        [notes.fixed.length, "arreglada"],
        [notes.broken.length, "dejó de pasar", "dejaron de pasar"],
        [notes["still-failing"].length, "sigue fallando", "siguen fallando"],
        [notes.passing.length, "sigue pasando", "siguen pasando"],
        [notes.inconclusive.length, "sin conclusión"],
      ],
    )}.`,
  ];
  if (partial)
    lines.push(
      `Repetición parcial: compara ${cells.length} de las ${original.cases.length * original.targets.length} pruebas de la corrida original.`,
    );
  if (!comparable)
    lines.push(
      "Las dos corridas no son equivalentes, así que no se puede dar nada por arreglado:",
      ...setup.map((s) => `- ${s}`),
    );
  if (sameRevision)
    lines.push(
      "Las dos corridas usan la misma revisión de la app. Un cambio de resultado no demuestra un arreglo ni un error nuevo.",
    );
  for (const [name, run] of [
    ["antes", before],
    ["después", after],
  ] as const)
    if (run.status !== "finished")
      lines.push(
        `La corrida de ${name} ${run.status === "interrupted" ? "se interrumpió" : "sigue en curso"}, así que la comparación es parcial.`,
      );
  for (const [outcome, label] of [
    ["broken", "Dejó de pasar"],
    ["still-failing", "Sigue fallando"],
    ["fixed", "Arreglada"],
    ["inconclusive", "Sin conclusión"],
  ] as const)
    for (const note of notes[outcome]) lines.push(`${label}: ${note}`);
  return {
    before: { run: before.id, revision: before.app.revision },
    after: { run: after.id, revision: after.app.revision },
    comparable,
    differencesInSetup: setup,
    cells,
    summary: lines.join("\n"),
  };
};

function judge(
  before: Side,
  after: Side,
  setup: { differs: boolean; comparable: boolean; sameRevision: boolean },
): { outcome: Comparison["cells"][number]["outcome"]; reason?: string } {
  const unclear = (reason: string) =>
    ({ outcome: "inconclusive", reason }) as const;
  for (const [name, s] of [
    ["antes", before],
    ["después", after],
  ] as const) {
    if (!s.cell) return unclear(`no se pidió en la corrida de ${name}`);
    const verdict = verdictOf(s.cell);
    if (!verdict) return unclear(`no terminó en la corrida de ${name}`);
    if (verdict === "blocked" || verdict === "skipped") {
      const why = s.cell.reason ?? s.attempt?.reason;
      return unclear(
        `${verdict === "blocked" ? "no se pudo probar" : "se omitió"} en la corrida de ${name}${why ? ` (${sentence(why)})` : ""}`,
      );
    }
  }
  if (setup.differs) return unclear("no se probó en las mismas condiciones");
  const failedBefore = verdictOf(before.cell) === "failed";
  if (verdictOf(after.cell) === "failed")
    return { outcome: failedBefore ? "still-failing" : "broken" };
  if (!failedBefore) return { outcome: "passing" };

  const missing = [
    !setup.comparable && "las corridas no son equivalentes",
    setup.sameRevision && "la app no cambió",
    before.cell?.reproduction === "intermittent" &&
      "el fallo de antes era intermitente",
    before.cell?.reproduction !== "reproducible" &&
      before.cell?.reproduction !== "intermittent" &&
      "no se confirmó que el fallo de antes se repitiera",
    !watchable(before) && "falta un video válido de antes",
    !watchable(after) && "falta un video válido de después",
  ].filter((x) => x !== false);
  return missing.length
    ? unclear(`antes falló y ahora pasa, pero ${list(missing)}`)
    : { outcome: "fixed" };
}
