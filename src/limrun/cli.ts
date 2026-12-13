import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

export type Runner = (
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) => Promise<{ code: number; stdout: string }>;

export const runLim: Runner = (args, options) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      "lim",
      args,
      {
        ...options,
        timeout: 180_000,
        killSignal: "SIGKILL",
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout) => {
        // A failed remote command can still have a structured execution result.
        if (error && (error.killed || typeof error.code !== "number")) {
          reject(new Error("Limrun process failed"));
        } else {
          resolve({ code: Number(error?.code ?? 0), stdout });
        }
      },
    );
    child.stdin?.end();
  });

// Probe the installed CLI once at startup. No credentials or user config are
// available to help commands. Older lim versions reject --model foldable.
async function help(platform: "ios" | "android", verb: string, run: Runner) {
  const home = await mkdtemp(join(tmpdir(), "agent-devices-help-"));
  try {
    const { code, stdout } = await run([platform, verb, "--help"], {
      cwd: home,
      env: {
        HOME: home,
        TMPDIR: home,
        PATH: [dirname(process.execPath), process.env.PATH].join(delimiter),
      },
    });
    return code === 0 ? stdout : "";
  } catch {
    return "";
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

export async function modelOptions(platform: "ios" | "android", run: Runner) {
  const stdout = await help(platform, "create", run);
  const choices = /--model\s+([a-z0-9|\s-]+)\]/.exec(stdout)?.[1];
  return choices ? choices.replace(/\s+/g, "").split("|") : [];
}

export async function androidActions(run: Runner) {
  const [type, record] = await Promise.all([
    help("android", "type", run),
    help("android", "record", run),
  ]);
  const supported: ("input" | "record")[] = [];
  const isolated = (usage: string) =>
    ["--id=", "--json", "--quiet", "--[no-]create", "--[no-]daemon"].every(
      (flag) => usage.includes(flag),
    );
  if (
    isolated(type) &&
    /lim android type TEXT\b/.test(type) &&
    type.includes("--[no-]focused")
  )
    supported.push("input");
  if (
    isolated(record) &&
    /lim android record ACTION\s+\[RECORDINGID\]/.test(record) &&
    record.includes("(start|stop)") &&
    record.includes("--output=")
  )
    supported.push("record");
  return supported;
}

export type Call = (verb: string, ...args: string[]) => Promise<unknown>;

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid Limrun response");
  return value as Record<string, unknown>;
}

export function client(apiKey: string, run: Runner) {
  if (!apiKey.trim()) throw new Error("Missing Limrun API key");
  return async function isolated<T>(
    platform: string,
    id: string | undefined,
    action: (call: Call, cwd: string) => Promise<T>,
  ): Promise<T> {
    const home = await mkdtemp(join(tmpdir(), "agent-devices-"));
    try {
      const cwd = join(home, "work");
      await mkdir(cwd);
      const env = {
        HOME: home,
        TMPDIR: home,
        LIM_API_KEY: apiKey,
        PATH: [dirname(process.execPath), process.env.PATH].join(delimiter),
      };
      const call: Call = async (verb, ...args) => {
        const argv = [
          platform,
          verb,
          "--json",
          "--quiet",
          "--no-daemon",
          "--no-create",
        ];
        if (id) argv.push("--id", id);
        try {
          const { code, stdout } = await run([...argv, ...args], { cwd, env });
          const value: unknown = JSON.parse(stdout);
          if (
            code !== 0 &&
            !(
              (verb === "run" || verb === "adb-shell") &&
              object(value).exitCode === code
            )
          )
            throw new Error();
          return value;
        } catch {
          // CLI exceptions, JSON parse errors and diagnostics may include signed links or tokens.
          throw new Error(`Limrun ${platform} ${verb} failed`);
        }
      };
      return await action(call, cwd);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  };
}
