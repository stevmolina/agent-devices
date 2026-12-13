// Local proof using the same operations and Xcode recipe. Never connect to a cloud.
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  rmSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { buildScript } from "../src/limrun/actions.js";
import { marker } from "../src/marker.js";
import { Operations } from "../src/operations.js";
import { Registry, requireThat, type Provider } from "../src/provider.js";
import { Store } from "../src/store.js";
const word = process.argv[2];
const source = marker(word);
mkdirSync("artifacts", { recursive: true, mode: 0o700 });
const dir = mkdtempSync(resolve("artifacts/native-"));
const docker = (args: string[], input?: Buffer) =>
  execFileSync("docker", args, { input, timeout: 30000 });
const local: Provider = {
  id: "local-proof",
  targets: [
    { os: "linux", kind: "container", capabilities: ["files"] },
    { os: "macos", kind: "sandbox", capabilities: ["build-ios"] },
  ],
  async acquire({ target, key }) {
    if (target.os === "macos") return "local-build";
    return docker([
      "run",
      "--pull=never",
      "--rm",
      "--network=none",
      "-d",
      "--name",
      "marker-" + key,
      "ubuntu:24.04",
      "sleep",
      "300",
    ])
      .toString()
      .trim();
  },
  async act(id, a) {
    if (a.type === "write") {
      docker(
        [
          "exec",
          "-i",
          id,
          "sh",
          "-ec",
          'test "$(uname)" = Linux; cat >/tmp/main.swift; test -s /tmp/main.swift',
        ],
        a.data,
      );
      return {};
    }
    if (a.type === "read")
      return { data: docker(["exec", id, "cat", "/tmp/main.swift"]) };
    if (a.type === "build-ios") {
      const build = "build-" + randomUUID();
      mkdirSync(join(dir, build));
      writeFileSync(join(dir, build, "main.swift"), a.source);
      execFileSync("sh", ["-ec", buildScript(build)], {
        cwd: dir,
        timeout: 120000,
      });
      const data = readFileSync(join(dir, build, "Marker.zip"));
      rmSync(join(dir, build), { recursive: true });
      return { data };
    }
    throw Error("Unexpected action");
  },
  async release(id) {
    if (id === "local-build") return true;
    docker(["rm", "-f", id]);
    return !docker(["ps", "-aq", "--no-trunc", "--filter", "id=" + id])
      .toString()
      .trim();
  },
};
const registry = new Registry([local]);
let db = new Store(dir);
let ops = new Operations(db, () => registry);
const owner = "local";
const created = await ops.call(owner, "task_create", {
  key: "demo",
  goal: "Display a fresh marker",
});
requireThat("task" in created, "NO_TASK");
const task = created.task;
const first = await ops.call(owner, "device_acquire", {
  task,
  key: "edit",
  minutes: 5,
  os: "linux",
  kind: "container",
  capabilities: ["files"],
});
requireThat("lease" in first, "NO_LEASE");
const lease = first.lease;
try {
  await ops.call(owner, "device_act", {
    task,
    lease,
    action: { type: "write", path: "main.swift", text: source.toString() },
  });
  await ops.call(owner, "task_checkpoint", {
    task,
    lease,
    ifRevision: 0,
    include: ["main.swift"],
    next: "build-ios",
  });
} finally {
  const receipt = await ops.call(owner, "device_release", { task, lease });
  requireThat(
    "state" in receipt && receipt.state === "released",
    "CLEANUP_PENDING",
  );
}
db.close();
db = new Store(dir);
ops = new Operations(db, () => registry);
const mac = await ops.call(owner, "task_resume", {
  task,
  key: "build",
  minutes: 5,
  ifRevision: 1,
});
requireThat("lease" in mac, "NO_MAC");
await ops.call(owner, "device_release", { task, lease: mac.lease });
const t = db.get(owner, task);
writeFileSync(join(dir, "Marker.zip"), db.read(t, 2, "Marker.zip"));
execFileSync("ditto", ["-x", "-k", "Marker.zip", "."], { cwd: dir });
execFileSync("codesign", ["--verify", "Marker.app"], { cwd: dir });
console.log({
  task,
  source: db.read(t, 1, "main.swift").equals(source),
  revision: t.revision,
  leases: t.leases.map((l) => l.state),
  app: join(dir, "Marker.app"),
});
db.close();
