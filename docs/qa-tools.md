# QA tools

Work in progress. Five local tools run the same test on several platforms, record it and compare the result with what was expected. The formats are in [contract.ts](../src/qa/contract.ts).

| Tool           | Job                                                                                |
| -------------- | ---------------------------------------------------------------------------------- |
| `qa_app_add`   | Register an app at an exact revision and how to open it with synthetic data.       |
| `qa_case_save` | Validate and save a case with steps, data and expected values.                     |
| `qa_run`       | Run cases on targets in the background. Repeat an earlier run on another revision. |
| `qa_report`    | Read the grid, failures, platform differences and videos.                          |
| `qa_compare`   | Compare a run before and after a fix, with both videos aligned by step.            |

They run on the developer's computer through a CLI and a local stdio MCP server. An app definition contains commands to run, so never expose these tools on the shared hosted service.

Apps under test stay outside this repository. Phone profiles in a desktop browser are labeled `browser-emulation`. A missing video makes the evidence incomplete.

## Use it

Install FFmpeg on PATH to validate video frames. The tools check the saved recording against its original digest when reopening a run. Install the matching test browsers with `pnpm exec playwright install chromium firefox webkit` (add `--with-deps` on a fresh Linux runner). Use only disposable test data.

From a terminal, pass a JSON file, inline JSON or `-` for stdin:

```sh
pnpm qa qa_app_add app.json
pnpm qa qa_case_save case.json
pnpm qa qa_run '{"appId":"shop","revision":"<40 hex>","caseIds":["cart"],"targets":["web-chromium"]}'
pnpm qa qa_report '{"runId":"<run id>"}'
pnpm qa qa_run '{"repeatOf":"<run id>","revision":"<fixed revision>"}'
pnpm qa qa_compare '{"beforeRunId":"<run id>","afterRunId":"<run id>"}'
pnpm qa cancel <run id>
pnpm qa board <run id> [run id to compare]
```

`board` writes a folder with `results.json` and the first attempt's video of each result. Open `studio/preview/report.html`, choose Import results and select every file in that folder.

## One-command local QA for UI PRs (Shiply)

Given an app already registered with `qa_app_add` at an exact revision and a case already saved with `qa_case_save`, run one command. It runs desktop Chromium (`web-chromium`) and an emulated Pixel (`web-pixel`, browser-emulation, not Android) by default, waits with a bound, exports the board and videos, prints the first mismatch, and exits with a useful status. Only browser profiles are accepted. Repeat runs inherit the original profiles.

```sh
pnpm qa ui --app shop --revision <40hex> --case cart
# alias: pnpm qa:ui --app shop --revision <40hex> --case cart
pnpm qa ui --app shop --revision <40hex> --case cart --case other --targets web-chromium,web-pixel --timeout-ms 600000 --json
```

Exit status: `0` every cell passed with complete evidence, `1` an app check failed (see `First mismatch`), `2` blocked, incomplete evidence, interrupted, timed out, or an inconclusive comparison, `3` bad input (unknown app, case, revision, cloud target, or flag).

Repeat after a fix, reusing the frozen cases and the existing comparison engine:

```sh
pnpm qa ui --repeat-of <runId> --revision <fixed-40hex>
```

This runs the same cases on the fixed revision, then runs `qa_compare`. It exits `0` only when the comparison says `fixed` or `passing`, `1` when `still-failing` or `broken`, and `2` when `inconclusive`. The board folder then holds both runs, so Import results shows them side by side.

Output always names the run folder (evidence), the board folder with `results.json` and the exported videos, and one concise line such as `First mismatch: cart on web-chromium: check "total" after step "add" expected 2500, got 2400 at 0:01 in <video path> [reproducible]`.

Copyable agent prompt:

```text
Run Shiply local UI QA for this PR. The app is already registered and the case is already saved; do not register or edit them, and do not use any cloud target.
Run: pnpm qa ui --app <appId> --revision <40hex> --case <caseId>
Wait for it to finish. Report its exit status, the one-line First mismatch (or "none"), the board folder, and the evidence/run folder. Do not claim a pass from exit 2.
If I say I fixed it, run: pnpm qa ui --repeat-of <runId from the first run> --revision <fixed-40hex>
Report the comparison outcome (fixed / still-failing / broken / passing / inconclusive) and the same folders. Only call a failing check fixed when its comparison outcome is fixed and the command exits 0.
```

