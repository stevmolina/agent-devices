# Run Shiply

Use Node 24.14 or later and pnpm 12. The tests also use Bash and Python 3. The server binds to loopback. Its default provider simulates three workers in memory and never starts a cloud instance.

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm demo Huerta
pnpm demo Palermo --keep-access
```

The two demos run offline after installation. The test harness authorizes a synthetic inbox, reads A and then changes access before inserting B. A denial leaves the call count at one. Retained access returns B on call two. Only the harness can change this policy. There is no real email integration.

For one device, [run a guided task](guided.md) with `task_run` in MCP or the CLI. It plans, books, executes up to eight steps and checks release. A repeat cannot rerun the actions.

## Sign in an agent machine

`DEVICES_URL=https://devices.mcpbox.dev pnpm devices login` prints a Studio
link. Approve it once from any device. The tokens go in
`~/.config/shiply/link.json` (mode 0600), and later `pnpm devices` commands on
that machine use them. The link cannot approve spending: it books paid devices
only inside the limits of the person. Remove it in Studio, Connections. `devices view` and
`devices google` still use the browser sign-in.

## Sign in and try the service

```sh
pnpm start
```

In another terminal run the following commands. The CLI opens WorkOS in the browser and keeps the token in memory for the command. For automation inject a short-lived Shiply access token as `DEVICES_TOKEN` in the client process. Never pass a token as a command argument.

```sh
pnpm smoke
pnpm devices device_plan '{"os":"linux","kind":"vm","capabilities":["files"]}'
pnpm devices handoff Calandria first-run
pnpm devices handoff Calandria first-run
```

The repeat returns the same task and three leases. Use a new run key for another word. Words accept 1–24 ASCII letters. The CLI sends JSON to `POST /api/v1/<operation>`. An MCP client can use Streamable HTTP at `http://127.0.0.1:8787/mcp`. Both use the same schemas and operations. `pnpm smoke --computer` separately checks Agent Computer's MCP and REST list with its own audience. Neither smoke command books hardware.

