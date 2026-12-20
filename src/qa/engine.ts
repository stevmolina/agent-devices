import { ReleaseUnconfirmed } from "./devices.js";
import { digest } from "./video.js";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, statSync } from "node:fs";
import { connect } from "node:net";
import { extname, join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { z } from "zod";
import {
  action as actionSchema,
  Blocked,
  observation as observationSchema,
  platformOf,
  sameFailure,
  schemas,
  type App,
  type Attempt,
  type BuildReport,
  type Cell,
  type Command,
  type CompareRuns,
  type Driver,
  type Platform,
  type Run,
  type Scalar,
  type Session,
  type Target,
  type TestCase,
} from "./contract.js";
import { start as startProcess, stopTree } from "./process.js";
import { inProgress, InputError, interrupted, Store } from "./store.js";

export type Tool = keyof typeof schemas;
export type Parts = {
  driver(platform: Platform): Promise<Driver>;
  buildReport(): Promise<BuildReport>;
  compareRuns(): Promise<CompareRuns>;
};

// Loaded on first use. A missing part only affects the tool that needs it.
async function part<T>(url: string, name: string): Promise<T> {
  let reason = `it does not export ${name}`;
  try {
    const found = (await import(url))[name];
    if (found) return found;
  } catch (e) {
    reason = message(e);
  }
  throw new InputError(`${name} is not available: ${reason}`);
}
const sibling = (name: string) =>
  new URL(`./${name}${extname(import.meta.url)}`, import.meta.url).href;
export const defaultParts: Parts = {
  // QA_DRIVERS replaces the drivers with another module, for tests.
  driver: (platform) =>
    part(
      process.env.QA_DRIVERS
        ? pathToFileURL(resolve(process.env.QA_DRIVERS)).href
        : sibling(platform),
      platform,
    ),
  buildReport: () => part(sibling("report"), "buildReport"),
  compareRuns: () => part(sibling("report"), "compareRuns"),
};

// Reasons saved in a run are in Spanish, because the report shows them as is.
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// Waits for work up to a limit, so a stuck driver cannot hold the run forever.
async function within<T>(
  what: string,
  ms: number,
  work: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  let abort = () => {};
  const stop = new Promise<never>((_, reject) => {
    abort = () => reject(new Blocked("La corrida se canceló"));
    timer = setTimeout(
      () => reject(new Blocked(`${what}: tardó más de ${ms / 1000} segundos`)),
      ms,
    );
    if (signal?.aborted) abort();
    signal?.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([work, stop]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

// Replaces ${data.name}. A lone placeholder returns the value with its type.
function fill(text: string, data: TestCase["data"]): Scalar {
  const value = (placeholder: string) => {
    const name = /^\$\{data\.(.+)\}$/.exec(placeholder)?.[1];
    if (name === undefined || !Object.hasOwn(data, name))
      throw new InputError(`Unknown placeholder ${placeholder}`);
    return data[name];
  };
  if (/^\$\{[^}]*\}$/.test(text)) return value(text);
  return text.replace(/\$\{[^}]*\}/g, (match) => String(value(match)));
}
// Every text field of an action or observation takes a string.
function fillAll(item: unknown, data: TestCase["data"]): unknown {
  if (typeof item === "string") return String(fill(item, data));
  if (item === null || typeof item !== "object") return item;
  return Object.fromEntries(
    Object.entries(item).map(([k, v]) => [k, fillAll(v, data)]),
  );
}
const expectedOf = (item: TestCase, expected: Scalar) =>
  typeof expected === "string" ? fill(expected, item.data) : expected;
const actionsOf = (item: TestCase, platform: Platform, step: string) =>
  item.recipes[platform]!.steps[step].map((a) =>
    actionSchema.parse(fillAll(a, item.data)),
  );
const observationOf = (item: TestCase, platform: Platform, check: string) =>
  observationSchema.parse(
    fillAll(item.recipes[platform]!.checks[check], item.data),
  );
function validate(item: TestCase) {
  for (const check of item.checks) expectedOf(item, check.expected);
  for (const platform of Object.keys(item.recipes) as Platform[]) {
    for (const step of item.steps) actionsOf(item, platform, step.id);
    for (const check of item.checks) observationOf(item, platform, check.id);
  }
}

function subset<T>(requested: T[] | undefined, original: T[], what: string) {
  if (!requested) return original;
  const unknown = requested.filter((v) => !original.includes(v));
  if (unknown.length)
    throw new InputError(`Not in the original run: ${what} ${unknown.join()}`);
  return original.filter((v) => requested.includes(v));
}

// The worker is its own process, so a run outlives the CLI or MCP server.
function launchWorker(store: Store, runId: string) {
  const log = openSync(join(store.runFolder(runId), "worker.log"), "a", 0o600);
  try {
    const child = spawn(
      process.execPath,
      [...process.execArgv, fileURLToPath(sibling("cli")), "work", runId],
      {
        detached: true,
        stdio: ["ignore", log, log],
        env: { ...process.env, QA_DATA: store.root },
      },
    );
    child.on("error", () => {});
    child.unref();
    if (!child.pid) throw new Error("Could not start the run");
    return child.pid;
  } finally {
    closeSync(log);
  }
}

export class Engine {
  constructor(
    readonly store = new Store(),
    private parts: Parts = defaultParts,
    // Starts a saved run elsewhere and returns the process that owns it.
    private launch: (store: Store, runId: string) => number = launchWorker,
  ) {}

  async call(tool: Tool, input: unknown): Promise<object> {
    switch (tool) {
      case "qa_app_add":
        return this.addApp(schemas.qa_app_add.parse(input));
      case "qa_case_save":
        return this.saveCase(schemas.qa_case_save.parse(input));
      case "qa_run":
        return this.start(schemas.qa_run.parse(input));
      case "qa_report": {
        const { runId } = schemas.qa_report.parse(input);
        const run = await this.store.run(runId);
        const report = (await this.parts.buildReport())(run);
        return { ...report, folder: this.store.runFolder(runId) };
      }
      case "qa_compare": {
        const ids = schemas.qa_compare.parse(input);
        const before = await this.store.run(ids.beforeRunId);
        const after = await this.store.run(ids.afterRunId);
        const comparison = (await this.parts.compareRuns())(before, after);
        return { ...comparison, folder: this.store.root };
      }
    }
  }

  private addApp(app: App) {
    // Absolute paths, because the run may start from another folder.
    for (const launch of [app.launch.web, app.launch.android, app.launch.ios])
      for (const command of [
        ...(launch?.reset ?? []),
        ...(launch?.start ? [launch.start] : []),
      ])
        command.cwd = resolve(command.cwd ?? ".");
    const { android } = app.launch;
    if (android?.apk) android.apk = resolve(android.apk);
    this.store.saveApp(app);
    return { appId: app.id, revision: app.revision };
  }

  private saveCase(item: TestCase) {
    validate(item);
    this.store.saveCase(item);
    return { caseId: item.id, platforms: Object.keys(item.recipes) };
  }

  private async start(input: z.infer<typeof schemas.qa_run>) {
    let app: App, cases: TestCase[], targets: Target[];
    if ("repeatOf" in input) {
      const original = await this.store.run(input.repeatOf);
      const ids = original.cases.map((c) => c.id);
      const kept = subset(input.caseIds, ids, "case");
      cases = original.cases.filter((c) => kept.includes(c.id));
      targets = subset(input.targets, original.targets, "target");
      app = input.revision
        ? this.store.app(original.app.id, input.revision)
        : original.app;
    } else {
      app = this.store.app(input.appId, input.revision);
      cases = [...new Set(input.caseIds)].map((id) =>
        this.store.case(app.id, id),
      );
      targets = [...new Set(input.targets)];
    }
    const cells = cases.flatMap((item) =>
      targets.map((target): Cell => {
        const platform = platformOf(target);
        const cell = { caseId: item.id, target, evidenceComplete: false };
        return item.recipes[platform]
          ? { ...cell, status: "queued", attempts: [] }
          : {
              ...cell,
              status: "finished",
              verdict: "skipped",
              attempts: [],
              reason: `El caso no tiene pasos para ${platform}`,
            };
      }),
    );
    const needed = cells
      .filter((c) => c.status === "queued")
      .map((c) => platformOf(c.target))
      .filter((platform) => app.launch[platform]);
    for (const platform of new Set(needed)) await this.parts.driver(platform);

    const startedAt = new Date().toISOString();
    const run: Run = {
      id: `run-${startedAt.slice(0, 19).replace(/\D/g, "")}-${randomBytes(4).toString("hex")}`,
      status: "running",
      startedAt,
      app,
      cases,
      targets,
      ...("repeatOf" in input ? { repeatOf: input.repeatOf } : {}),
      cells,
    };
    this.store.saveRun(run);
    await this.store.claim(run.id, this.launch(this.store, run.id));
    return {
      runId: run.id,
      status: run.status,
      folder: this.store.runFolder(run.id),
    };
  }

  // Stops a run. Its worker closes the session and the server first.
  async cancel(runId: string) {
    await this.store.run(runId);
    const owner = await this.store.owner(runId);
    if (owner) process.kill(owner.pid, "SIGTERM");
    return { runId, cancelling: Boolean(owner) };
  }

  // Runs in the worker.
  async execute(runId: string, signal: AbortSignal, parallel: 1 | 2 = 1) {
    await this.store.claim(runId, process.pid);
    const run = await this.store.run(runId);
    if (run.status !== "running") return;
    let unlock = () => {};
    try {
      unlock = await this.store.lock(signal);
      const orphan = await this.store.active();
      if (orphan) await stopTree(orphan.pid);
      const queued = run.cells.filter((cell) => cell.status === "queued");
      const work = async () => {
        while (!signal.aborted && queued.length)
          await this.runCell(run, queued.shift()!, signal);
      };
      // Only use two slots with drivers that isolate every attempt.
      if (parallel === 1) await work();
      else {
        const workers = await Promise.allSettled([work(), work()]);
        for (const outcome of workers)
          if (outcome.status === "rejected") throw outcome.reason;
      }
    } catch (e) {
      if (!signal.aborted) throw e;
    } finally {
      unlock();
    }
    if (signal.aborted) interrupted(run);
    else run.status = "finished";
    run.finishedAt = new Date().toISOString();
    this.store.saveRun(run);
  }

  private async runCell(run: Run, cell: Cell, signal: AbortSignal) {
    cell.status = "running";
    // A first failure is repeated until there are 3 attempts with a verdict.
    // Cloud sessions cost money, so repeating on the iPhone is a choice.
    const attempts =
      cell.target === "ios-simulator" && process.env.QA_IOS_RETRIES !== "1"
        ? 1
        : 3;
    for (let number = 1; number <= attempts; number++) {
      const attempt = await this.runAttempt(run, cell, number, signal);
      if (number === 1) {
        cell.verdict = attempt.verdict;
        if (attempt.reason) cell.reason = attempt.reason;
      }
      this.store.saveRun(run);
      if (cell.verdict !== "failed" || attempt.verdict === "blocked") break;
    }
    if (cell.verdict === "failed") {
      const verdicts = cell.attempts.map((a) => a.verdict);
      cell.reproduction = verdicts.includes("passed")
        ? "intermittent"
        : sameFailure(cell.attempts)
          ? "reproducible"
          : "unconfirmed";
    }
    cell.evidenceComplete = cell.attempts.every((a) => a.video);
    cell.status = "finished";
    this.store.saveRun(run);
  }

  private async runAttempt(
    run: Run,
    cell: Cell,
    number: number,
    signal: AbortSignal,
  ) {
    const item = run.cases.find((c) => c.id === cell.caseId)!;
    const platform = platformOf(cell.target);
    const base = this.store.runFolder(run.id);
    const dir = join(base, item.id, cell.target, String(number));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const attempt: Attempt = {
      number,
      verdict: "blocked",
      reason: inProgress,
      startedAt: new Date().toISOString(),
      steps: item.steps.map(({ id }) => ({
        id,
        startMs: 0,
        endMs: 0,
        status: "not-run",
      })),
      checks: item.checks.map((check) => ({
        id: check.id,
        expected: expectedOf(item, check.expected),
        status: "not-run",
      })),
    };
    cell.attempts.push(attempt);
    this.store.saveRun(run);

    const problems: string[] = [];
    const log = openSync(join(dir, "server.log"), "a", 0o600);
    let server: number | undefined;
    let session: Session | undefined;
    try {
      server = await this.prepare(run.app, platform, log, signal);
      const driver = await this.parts.driver(platform);
      const videoPath = join(
        dir,
        platform === "web" ? "video.webm" : "video.mp4",
      );
      session = await open(driver, cell.target, run.app, videoPath, signal);
      cell.environment ??= session.environment;
      await this.runSteps(run, item, platform, attempt, session, dir, signal);
    } catch (e) {
      problems.push(message(e));
    }
    let closeFailed = false;
    // Both run even after a cancellation, and one cannot prevent the other.
    if (session)
      try {
        const { video } = await within(
          "Cerrar la sesión",
          platform === "ios" ? 75_000 : 60_000,
          session.close(),
        );
        const path = join(dir, platform === "web" ? "video.webm" : "video.mp4");
        if (
          video &&
          (statSync(path, { throwIfNoEntry: false })?.size ?? 0) > 0
        ) {
          attempt.videoDigest = await digest(path);
          attempt.video = relative(base, path);
        }
      } catch (e) {
        closeFailed = true;
        problems.push(`No se pudo cerrar la sesión: ${message(e)}`);
      }
    try {
      if (server) await stopTree(server);
      await this.store.setActive(undefined);
    } catch (e) {
      problems.push(message(e));
    }
    closeSync(log);

    const wrong = attempt.checks.filter((c) => c.status === "mismatched");
    // An observed mismatch is a verdict even if a later action is blocked.
    attempt.verdict = closeFailed
      ? "blocked"
      : wrong.length
        ? "failed"
        : problems.length
          ? "blocked"
          : "passed";
    const reasons = [
      ...wrong.map(
        (c) =>
          `${c.id}: esperaba ${JSON.stringify(c.expected)}, apareció ${JSON.stringify(c.actual)}`,
      ),
      ...problems,
    ];
    if (reasons.length) attempt.reason = reasons.join(". ");
    else delete attempt.reason;
    return attempt;
  }

  // Resets the data and starts the server. Returns the server's pid.
  private async prepare(
    app: App,
    platform: Platform,
    log: number,
    signal: AbortSignal,
  ) {
    const launch = app.launch[platform];
    if (!launch)
      throw new Blocked(`La app no define cómo abrirse en ${platform}`);
    for (const command of launch.reset) {
      const child = await this.spawn(command, log);
      const name = `Restaurar los datos con ${command.argv.join(" ")}`;
      try {
        const code = await within(
          name,
          command.timeoutMs ?? 300_000,
          child.exit,
          signal,
        );
        if (code !== 0) throw new Blocked(`${name}: falló con ${code}`);
      } catch (e) {
        await stopTree(child.pid);
        throw e;
      }
    }
    const url = "app" in launch && launch.app ? launch.app.url : launch.url;
    const ports = "reversePorts" in launch ? launch.reversePorts : [];
    const ready = () =>
      url
        ? answers(url)
        : Promise.all(ports.map((p) => listens(p))).then((all) =>
            all.every(Boolean),
          );
    const what = url ?? `Puertos ${ports.join()}`;
    if (!launch.start) {
      if (url && !(await ready())) throw new Blocked(`${what}: no responde`);
      return undefined;
    }
    // Something else there would be tested instead of this revision.
    // A public address can answer through its proxy before the app is ready.
    const busy = url
      ? platform !== "ios" && (await accepts(url))
      : (await Promise.all(ports.map((p) => listens(p)))).some(Boolean);
    if (busy)
      throw new Blocked(`${what}: ya está en uso antes de iniciar el servidor`);

    const child = await this.spawn(launch.start, log);
    try {
      let exited: string | number | undefined;
      void child.exit.then(
        (code) => (exited = code),
        () => (exited = "error"),
      );
      const wait = async () => {
        while (!signal.aborted && !expired) {
          if (exited !== undefined)
            throw new Blocked(
              `El servidor se cerró antes de tiempo: ${exited}`,
            );
          if (await ready()) return;
          await sleep(150);
        }
      };
      let expired = false;
      try {
        await within(
          `Esperar a ${what}`,
          launch.start.timeoutMs ?? 120_000,
          wait(),
          signal,
        );
      } finally {
        expired = true;
      }
      return child.pid;
    } catch (e) {
      await stopTree(child.pid);
      throw e;
    }
  }

  private async spawn(command: Command, log: number) {
    const child = startProcess(command, log);
    const exit = new Promise<string | number>((done, fail) => {
      child.once("error", (e) =>
        fail(
          new Blocked(`No se pudo iniciar ${command.argv[0]}: ${message(e)}`),
        ),
      );
      child.once("exit", (code, signal) => done(code ?? signal ?? "unknown"));
    });
    exit.catch(() => {});
    if (!child.pid) {
      await exit;
      throw new Blocked(`No se pudo iniciar ${command.argv[0]}`);
    }
    try {
      await this.store.setActive(child.pid);
    } catch (e) {
      await stopTree(child.pid);
      throw e;
    }
    return { pid: child.pid, exit };
  }

  private async runSteps(
    run: Run,
    item: TestCase,
    platform: Platform,
    attempt: Attempt,
    session: Session,
    dir: string,
    signal: AbortSignal,
  ) {
    const now = () => Math.max(0, Date.now() - session.videoStartedAt);
    await session.betweenSteps?.(0);
    for (const step of attempt.steps) {
      let problem: unknown;
      step.startMs = now();
      try {
        for (const action of actionsOf(item, platform, step.id))
          await within(
            `Acción ${action.type}`,
            150_000,
            session.act(action),
            signal,
          );
        for (const check of item.checks) {
          if (check.afterStep !== step.id) continue;
          const result = attempt.checks.find((c) => c.id === check.id)!;
          result.actual = await within(
            `Verificación ${check.id}`,
            60_000,
            session.observe(observationOf(item, platform, check.id)),
            signal,
          );
          result.atMs = now();
          result.status =
            result.actual === result.expected ? "matched" : "mismatched";
        }
        step.status = "done";
      } catch (e) {
        problem = e;
        step.status = "blocked";
        step.error = message(e);
      }
      step.endMs = now();
      if (!signal.aborted) {
        const path = join(dir, `${step.id}.png`);
        try {
          await within(
            "Captura de pantalla",
            30_000,
            session.screenshot(path),
            signal,
          );
          step.screenshot = relative(this.store.runFolder(run.id), path);
        } catch (e) {
          step.error ??= `No se pudo guardar la captura: ${message(e)}`;
        }
      }
      this.store.saveRun(run);
      // Holds the screen still, so a person can follow the recording.
      const pause = Math.min(Number(process.env.QA_STEP_PAUSE_MS) || 0, 10_000);
      if (!signal.aborted) {
        if (session.betweenSteps) await session.betweenSteps(pause);
        else if (pause > 0)
          await sleep(pause, undefined, { signal }).catch(() => {});
      }
      if (problem) throw new Blocked(`Paso ${step.id}: ${message(problem)}`);
    }
  }
}

async function open(
  driver: Driver,
  target: Target,
  app: App,
  videoPath: string,
  signal: AbortSignal,
) {
  const giveUp = new AbortController();
  const opening = driver.open({
    target,
    app,
    videoPath,
    signal: AbortSignal.any([signal, giveUp.signal]),
  });
  try {
    return await within(`Abrir ${target}`, 180_000, opening, signal);
  } catch (e) {
    giveUp.abort();
    // A session that still opens after giving up must not stay open.
    const late = opening.then(
      (session) => session.close(),
      (error) => {
        if (error instanceof ReleaseUnconfirmed) throw error;
      },
    );
    await within(
      "Cerrar una sesión tardía",
      target === "ios-simulator" ? 75_000 : 30_000,
      late,
    );
    throw e;
  }
}

// Whether a server is ready.
async function answers(url: string) {
  try {
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(5_000),
    });
    await response.body?.cancel();
    return response.status < 500;
  } catch {
    return false;
  }
}
// Whether anything accepts connections there, even if it never answers.
function accepts(address: string) {
  const url = new URL(address);
  const port = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
  return listens(port, url.hostname.replace(/^\[|\]$/g, ""));
}
function listens(port: number, host = "localhost") {
  return new Promise<boolean>((done) => {
    const socket = connect({ port, host });
    const end = (result: boolean) => {
      socket.destroy();
      done(result);
    };
    socket.setTimeout(2_000, () => end(false));
    socket.once("connect", () => end(true));
    socket.once("error", () => end(false));
  });
}
