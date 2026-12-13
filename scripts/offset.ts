// Single-user coordinator for an SSH session on the owner's server.
// No socket, browser credential, or provider handle leaves this machine.
import { setTimeout as wait } from "node:timers/promises";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { computer } from "../src/computer.js";
import { serverConfig } from "../src/config.js";
import { handoff } from "../src/handoff.js";
import { limrun } from "../src/limrun.js";
import { Operations } from "../src/operations.js";
import { Fault, Registry, requireThat } from "../src/provider.js";
import { Store, digest } from "../src/store.js";

async function main() {
  process.umask(0o077);
  const [word, key, consent, ...extra] = process.argv.slice(2);
  const download = word === "--png" && consent === undefined;
  requireThat(
    /^[a-zA-Z0-9_.-]{1,80}$/.test(key ?? "") &&
      (download ||
        (/^[A-Za-z]{1,24}$/.test(word ?? "") &&
          consent === "--allow-charges")) &&
      !extra.length,
    "Usage: offset WORD RUN_KEY --allow-charges",
  );
  const env = process.env;
  const { owner, issuer, live, dataDir, allowBookings } = serverConfig(env);
  requireThat(live && owner && issuer, "OWNER_NOT_CONFIGURED");
  const root = resolve(dataDir, "offset", digest(issuer));
  const prints = resolve(root, "prints", digest(owner));
  const output = resolve(prints, key + ".png");
  if (download) {
    // No provider operations or reservations on the download path.
    try {
      process.stdout.write(readFileSync(output));
    } catch {
      throw new Fault("NO_PNG");
    }
    return;
  }
  requireThat(
    env.DEVICES_ALLOW_BOOKINGS === "1" &&
      allowBookings &&
      env.COMPUTER_API_KEY &&
      env.LIM_API_KEY,
    "Private coordinator needs both providers and explicit booking consent.",
  );
  const registry = new Registry([
    computer(env.COMPUTER_API_KEY),
    limrun(env.LIM_API_KEY),
  ]);
  const db = new Store(root);
  const ops = new Operations(db, (subject) => {
    requireThat(subject === owner, "OWNER_NOT_CONFIGURED");
    return registry;
  });
  try {
    await ops.sweep();
    requireThat(db.active().length === 0, "LEASE_OUTSTANDING");
    let opened = false;
    const receipt = await handoff(
      async (name, body) => {
        const response = await ops.call(owner, name, body);
        if (
          name === "device_release" &&
          "state" in response &&
          response.state === "released"
        ) {
          console.log(response.target.os + " released");
        }
        return response;
      },
      word,
      key,
      true,
      "studio",
      async (ms) => {
        opened = true;
        console.log(
          "Open Offset in your Limrun console now. Simulator closes in " +
            Math.floor(ms / 1000) +
            " seconds.",
        );
        await wait(ms);
        const task = db.find(owner, key)!;
        const lease = task.verifiedStudioLease;
        try {
          const png = await ops.call(owner, "device_act", {
            task: task.id,
            lease,
            action: { type: "poster-png" },
          });
          requireThat("base64" in png && png.base64, "NO_PNG");
          mkdirSync(prints, { mode: 0o700, recursive: true });
          writeFileSync(output, Buffer.from(png.base64, "base64"), {
            mode: 0o600,
            flag: "wx",
          });
          console.log("Private PNG saved as " + key + ".png");
        } catch {
          console.log("No PNG copied. Export a frame before the preview ends.");
        }
      },
    );
    console.log(
      opened
        ? "Finished. All three devices released."
        : "Run already complete. Use another key for a new session.",
    );
    requireThat(receipt.observed === word, "VERIFY_FAILED");
  } finally {
    try {
      await ops.sweep();
    } finally {
      db.close();
    }
  }
}
main().catch((e) => {
  console.error(
    e instanceof Fault
      ? e.message
      : "Private run failed. Check the coordinator before retrying.",
  );
  process.exitCode = 1;
});
