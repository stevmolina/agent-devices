# Limrun adapter

The server needs Node 24, the `lim` executable on its PATH and an injected
`LIM_API_KEY`. The adapter was checked against the installed CLI version 0.72.0.
Use a key scoped to the service owner. The CLI runs without a local login, daemon,
browser, Android tunnel or automatic replacement devices. Each operation has a
private temporary home and working directory. The server discards both afterwards.

| Target                 | Supported actions                                      |
| ---------------------- | ------------------------------------------------------ |
| macOS sandbox (Xcode)  | Shell, files, build iOS simulator app                  |
| iOS simulator (iPhone) | Files, install and launch, screen, inspect, tap        |
| Android emulator       | Shell, files, install and launch, screen, inspect, tap |
| macOS VM               | Shell, files, install and launch, screen, tap          |

These are command capabilities. Account access and capacity still apply. No
physical phones are advertised. Files use simple names in the Xcode workspace,
simulator sandbox, Android `/data/local/tmp` or Mac guest home. Xcode writes are
limited to 80 KiB to fit a single encoded command. Shell commands and Xcode
file writes are passed as process arguments. Keep secrets out of them.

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
the platform, instance ID and label digest. Keep it internal to the coordinator.

An uncertain create triggers a label lookup. The adapter never repeats a create
command on error. The CLI's embedded SDK can retry HTTP requests, so the
coordinator must still persist pending leases and avoid replaying them.
Use `reconcile(key)` for cleanup after a crash. Missing or ambiguous results
must stay pending. Release confirms a matching terminated instance or a
successful delete acknowledgement followed by absence in the filtered all-state
list. A terminating instance still needs cleanup.

## Offline checks

Run `pnpm exec tsx --test test/limrun.test.ts`. The stub runner exercises lifecycle
and action contracts without a key, device or booking. A separate local Xcode
check compiled the UIKit fixture and verified the signature of the unpacked arm64
simulator app. The [Offset run](offset.md#live-proof--december-13-2026) verified a separate remote Xcode build, iOS session, PNG export and release. Capacity and overage depend on the account.
