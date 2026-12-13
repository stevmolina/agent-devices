import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { android } from "../src/qa/android.js";
import { Blocked } from "../src/qa/contract.js";

test("Android starts clean, clips to the scroll container and finalizes on abort", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "adb-test-"));
  // macOS resolves child executables from the native PATH. Keep the fixture first.
  const env = { ...process.env };
  Object.assign(process.env, {
    ANDROID_HOME: "",
    ANDROID_SDK_ROOT: "",
    ANDROID_SERIAL: "emulator-5584",
    PATH: root + ":" + env.PATH,
    LOG: join(root, "calls"),
  });
  t.after(async () => {
    for (const key of [
      "ANDROID_HOME",
      "ANDROID_SDK_ROOT",
      "ANDROID_SERIAL",
      "PATH",
      "LOG",
      "QA_DISPOSABLE_EMULATOR",
    ]) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(join(root, "apkanalyzer"), "#!/bin/sh\necho demo.app\n", {
    mode: 0o755,
  });
  await writeFile(
    join(root, "adb"),
    `#!/bin/sh
echo "$@" >> "$LOG"
[ "$1 $2" = "-s emulator-5584" ] || exit 2
case "$3 $4" in
*'exec screenrecord'*) echo $$ > "$LOG.pid"; trap 'exit 0' INT; while :; do sleep 0.1; done;;
*'kill -2'*) kill -INT "$(cat "$LOG.pid")";;
*'pull '*) echo mdatmoov > "$5";;
*clear*) echo Success;;
*'wm'*) echo 400x800;;
*'release'*) echo 15;;
*'uiautomator dump'*) [ -f "$LOG.offline" ] && exit 1; cat <<'XML'
<hierarchy><node scrollable="true" bounds="[0,100][400,500]">
<node text="Chat 00" bounds="[0,20][300,98]"/>
<node text="Chat 21" bounds="[0,145][300,185]"/>
<node text="Chat 20" bounds="[0,90][300,145]"/>
<node text="Chat 30" bounds="[0,500][300,540]"/>
</node></hierarchy>
XML
;;
esac
`,
    { mode: 0o755 },
  );
  const controller = new AbortController();
  const args = {
    target: "android-emulator",
    videoPath: join(root, "run.mp4"),
    signal: controller.signal,
    app: {
      id: "demo",
      name: "Demo",
      revision: "a".repeat(40),
      launch: {
        android: {
          packageName: "demo.app",
          activity: ".Main",
          apk: "demo.apk",
          reset: [],
          reversePorts: [9999],
        },
      },
    },
  } as const;
  const open = (packageName = "demo.app") =>
    android.open({
      ...args,
      app: {
        ...args.app,
        launch: {
          android: {
            ...args.app.launch.android,
            packageName,
            reset: [],
            reversePorts: [9999],
          },
        },
      },
    });
  delete process.env.QA_DISPOSABLE_EMULATOR;
  await assert.rejects(open(), Blocked);
  process.env.QA_DISPOSABLE_EMULATOR = process.env.ANDROID_SERIAL;
  await assert.rejects(open("wrong.app"), Blocked);
  await assert.rejects(readFile(process.env.LOG!), { code: "ENOENT" });
  const s = await open();
  t.after(() => s.close().then(() => {}));
  const on = { by: "text" as const, value: "Chat", exact: false };
  assert.equal(await s.observe({ type: "firstInView", on }), "Chat 20");
  assert.equal(await s.observe({ type: "count", on }), 2);
  const missing = { ...on, value: "Missing" };
  for (const type of [
    "visible",
    "count",
    "value",
    "text",
    "firstInView",
  ] as const)
    assert.equal(
      await s.observe({ type, on: missing }),
      type === "visible" ? false : type === "count" ? 0 : null,
    );
  await assert.rejects(s.act({ type: "tap", on: missing }), Blocked);
  await s.act({ type: "fill", on, text: "it's $(date);" });
  await s.act({ type: "relaunch" });
  await writeFile(process.env.LOG! + ".offline", "");
  await assert.rejects(s.observe({ type: "count", on: missing }), Blocked);
  controller.abort();
  // The stub writes container markers but no video frames.
  assert.deepEqual(await s.close(), { video: false });
  const log = await readFile(process.env.LOG!, "utf8");
  assert.match(
    log,
    /install.*clear.*reverse.*exec screenrecord.*start.*force-stop.*start.*kill -2.*pull.*--remove/s,
  );
  assert.equal(log.match(/clear/g)?.length, 1);
  assert.ok(log.includes("'it'\\''s%s$(date);'"));
});