From an agent, add a stdio MCP server that runs `pnpm --silent --dir /path/to/agent-devices qa:mcp`. Keep `--silent`, because other output on stdout breaks the protocol.

Set `ANDROID_SERIAL` and `QA_DISPOSABLE_EMULATOR` to the same disposable emulator serial.

- To test a website, set `launch.android.url`. It opens in the emulator's Chrome, whose data is cleared on every attempt. A `localhost` or `127.0.0.1` address reaches the server on your computer.
- To test an app, set `apk` and `packageName`. This requires `apkanalyzer` on PATH. The driver checks the APK package before installing and clearing that app’s data.
- Write a separate `android` recipe. Start with a `waitFor`, because pages take time to appear. Locators by `css` are not available, and Chrome's own controls count as visible elements. If Android omits the page, the driver reads the single visible tab through Chrome DevTools over a temporary local ADB port. Taps still go through Android. An unreadable page blocks the check, including checks for hidden buttons.

See the [Android example](../examples/qa/fossify-notes/README.md).

### iPhone simulator

The `ios-simulator` target books a cloud iPhone simulator through Shiply, so **it costs money**. You need admin access. Set `launch.ios.url` to open a page in Safari, or `launch.ios.app` with the `url` and `bundleId` of a simulator app archive. Use trusted public HTTPS domains without credentials or IP literals, because the phone cannot reach your computer.

```sh
export QA_IOS_ALLOW_CHARGES=1 # without it the attempt is blocked and nothing is booked
```

- Each attempt uses a new phone and releases it at the end. `QA_IOS_MINUTES` sets its limit (default 3, which reserves $1.44 of the shared budget).
- A failure is not repeated, so it stays `unconfirmed` and cannot be marked `fixed`. Set `QA_IOS_RETRIES=1` for up to three attempts.
- The first attempt opens the browser to sign in. `DEVICES_URL` and `DEVICES_TOKEN` override the service and the sign-in.
- Write a separate `ios` recipe. Locators by `css` and the `back` action are not available. Safari's own controls count as visible elements.

## How a run works

- `qa_run` returns at once. A separate process owns the run, so it continues after the CLI or MCP server closes. If that process dies, the run reads as `interrupted`.
- Runs wait for each other, and attempts run one at a time, because they share ports and one emulator. This covers one data folder only.
- Each attempt runs `reset`, starts the server, waits for it, opens a fresh session, runs the steps and stops the server with everything it started. Web waits for `url` to answer below status 500. Android waits for its `url`, or for every port in `reversePorts` when testing an app. `timeoutMs` limits a reset (default 5 minutes) or the wait for the server (default 2 minutes).
- The attempt is `blocked` if the URL or ports are already in use before `start`, so an old server is never tested by mistake. Without `start`, you are responsible for serving the right revision.
- Checks read the app once, right after the step's actions. Add a `waitFor` action when the result takes time to appear.
- A mismatch seen before a later action gets blocked still counts as `failed`. The reason shows both. Saved reasons are in Spanish, because the report shows them as is.
- While an attempt is running, its verdict is a placeholder: `blocked` with the reason `En curso`. Use the cell's `status` and `verdict`.

## Record a demo

Set `QA_STEP_PAUSE_MS=2500` before `qa_run` to hold the screen after each step, so the video is easy to follow. The limit is 10 seconds per step. Checks run before the pause.

## Files

Everything is under `.devices/qa` in the folder you run from, or under `QA_DATA`. It is private to your user and ignored by Git.

```text
apps/<app>/<revision>.json
cases/<app>/<case>.json
runs/<run>/run.json, worker.log
runs/<run>/<case>/<target>/<attempt>/   video, one PNG per step, server.log
```

Relative `cwd` and `apk` paths are resolved from the folder where `qa_app_add` runs. Commands inherit your environment, and app definitions are copied into runs and reports, so use synthetic data only.

`QA_DRIVERS` replaces the drivers with another module. The tests use it to run [a fake driver](../test/qa-fake-driver.ts).
