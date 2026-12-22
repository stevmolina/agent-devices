import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { browserSessionConfig } from "../src/config.js";

test("host browser opt-in requires a socket and valid blocks and preserves explicit settings", async () => {
  const directory = mkdtempSync(join(tmpdir(), "shiply-session-"));
  const socket = join(directory, "session.sock");
  const blockFile = join(directory, "session-block.txt");
  const env = {
    DEVICES_ZERO_COST: "1",
    DEVICES_ALLOW_BOOKINGS: "0",
    SHIPLY_TUNNEL_BLOCK: " example.org,198.51.100.1 ",
  };
  const server = createServer();
  try {
    writeFileSync(blockFile, "203.0.113.1, 2001:db8::1\n");
    assert.equal(browserSessionConfig(env, true, directory), undefined);
    server.listen(socket);
    await once(server, "listening");
    assert.deepEqual(browserSessionConfig(env, true, directory), {
      socket,
      blocked: ["example.org", "198.51.100.1", "203.0.113.1", "2001:db8::1"],
    });
    assert.equal(browserSessionConfig(env, false, directory), undefined);
    assert.equal(
      browserSessionConfig({ ...env, DEVICES_ZERO_COST: "0" }, true, directory),
      undefined,
    );
    assert.equal(
      browserSessionConfig(
        { ...env, DEVICES_ALLOW_BOOKINGS: "1" },
        true,
        directory,
      ),
      undefined,
    );
    for (const disabled of ["", "0"]) {
      assert.equal(
        browserSessionConfig(
          { ...env, SHIPLY_SESSION_SOCKET: disabled },
          true,
          directory,
        ),
        undefined,
      );
    }
    assert.deepEqual(
      browserSessionConfig(
        { ...env, SHIPLY_SESSION_SOCKET: "/custom.sock" },
        true,
        directory,
      ),
      {
        socket: "/custom.sock",
        blocked: ["example.org", "198.51.100.1"],
      },
    );
    for (const invalid of ["", "203.0.113.1,example.org", "203.0.113.1,"]) {
      writeFileSync(blockFile, invalid);
      assert.equal(browserSessionConfig(env, true, directory), undefined);
    }
  } finally {
    if (server.listening)
      await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(directory, { recursive: true, force: true });
  }
});
