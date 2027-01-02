# Limrun adapter

The server needs Node 24, the `lim` executable on its PATH and an injected
`LIM_API_KEY`. The image pins `lim` 0.78.1 with `@limrun/api` 0.95.0.
To use the same versions outside Docker, run `npm ci --prefix deploy/lim --ignore-scripts`
and put `$PWD/deploy/lim/node_modules/.bin` first on the server PATH.
At startup the service reads the CLI's model choices. Older versions such as
0.72.0 omit foldables, so the server excludes them from its offers.
Use a key scoped to the service owner. The CLI runs without a local login, daemon,
browser, Android tunnel or automatic replacement devices. Each operation has a
private temporary home and working directory. The server discards both afterwards.

| Target                                     | Supported actions                                                                      |
| ------------------------------------------ | -------------------------------------------------------------------------------------- |
| macOS sandbox (Xcode)                      | Shell, files, build iOS simulator app                                                  |
| iPhone or iPad simulator                   | Files, install and launch, screen, inspect, tap, input, record                         |
| Apple Watch simulator                      | Screen and coordinate taps only                                                        |
| Android phone, tablet or foldable emulator | Shell, files, install and launch, screen, inspect, tap, type and record when supported |
| macOS VM                                   | Shell, files, install and launch, screen, tap                                          |

These are command capabilities. Account access and capacity still apply. No
physical phones are advertised. Files use simple names in the Xcode workspace,
simulator sandbox, Android `/data/local/tmp` or Mac guest home. Xcode writes are
limited to 80 KiB to fit a single encoded command. Shell commands and Xcode
file writes are passed as process arguments. Keep secrets out of them.

## Choose a model

Pass the same JSON to the CLI or to the `device_plan` MCP tool.
These examples only plan. An offer with `reason: null` matches the request.

```sh
pnpm devices device_plan '{"os":"ios","kind":"simulator","model":"ipad","capabilities":["inspect"]}'
pnpm devices device_plan '{"os":"ios","kind":"simulator","model":"watch","capabilities":["screen","tap"]}'
pnpm devices device_plan '{"os":"android","kind":"emulator","model":"tablet","capabilities":["files"]}'
pnpm devices device_plan '{"os":"android","kind":"emulator","model":"foldable","capabilities":["screen"]}'
```

