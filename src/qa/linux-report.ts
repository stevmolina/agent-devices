import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildReport, compareRuns } from "./report.js";
import type { Run } from "./contract.js";
import { Store } from "./store.js";
import { browsers, runHumboldt } from "./humboldt.js";
import { coordinate, needsRetry, userFolder, settings } from "./linux-first.js";
import { z } from "zod";
import type { Live } from "./watch.js";

export const request = settings
  .extend({
    retry: z
      .string()
      .regex(/^run-\d{14}-[a-f0-9]{8}$/)
      .optional(),
    compare: z
      .string()
      .regex(/^run-\d{14}-[a-f0-9]{8}$/)
      .optional(),
    changes: z.array(z.string().min(1)).optional(),
  })
  .refine((r) => !(r.compare && r.retry));

const escape = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

export function retryTargets(before: Run) {
  return before.cells.filter(needsRetry).map((c) => c.target);
}

export async function linuxReport(
  root: string,
  input: z.input<typeof request>,
  detect: () => string[],
  signal?: AbortSignal,
  live?: Live,
) {
  const { retry, compare, changes, ...config } = request.parse(input);
  const files = changes ?? detect();
  const previous = retry ?? compare;
  const store = new Store(userFolder(root, config.user));
  const before = previous ? await store.run(previous) : undefined;
  const targets = retry && before ? retryTargets(before) : browsers;
  if (!targets.length) throw Error("No hay destinos fallidos para repetir");
  let run!: Run;
  const plan = await coordinate(root, config, files, async () => {
    run = await runHumboldt(store, targets, signal, live);
    if (retry) {
      run.repeatOf = retry;
      store.saveRun(run);
    }
    return run;
  });
  const report = buildReport(run);
  const comparison = before ? compareRuns(before, run) : undefined;
  const folder = store.runFolder(run.id);
  const save = (file: string, data: string) =>
    writeFileSync(join(folder, file), data, { mode: 0o600 });
  save(
    "report.json",
    JSON.stringify({ report, comparison, plan, files }, null, 2),
  );
  const tiles = run.cells
    .map((cell) => {
      const env = cell.environment;
      const label = env
        ? `${env.engine} · ${env.viewport.width} × ${env.viewport.height} · ${env.kind === "browser" ? "escritorio" : "emulación web"}`
        : cell.target;
      return `<article><h2>${escape(label)}</h2><strong>${cell.verdict}</strong> ${escape(cell.reason ?? "")}
      ${cell.attempts
        .map(
          (
            a,
          ) => `<p>Intento ${a.number} · ${a.checks.filter((c) => c.status === "matched").length} de ${a.checks.length} controles</p>
        ${a.video ? `<video controls muted playsinline preload="metadata" src="${escape(a.video)}"></video>` : "Sin video"}
        <p>${a.steps.map((s) => (s.screenshot ? `<a href="${escape(s.screenshot)}">${escape(s.id)}</a>` : "")).join(" ")}</p>`,
        )
        .join("")}</article>`;
    })
    .join("");
  save(
    "index.html",
    `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
  <title>Shiply · Humboldt</title><style>body{margin:4%;font:16px/1.5 system-ui;color:#172d25;background:#f4f6ef}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,360px),1fr));gap:18px}article{padding:18px;background:white;border-radius:16px}h2{font-size:17px}video{width:100%;height:280px;background:#142b25}a{color:#155a48;margin-right:6px}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style>
  <b>SHIPLY / QA PRIVADO · LINUX</b><h1>Huerta Humboldt · Sala Patio</h1>
  <p>Datos ficticios · 4 personas · 15 a 16 h · Validación nativa pendiente</p>
  <pre>${escape(report.summary)}</pre><pre>${escape(comparison?.summary ?? "")}</pre>
  <main>${tiles}</main><h2>Plan simulado · minutos y centavos de USD</h2><pre>${escape(JSON.stringify(plan, null, 2))}</pre><a href="report.json">Detalle y comparación</a></html>`,
  );
  return { run, folder, plan, comparison, report };
}
