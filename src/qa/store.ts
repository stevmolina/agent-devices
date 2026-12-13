import { digest, playable } from "./video.js";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import {
  app as appSchema,
  sameFailure,
  id as idSchema,
  testCase as caseSchema,
  type App,
  type Run,
  type TestCase,
} from "./contract.js";
import { identify, isAlive, type Owner } from "./process.js";

// A request the caller can correct.
export class InputError extends Error {}
// Reason of an attempt that has not ended. Its verdict is a placeholder.
export const inProgress = "En curso";

const folder = (path: string) =>
  mkdirSync(path, { recursive: true, mode: 0o700 });
function write(path: string, value: unknown) {
  folder(dirname(path));
  const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(value, null, 2) + "\n", {
      mode: 0o600,
    });
    renameSync(temporary, path);
  } catch (e) {
    rmSync(temporary, { force: true });
    throw e;
  }
}
function read(path: string): unknown {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
}
const revision = (value: string) => appSchema.shape.revision.parse(value);

export class Store {
  readonly root: string;
  constructor(root = process.env.QA_DATA ?? ".devices/qa") {
    this.root = resolve(root);
    folder(this.root);
  }

  private appPath(id: string, rev: string) {
    return join(this.root, "apps", idSchema.parse(id), revision(rev) + ".json");
  }
  saveApp(app: App) {
    write(this.appPath(app.id, app.revision), app);
  }
  app(id: string, rev: string): App {
    const found = read(this.appPath(id, rev));
    if (!found)
      throw new InputError(
        `App ${id} is not registered at ${rev}. Call qa_app_add first.`,
      );
    return appSchema.parse(found);
  }

  // Cases are stored per app, so two apps can use the same case id.
  private casePath(appId: string, id: string) {
    const [a, c] = [idSchema.parse(appId), idSchema.parse(id)];
    return join(this.root, "cases", a, c + ".json");
  }
  saveCase(item: TestCase) {
    write(this.casePath(item.appId, item.id), item);
  }
  case(appId: string, id: string): TestCase {
    const found = read(this.casePath(appId, id));
    if (!found)
      throw new InputError(
        `App ${appId} has no case ${id}. Call qa_case_save first.`,
      );
    return caseSchema.parse(found);
  }

  runFolder(id: string) {
    return join(this.root, "runs", idSchema.parse(id));
  }
  saveRun(run: Run) {
    write(join(this.runFolder(run.id), "run.json"), run);
  }
  async claim(runId: string, pid: number) {
    write(
      join(this.runFolder(runId), "owner.json"),
      (await identify(pid)) ?? { pid, started: "" },
    );
  }
  async owner(runId: string) {
    const path = join(this.runFolder(runId), "owner.json");
    const owner = read(path) as Owner | undefined;
    return (await isAlive(owner)) ? owner : undefined;
  }
  async run(id: string): Promise<Run> {
    const path = join(this.runFolder(id), "run.json");
    const load = async () => {
      const run = read(path);
      if (!run) throw new InputError(`Unknown run ${id}`);
      const saved = run as Run;
      for (const cell of saved.cells) {
        if (cell.reproduction === "reproducible" && !sameFailure(cell.attempts))
          cell.reproduction = "unconfirmed";
        for (const attempt of cell.attempts) {
          if (!attempt.video) continue;
          const file = lstatSync(join(this.runFolder(id), attempt.video), {
            throwIfNoEntry: false,
          });
          const path = join(this.runFolder(id), attempt.video);
          if (
            !file?.isFile() ||
            !file.size ||
            !(attempt.videoDigest
              ? (await digest(path).catch(() => null)) === attempt.videoDigest
              : await playable(path))
          ) {
            delete attempt.video;
            cell.evidenceComplete = false;
          }
        }
      }
      return saved;
    };
    const run = await load();
    if (run.status !== "running" || (await this.owner(id))) return run;
    // The owner may have finished between both reads. Now it cannot write.
    return interrupted(await load());
  }

  // One run at a time uses the ports and the emulator. The operating system
  // drops this SQLite lock when the process ends, however it ends.
  async lock(signal: AbortSignal) {
    const db = new DatabaseSync(join(this.root, "lock.db"));
    for (;;)
      try {
        signal.throwIfAborted();
        db.exec("BEGIN EXCLUSIVE");
        return () => db.close();
      } catch (e) {
        if ((e as { errcode?: number }).errcode !== 5) {
          db.close();
          throw e;
        }
        await sleep(200);
      }
  }
  // The command now running, so the next run can stop it after a crash.
  // Only the holder of the lock may call these.
  private get activePath() {
    return join(this.root, "active-process.json");
  }
  async setActive(pid: number | undefined) {
    if (pid === undefined) rmSync(this.activePath, { force: true });
    else write(this.activePath, (await identify(pid)) ?? null);
  }
  async active() {
    const owner = read(this.activePath) as Owner | undefined;
    return (await isAlive(owner)) ? owner : undefined;
  }
}

export function interrupted(run: Run): Run {
  if (run.status !== "running") return run;
  for (const cell of run.cells) {
    if (cell.status !== "running") continue;
    for (const attempt of cell.attempts)
      if (attempt.reason === inProgress)
        attempt.reason = "La corrida se interrumpió";
    cell.status = "finished";
    cell.verdict ??= "blocked";
    if (cell.verdict === "failed") cell.reproduction ??= "unconfirmed";
    cell.evidenceComplete = false;
    cell.reason ??= "La corrida se interrumpió";
  }
  run.status = "interrupted";
  return run;
}