The default local fixture discovers the public AuthKit issuer from Agent Computer. The project staging environment has the loopback resource registered. For another installation set `WORKOS_ISSUER` to the AuthKit issuer origin, set `DEVICES_URL` to the HTTPS service origin and register the exact origin plus `/mcp` in [WorkOS Connect](https://workos.com/docs/authkit/mcp). Enable dynamic client registration for browser sign-in. Preserve the public Host header at the reverse proxy. The server checks the issuer, signature, expiry, audience and subject. It rejects Pokebots integration identities. Do not reuse another service's token.

## Connect providers

Live mode requires an explicit issuer, `DEVICES_LIVE=1`, and `DEVICES_OWNER` set to the WorkOS subject that owns the provider accounts. By default only the owner can sign in. In public mode every verified user can execute their own tasks. Members and admins share spending limits. See [team access](deploy.md#team-access) for grant and organization settings. Inject that owner's `COMPUTER_API_KEY`, `RUN_CLOUD_API_KEY` and/or `LIM_API_KEY` on the server. Use Doppler for this personal service. Keep the CLI, agent and workers free of provider credentials. Install [Limrun](limrun.md) on the server for Apple and Android work. Keep the coordinator running until cleanup completes. One instance owns the SQLite store.

| Route                                            | Provider                               | Actions                                                                                                                                |
| ------------------------------------------------ | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| linux.vm                                         | agent-computer                         | shell, files, screen                                                                                                                   |
| macos.sandbox                                    | limrun                                 | Xcode build, shell, files                                                                                                              |
| ios.simulator (iphone, ipad)                     | limrun                                 | install and launch the marker or Offset, inspect, screen, tap, files, [automation and recording](limrun.md#automate-an-iphone-or-ipad) |
| ios.simulator (watch)                            | limrun                                 | screen and tap only                                                                                                                    |
| android.emulator (phone, tablet, foldable)       | limrun                                 | shell, files, screen, inspect, tap, [typing and recording](limrun.md#automate-an-android-emulator) when supported                      |
| ios.simulator (iphone), android.emulator (phone) | run-cloud                              | [install, inspect, screen, tap, typing](run-cloud.md). No shell, files or agent recording                                              |
| macos.vm                                         | limrun                                 | shell, files, screen, tap                                                                                                              |
| macos.vm                                         | namespace, on the person's own account | shell, files, screen, tap, typing, recording, [upload and download](namespace.md)                                                      |

The Limrun adapter also implements Android and Mac installation. Public installs currently run only through the iOS recipe. Windows and physical hardware have no adapter. A request for physical hardware always requires an exact match. The local proof uses a Linux container, a distinct class from a VM.

**Personal accounts.** With `DEVICES_KEYS_SECRET` set, a signed-in person can connect their own [Namespace account](namespace.md). Members may run shell commands there, and only there.

**Costs.** Planning checks configuration only. It does not fetch a binding quote or enforce a dollar budget. Acquiring or resuming a device may incur charges. Agent Computer remains responsible for standard Linux billing. Shared deployments enforce [reservation caps](deploy.md#shared-booking-limits) before each booking. The CLI handoff additionally requires `--allow-charges` for live providers. It requests five minutes per step. The coordinator checks deadlines and sweeps every 15 seconds. An in-flight command can delay cleanup. Agent Computer enforces its own deadline, and Limrun receives a hard timeout. Inspect provider billing for actual charges.

## Operation sequence

1. Create a task with `task_create` and a stable key. Plan with `device_plan`. Supply the exact OS, kind, optional [model](limrun.md#choose-a-model) and required capabilities.
2. Call `device_acquire` with that target, task, key and minutes (1–15). Use the returned lease in `device_act`. To write the demo source use `{"type":"marker","word":"Calandria"}`. Other actions are exec, write, read, screen, inspect and tap.
3. Publish `task_checkpoint` with the task and lease, `include:["main.swift"]`, `ifRevision:0` and `next:"build-ios"`. Release the lease with `device_release`. Wait for `released`.
4. Call `task_resume` with the task, a fresh step key, minutes and `ifRevision:1`. The Mac builds a standalone arm64 simulator zip. Release it. Resume revision 2 on a separate simulator with another key. The service checks an accessibility label and saves a frame. Release and check `task_status`. Use `artifact_read` with the task, revision 3 and name `screen` for the base64 frame.
5. For general file handoffs use `next:"files"`. Resume with `destination` containing os, kind and optional model. The service writes and reads back each file. Checkpoints accept up to ten named UTF-8 source files of 80 KiB each. See [the schemas](../src/schema.ts) for extensions and action fields. The build recipe accepts only the exact standalone marker or the [two approved Offset files](offset.md).

## Recovery and storage

- Retry creation with the same owner and key. Acquire and resume keys are scoped to a task. A changed request conflicts. A busy writer returns BUSY. Inspect status after a disconnect. Ordinary shell, write and tap calls are not automatically retried. Check their effect before repeating them.
- The service records a private allocation key and commits pending state before sending create. A failed lookup is unbooked. An existing-machine conflict is terminal and never triggers destroy. A lost response triggers lookup by context or label. Uncertain allocations stay in cleanup and block new leases on that task. Do not create a replacement task to bypass cleanup. If no receipt is available, reconcile with provider inventory and billing. No automatic switch occurs.
- A changed provider key blocks old actions and cleanup, even for a rotation in the same account. Drain leases before rotating keys or changing owners. Restore the old binding to finish cleanup. An interrupted restore is cleaned up on startup. Use a new step key only after a confirmed release. A successful restore and its receipt commit together.
- The private data directory defaults to `.devices` and can be set with `DEVICES_DATA`. Keep it on a durable local disk outside workers and source control. Mode and issuer separate databases. Rows are scoped by owner and task. Task metadata and SHA-256-checked blobs commit in one transaction. The local database is not encrypted by this application. Use an encrypted disk. Checkpoints and frames are retained until the operator removes the data. Use synthetic data only. Pattern checks cannot identify every secret. The fixture loses its in-memory devices when stopped. Release a stale fixture lease and resume the saved revision.
- The service is single-process. No automatic billing reconciliation, hosted storage, high availability, personal-device enrollment or agent delegation is included. Keep it private.

## Add an adapter

Implement [Provider](../src/provider.ts), register the constructor in [startup](../src/start.ts) and configure `DEVICES_ROUTES` as a JSON object, for example `{"linux.vm":"agent-computer","ios.simulator":"limrun"}`. A configured route fails closed. Otherwise the [device planner](routing.md) compares eligible offers by estimated total cost. Each live adapter supplies a stable credential fingerprint, calls dispatch immediately before creation, returns a private handle, and verifies deletion in the original account. Use the shared [adapter tests](../test/providers.test.ts) with a stubbed transport. Callers do not need vendor SDKs or provider-specific commands.

## Native proof without cloud bookings

On an Apple silicon Mac with Xcode and a running Docker daemon containing the ubuntu:24.04 image, run `pnpm native Calandria`. This test starts a network-disabled container, saves main.swift, removes and verifies the container, reopens SQLite and builds using the same script as Limrun. The command prints the app path. Install it through the T3 Device panel and inspect the accessibility tree. The local Mac is a build process on the host, with no VM isolation.

On December 13, 2026, both [Jacaranda](proof/jacaranda.png) and [Calandria](proof/calandria.png) appeared on the local iPhone 18 Pro simulator running iOS 27.2. The [recording](proof/marker.mp4) shows the two builds. The local run used Xcode 27.2. That run did not use a cloud booking or physical phone. [Offset](offset.md) separately exercised the live cloud handoff and checked provider release.
