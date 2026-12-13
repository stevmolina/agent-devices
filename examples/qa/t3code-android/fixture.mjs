import { execFileSync, spawn } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:net";

const root = resolve("artifacts/android-fixture");
const base = join(root, "server"),
  home = join(root, "home"),
  workspace = join(root, "workspace");
const snapshot = join(root, "seed.sqlite"),
  state = join(base, "userdata", "statev2.sqlite");
const port = 46871,
  host = "127.0.0.1";
const cli = resolve("artifacts/prep/apps/server/src/bin.ts");
const options = {
  cwd: workspace,
  env: {
    HOME: home,
    T3CODE_HOME: base,
    PATH: "/usr/bin:/bin",
    SHELL: "/bin/sh",
    T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "false",
  },
};
for (const dir of [home, workspace])
  mkdirSync(dir, { recursive: true, mode: 0o700 });
const mode = process.argv[2];
if (mode === "serve") {
  const server = spawn(
    process.execPath,
    [
      cli,
      "serve",
      "--host",
      host,
      "--port",
      String(port),
      "--base-dir",
      base,
      "--no-browser",
      "--log-level",
      "error",
      workspace,
    ],
    { ...options, stdio: "inherit" },
  );
  for (const sig of ["SIGINT", "SIGTERM"])
    process.on(sig, () => server.kill(sig));
  server.on("exit", (code) => (process.exitCode = code ?? 1));
} else if (mode === "prepare" || mode === "reset") {
  // Never reset a database already served on our dedicated port.
  const probe = createServer();
  await new Promise((ok, fail) =>
    probe.once("error", fail).listen(port, host, () => probe.close(ok)),
  );
  rmSync(base, { recursive: true, force: true });
  mkdirSync(join(base, "userdata"), { recursive: true });
  if (mode === "reset") {
    copyFileSync(snapshot, state);
  } else {
    const { pairUrl } = JSON.parse(
      execFileSync(
        process.execPath,
        [
          cli,
          "auth",
          "pairing",
          "create",
          "--base-dir",
          base,
          "--base-url",
          `http://${host}:${port}`,
          "--ttl",
          "6h",
          "--json",
        ],
        options,
      ),
    );
    if (!pairUrl) throw new Error("No pairing URL");
    const db = new DatabaseSync(state);
    const now = Date.now(),
      date = (i) => new Date(now - i * 60000).toISOString();
    const model = JSON.stringify({ instanceId: "codex", model: "gpt-5.4" });
    db.exec("BEGIN");
    db.prepare(
      "INSERT INTO projection_projects(project_id,title,workspace_root,default_model_selection_json,scripts_json,created_at,updated_at) VALUES ('demo','Demo',?,?,'[]',?,?)",
    ).run(workspace, model, date(80), date(0));
    const insert = db.prepare(
      "INSERT INTO projection_threads(thread_id,project_id,title,model_selection_json,created_at,updated_at,latest_user_message_at) VALUES (?,'demo',?,?,?,?,?)",
    );
    for (let i = 0; i < 60; i++)
      insert.run(
        "qa-" + i,
        "Chat " + String(i).padStart(2, "0"),
        model,
        date(i),
        date(i),
        date(i),
      );
    db.exec("COMMIT");
    db.close();
    copyFileSync(state, snapshot);
    const test = JSON.parse(
      readFileSync(new URL("./search-keeps-position.json", import.meta.url)),
    );
    test.data.pairing =
      "t3code://connections/new?" +
      new URLSearchParams({ pairingUrl: pairUrl, autoConnect: "1" });
    writeFileSync(
      join(root, "search-keeps-position.json"),
      JSON.stringify(test, null, 2),
      { mode: 0o600 },
    );
  }
} else throw new Error("Use prepare, reset or serve");
