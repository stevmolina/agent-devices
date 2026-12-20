import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { change, result, type Change } from "./beta.js";

// Trusted server only. No shell, host mounts, client image, host env forwarding or pull.
export async function isolated(input: Change) {
  const payload = JSON.stringify(change.parse(input));
  const name = "shiply-qa-" + randomUUID();
  const docker = promisify(execFile);
  try {
    const task = docker(
      "docker",
      [
        "run",
        "--name",
        name,
        "--rm",
        "--pull=never",
        "-i",
        "--init",
        "--network=none",
        "--read-only",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--user=10001:10001",
        "--pids-limit=384",
        "--memory=2g",
        "--memory-swap=2g",
        "--cpus=2",
        "--tmpfs=/tmp:rw,nosuid,nodev,size=512m",
        "--shm-size=256m",
        "--log-driver=none",
        "shiply-qa:beta",
      ],
      { timeout: 330000, maxBuffer: 40 * 1024 * 1024, encoding: "utf8" },
    );
    task.child.stdin?.on("error", () => {}).end(payload);
    const { stdout } = await task;
    return result.parse(JSON.parse(stdout));
  } catch {
    // The in-container deadline also survives a disconnected client or server restart.
    await docker("docker", ["rm", "-f", name], { timeout: 8000 }).catch(
      () => {},
    );
    throw Error("Isolated Linux run failed");
  }
}
