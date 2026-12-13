import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { offline } from "./offline.js";
import { Operations } from "./operations.js";
import { Registry } from "./provider.js";
import { scenario } from "./scenario.js";
import { Store } from "./store.js";

const dir = mkdtempSync(join(tmpdir(), "devices-"));
const db = new Store(dir);
try {
  const registry = new Registry([offline()]);
  const ops = new Operations(db, () => registry);
  const result = await scenario(
    ops,
    "offline",
    process.argv[2] ?? "Huerta",
    process.argv.includes("--keep-access"),
  );
  console.log(JSON.stringify({ mode: "simulated", ...result }, null, 2));
} finally {
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
