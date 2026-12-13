# Offset

[Open the browser preview](../studio/Offset.html) from a checkout in a browser. It is one self-contained file. It has no network dependencies and books nothing.

1. Select **Swell** and type a word. Drag the print up to increase the bend and right to widen the movement.
2. Try **Echo** or **Twist**. Tap **Save**, change the style and use **Gallery** to reopen the saved version.
3. Pause on a frame and choose **Export** for a 1600 × 2000 PNG. Reduced motion starts with a still print.

The preview stores prints in this browser where local storage is available. The [SwiftUI app](../studio/Offset.swift) keeps its own gallery on the simulator. The gallery goes away when the simulator is released. Export before leaving. The private service checkpoint saves the starting word and code, not later changes to the gallery.

## Run the native recipe

Use a configured private [Shiply service](service.md). The default fixture simulates the entire sequence, including the image. Run the following on the remote coordinator or an authenticated remote client.

```sh
pnpm devices studio Marea offset-first
```

For a live test, first verify the owner, provider balances and spending approval. Configure Agent Computer and Limrun on the coordinator as described in [service setup](service.md#connect-providers). In the owner's Limrun console, watch for the newly created simulator. Use an account with no other active iOS sessions to avoid confusing them.

```sh
pnpm devices studio Marea offset-live-1 --allow-charges --try
```

The CLI requests five minutes per worker. After the word is verified, `--try` waits up to two minutes within the existing simulator lease. Press Enter to finish sooner. Without that option the service captures a frame and the CLI requests release immediately. No viewer credential is printed. Never put provider keys on a client. A timeout bounds time, not dollars. Leave the coordinator running for cleanup and check all three release receipts. Retry a disconnect with the same key. A completed key returns the receipt without opening a second session.

## Private server launch

The [one-shot coordinator](../scripts/offset.ts) runs on the owner’s SSH server. It opens no network port and uses a separate private store. Use a private OS account, Node 24, the Limrun CLI and `pnpm build`. Inject the same owner, issuer and provider credentials as the service, only into this server process. Run under a supervisor that survives laptop disconnects. Keep the hosted endpoint locked.

```sh
DEVICES_LIVE=1 DEVICES_ALLOW_BOOKINGS=1 node dist/scripts/offset.js Lumbre demo01 --allow-charges
```

A fresh key can incur charges. The owner can interact through the Limrun console during the two-minute preview. Tap **Export** before it ends. The latest frame goes to the app’s Documents folder. The coordinator tries to copy it to a private `prints/<owner-digest>/<run-key>.png` under its issuer directory before release. A missing export still triggers release. A repeated completed key returns without starting any machines. This is a helper for a trusted server operator. Never expose it as a command endpoint.

The optional [Linux launcher](../scripts/offset) uses the owner’s Doppler configuration, GNU tail, flock and vps-dev-run. Install it at `~/.local/bin/offset` with mode 0700. Set `OFFSET_HOME` to the private checkout if it differs from the script default. Replace `private-server` with your SSH alias. Open the Limrun console first, then run the first command. When the simulator appears, tap **Export** on a frame you like. Wait for the saved message before running the second command. The second command disables bookings and streams only the saved PNG.

```sh
ssh private-server '~/.local/bin/offset Marea try1 --allow-charges'
ssh private-server '~/.local/bin/offset --png try1' > Marea.png
```

The hosted MCP and REST paths use WorkOS as before. An authenticated caller can request `device_act` with `action:{"type":"poster-png"}` during the verified Offset lease. It can only read the fixed PNG from that app. The CLI's regular `--try` does not copy files to your computer.

## How the word travels

```mermaid
flowchart LR
  A[Linux writes two files] --> B[Private checkpoint]
  B --> C[Confirm Linux release]
  C --> D[Cloud Xcode builds and releases]
  D --> E[iOS simulator verifies and releases]
```

Through MCP or REST follow the [operation sequence](service.md#operation-sequence), with these changes.

- On the Linux lease call `device_act` with `action` set to `{"type":"studio","word":"Marea"}`. The seed accepts 1–24 ASCII letters.
- Pass `include:["Offset.swift","Seed.swift"]` and `next:"build-ios"` to `task_checkpoint`. The service accepts only its own template and the exact generated declaration. Keep the same coordinator version until the build finishes.
- After Linux release, resume revision 1. The sandbox compiles the SwiftUI entry point and seed together, signs Offset.app and returns Offset.zip. Release the sandbox before resuming revision 2.
- During simulator restore the service looks for the accessibility label `Poster Marea` and saves the screen as revision 3. A button called Save cannot prove a poster named Save appeared. Use `artifact_read` with the task, revision 3 and name `screen` for the frame. Release the simulator even if a subsequent interaction fails.

## Live proof · December 13, 2026

The coordinator ran on a Linux server. A fresh Agent Computer VM changed Swell to Bruma. The hash of Seed.swift on Linux matched the private SQLite checkpoint. After verified destruction, a new coordinator process opened the same database. Limrun Xcode 27.2 built the arm64 app. After release, another process opened the signed archive on a separate Limrun iOS simulator.

The simulator showed Bruma. The recording follows a change to Marea, a drag, Echo, Save, Twist, Gallery, reopen, pause and export. A relaunch also recovered the saved Echo print. The film and walkthrough stay private outside Git.

<img alt="Bruma at launch on the cloud iPhone simulator" width="205" src="proof/offset-first.jpg"> <img alt="Marea saved with Echo" width="205" src="proof/offset-echo.jpg"> <img alt="The saved version in Gallery" width="205" src="proof/offset-library.jpg"> <img alt="The same print reopened after an app relaunch" width="205" src="proof/offset-persisted.jpg">

The first share sheet produced a PNG but its temporary file could not be retrieved from the simulator. The final build writes Documents/Offset.png. A separate Lumbre run returned a 1600 × 2000 PNG matching the paused Twist frame.

<img alt="Native Lumbre export, scaled for display" width="260" src="proof/offset-print.jpg">

All three Linux VMs, three Xcode sandboxes and three simulators returned verified release receipts. Repeating a completed run key created no new bookings. Limrun reported 19 credits and $0 across the three runs. Agent Computer reported exempt usage. The underlying Linux invoice was unavailable. Future runs may cost money.

The remote tests cover real file commands with a mocked Agent Computer transport, SQLite recovery, private export access, source rejection, authenticated MCP to CLI replay, fixed Xcode staging and interrupted preview cleanup. The screenshots above are from the live simulator. The [browser editor](proof/offset-editor.png) and [browser gallery](proof/offset-gallery.png) run independently.
