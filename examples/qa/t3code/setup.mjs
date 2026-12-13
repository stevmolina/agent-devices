// Run from the repository root. Only writes into the disposable checkout.
import { copyFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { execFileSync } from "node:child_process";
const cwd = resolve("artifacts/t3code/apps/web");
const home = resolve("artifacts/t3-home");
mkdirSync(home, { recursive: true });
copyFileSync(
  new URL("./qa.config.ts", import.meta.url),
  resolve(cwd, "qa.config.ts"),
);
execFileSync(
  resolve(cwd, "node_modules/.bin/vp"),
  ["build", "--config", "qa.config.ts"],
  {
    cwd,
    stdio: "inherit",
    env: {
      HOME: home,
      T3CODE_HOME: home,
      PATH: dirname(process.execPath) + ":/usr/bin:/bin",
      T3CODE_BUILT_DEV: "1",
      T3CODE_WEB_SOURCEMAP: "0",
    },
  },
);
