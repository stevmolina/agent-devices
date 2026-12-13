import { execFile, spawn, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import type { Command } from "./contract.js";

const run = promisify(execFile);
// A pid can be reused, so a process is identified by pid and start time.
export type Owner = { pid: number; started: string };

export async function identify(pid: number): Promise<Owner | undefined> {
  try {
    const { stdout } = await run("ps", ["-o", "lstart=", "-p", String(pid)], {
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    });
    const started = stdout.trim();
    return started ? { pid, started } : undefined;
  } catch (e) {
    // ps exits with 1 when the process is gone. Anything else is a real error.
    if ((e as { code?: unknown }).code === 1) return undefined;
    throw e;
  }
}
export async function isAlive(owner: Owner | undefined) {
  if (!owner) return false;
  return (await identify(owner.pid))?.started === owner.started;
}

// Starts a command as the leader of its own process group.
export function start(command: Command, log: number): ChildProcess {
  const [file, ...args] = command.argv;
  return spawn(file, args, {
    cwd: command.cwd,
    env: { ...process.env, ...command.env },
    stdio: ["ignore", log, log],
    detached: true,
  });
}

async function tree(root: number) {
  const { stdout } = await run("ps", ["-axo", "pid=,ppid=,pgid="], {
    maxBuffer: 16_000_000,
  });
  const rows = stdout
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number));
  const found = new Set<number>();
  for (const [pid, , group] of rows)
    if (pid === root || group === root) found.add(pid);
  // Children that moved to another group are still found through their parent.
  for (let size = -1; size !== found.size;) {
    size = found.size;
    for (const [pid, parent] of rows) if (found.has(parent)) found.add(pid);
  }
  return found;
}
function signal(pids: Iterable<number>, name: NodeJS.Signals | 0) {
  const alive: number[] = [];
  for (const pid of pids)
    try {
      process.kill(pid, name);
      alive.push(pid);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") alive.push(pid);
    }
  return alive;
}
async function gone(pids: Iterable<number>, ms: number) {
  const until = Date.now() + ms;
  let left = signal(pids, 0);
  while (left.length && Date.now() < until) {
    await sleep(50);
    left = signal(left, 0);
  }
  return left;
}
// Stops a process and everything it started. Throws if something survives.
export async function stopTree(root: number, graceMs = 5_000) {
  const pids = await tree(root);
  signal(pids, "SIGTERM");
  let left = await gone(pids, graceMs);
  for (const pid of await tree(root)) left.push(pid);
  signal(left, "SIGKILL");
  left = await gone(left, 3_000);
  if (left.length)
    throw new Error(`No se pudieron detener los procesos ${left.join()}`);
}
