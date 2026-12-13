# Offset

[Open the browser preview](../studio/Offset.html) from a checkout in a browser. It is one self-contained file. It has no network dependencies and books nothing.

1. Select **Swell** and type a word. Drag the print up to increase the bend and right to widen the movement.
2. Try **Echo** or **Twist**. Tap **Save**, change the style and use **Gallery** to reopen the saved version.
3. Pause on a frame and choose **Export** for a 1600 × 2000 PNG. Reduced motion starts with a still print.

The preview stores prints in this browser where local storage is available. The [SwiftUI app](../studio/Offset.swift) keeps its own gallery on the simulator. It goes away when the simulator is released. Export before leaving. The private service checkpoint saves the starting word and code, not later changes to the gallery.

## Run the native recipe

Use a configured private [Agent Devices service](service.md). The default fixture simulates the entire sequence, including the image. Run the following on the remote coordinator or an authenticated remote client.

```sh
pnpm devices studio Marea offset-first
```

For a live test, first verify the owner, provider balances and spending approval. Configure Agent Computer and Limrun on the coordinator as described in [service setup](service.md#connect-providers). In the owner's Limrun console, watch for the newly created simulator. Use an account with no other active iOS sessions to avoid confusing them.

```sh
pnpm devices studio Marea offset-live-1 --allow-charges --try
```

The CLI requests five minutes per worker. After the word is verified, `--try` waits up to two minutes within the existing simulator lease. Press Enter to finish sooner. Without that option the service captures a frame and the CLI requests release immediately. No viewer credential is printed. Never put provider keys on a client. A timeout bounds time, not dollars. Leave the coordinator running for cleanup and check all three release receipts. Retry a disconnect with the same key. A completed key returns the receipt without opening a second session.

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

## Evidence and limits

The remote Linux test suite exercises the source file transfers with real shell commands and a mocked Agent Computer transport. It covers private SQLite recovery, source rejection, authenticated MCP to CLI replay, fixed Xcode staging and release on interrupted preview. The test adapters simulate cloud providers. The browser recording and PNG demonstrate the separate HTML preview. They do not establish cloud compilation, simulator behavior, live cleanup or billing.

The browser preview after saving and the gallery after reloading show the same Echo print.

<img alt="Marea saved in the browser preview editor" width="260" src="proof/offset-editor.png"> <img alt="Marea in the browser gallery after reload" width="260" src="proof/offset-gallery.png">