Omit `model` for the existing `iphone` or Android `phone` default.
[Apple models](https://docs.limrun.com/ios/run-simulator) use the iOS route,
including watchOS. [Android models](https://docs.limrun.com/android/run-emulator)
share the emulator route. The Watch has no file restore or iOS app recipe.
Selecting a foldable does not change its posture.

With booking permission and budget, send the plan inputs to `device_acquire`
with `task`, a unique step `key`, `minutes` and `expectedProvider: "limrun"`.
Retry with exactly the same inputs. Use the returned lease for `device_act` and
always call `device_release` until the state is `released`.

For a file checkpoint, pass a destination such as
`{"os":"android","kind":"emulator","model":"tablet"}` to `task_resume`.
For the iOS build, leave the Xcode step unchanged. On the verification step
use `"destination":{"os":"ios","kind":"simulator","model":"ipad"}` to install
the universal simulator build on iPad. Omit the destination for iPhone.

## Session replay

Every iPhone, iPad and Android session is filmed from the start, with no agent
action. Shiply saves the video as the private replay of that booking and then
deletes the device. Starting waits up to 20 seconds and saving up to 45 seconds.
A lost video never blocks a booking or a release: the replay then reads `none`.
The session video has its own recording ID, so the `record` action still works.
Watch, Mac and Xcode sessions have no replay. Videos over 64 MiB are not kept.
The screen shows what is typed, so use test data only.

## Automate an Android emulator

At startup the server reads `lim android type --help` and `lim android record --help`
without credentials. It offers `input` for focused typing and `record` for named
recordings independently. If a command or required flag is missing, planning
excludes that capability. A guest can still reject a command at runtime.
There is no fallback to a shell or a local emulator.

```sh
pnpm devices device_plan '{"os":"android","kind":"emulator","capabilities":["input","record"]}'
```

After acquiring a matching lease, tap a test field to focus it. Use these
`device_act` arguments in MCP or pass each JSON object to `pnpm devices device_act`.
Replace the placeholders with the task and lease IDs.

```jsonl
{"task":"TASK","lease":"LEASE","action":{"type":"record","state":"start"}}
{"task":"TASK","lease":"LEASE","action":{"type":"type","text":"Hola Lima"}}
{"task":"TASK","lease":"LEASE","action":{"type":"record","state":"stop"}}
```

Use test data only. Text travels as a process argument and can appear in
the video. For typing, check the field with `inspect`
or `screen` if its final value matters. Stop on the same lease before release.
The server requests one named recording per lease without cloud persistence
or upload. Stop returns the MP4 in `base64` with a 64 MiB limit.

## Automate an iPhone or iPad

`device_act` takes these extra actions. `elements`, `info` and `record` with
`"state":"stop"` return base64.

| Action                              | Use                                                                    |
| ----------------------------------- | ---------------------------------------------------------------------- |
| `open-url`, `install-url`, `launch` | Open a page, install a simulator app archive, or reopen an app         |
| `type`, `press-key`, `scroll`       | Type into the focused field, press a key, or scroll from a point       |
| `elements`, `info`                  | Read the visible element tree, or the model and screen size in points  |
| `record`                            | Start or stop the screen recording. Stop returns an MP4 of up to 64 MB |

Use trusted public HTTPS domains without credentials. IP literals are rejected. DNS destinations and redirects are not verified. Use test data only, because
typed text is passed as a process argument.

## Build and inspect

Use a dedicated Xcode sandbox for the build. The adapter syncs a temporary
directory containing only the UIKit `main.swift` or the [Offset](offset.md) pair,
`Offset.swift` and `Seed.swift`. It compiles
for arm64 iOS Simulator, adds an Info.plist, signs locally in the sandbox with
an ad hoc signature and downloads a zip containing `Marker.app`. Its bundle ID
is `dev.agentdevices.Marker`. The SwiftUI variant uses `-parse-as-library`,
`Offset.app` and `dev.agentdevices.Offset`. Each app needs neither Metro nor a developer account.

Install accepts a simulator or Mac app zip, or an Android APK, plus its identifier.
The CLI uploads it as a uniquely named asset with a ten-minute expiry. Releasing
a machine does not delete the asset. Launch runs separately. The coordinator
checks the observed iOS accessibility labels against the task. Android inspection
returns content descriptions and text. Screens are PNG or JPEG bytes.

## Cleanup and recovery

Pass a unique, durable, owner-scoped lease key. The adapter hashes it into a
provider label and requests a hard timeout in minutes. It checks all lifecycle
states before booking, shares concurrent requests and uses Limrun's
`--reuse-if-exists`. Only a ready instance is returned. The stored handle contains
the platform, instance ID, label digest and any non-default model. Keep it internal to the coordinator.
Before downgrading to a release without model support, drain all leases and
confirm release. Older adapters cannot read handles for the new models.

When Limrun omits the model on a non-default booking, the adapter checks the
Apple device name or the Android display and supported folding states.
A tablet needs a non-folding display at least 600 density-independent pixels
across its shortest side. A failed check triggers cleanup, never a phone retry.

An uncertain create triggers a label lookup. The adapter never repeats a create
command on error. The CLI's embedded SDK can retry HTTP requests, so the
coordinator must still persist pending leases and avoid replaying them.
Use `reconcile(key)` for cleanup after a crash. Missing or ambiguous results
must stay pending. Release confirms a matching terminated instance or a
successful delete acknowledgement followed by absence in the filtered all-state
list. A terminating instance still needs cleanup.

## Cloud checks on December 13, 2026

Four one-minute Limrun sessions terminated with verified release. The usage
report showed six included credits and $0 overage. [Watch and foldable recording](proof/limrun-models.mp4)

| Model            | Evidence                                                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| iPad             | Limrun reported iPad Pro 11-inch (M4), 834 × 1210 points.                                                                      |
| Android tablet   | [Home screen](proof/limrun-tablet.jpg), 1920 × 1200 at 240 dpi, one default state.                                             |
| Watch            | [Series 11 face](proof/limrun-watch.jpg), 208 × 248 points. The tap succeeded and the face stayed unchanged.                   |
| Android foldable | Closed, half-open and open states. A tap opened [Connected devices](proof/limrun-foldable.png) and inspection returned labels. |

The iPad and tablet probes exposed missing model data. Both leases were
released before handoff. Their corrected identity checks passed against the
observed responses in tests. No live app build or resume was run.

## Offline checks

Run `pnpm exec tsx --test test/limrun.test.ts`. The stub runner exercises lifecycle
and action contracts without a key, device or booking. Android tests replay command
responses and the [sample MP4](proof/limrun-models.mp4). They do not verify a live
field or encoder.

A separate local Xcode check compiled the UIKit fixture and verified the signature of the unpacked arm64
simulator app. The [Offset run](offset.md#live-proof--december-13-2026) verified a separate remote Xcode build, iOS session, PNG export and release. Capacity and overage depend on the account.
