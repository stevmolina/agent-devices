# Who owns what in Shiply

13 December 2026 · Working split for SHIP BA

Infrastructure provides a working device. QA decides whether the app works. Fede owns all UX and UI changes. Request design adjustments in the [team room](https://rooms.mcpbox.dev/r/r_ej1pn3o55l).

Use the [product specification](product-spec.md) for release checks and evidence. The responsibilities below include planned work.

| Area             | Infrastructure (Steven)                                                                                                                                         | QA platform teammate                                                                               | App experience (Fede)                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Start a run      | Connect providers through one MCP and CLI. Check access, budget and availability. Book a clean session and release it on completion, failure or timeout.        | Define cases, test data, expected results and required targets. Run the same steps on each target. | Device picker, setup, reusable workflows and cost confirmation       |
| Watch live       | Provide a private, expiring stream for each authorized session. Separate viewing from control.                                                                  | Identify the current case and step on each device.                                                 | Live viewer, device grid and controls                                |
| Review a failure | Capture and store recordings outside the device. Return protected playback links after release.                                                                 | Compare actual and expected results. Link failures to timestamps, reproduce bugs and rerun fixes.  | Report dashboard, playback, side-by-side comparison and retry button |
| Sign in          | Authenticate teammates with WorkOS. Enforce account grants, isolation and revocation. Plan 1Password for app logins and WorkOS Pipes for supported API actions. | Verify allowed and denied test cases without collecting secrets.                                   | Account connections, team permissions and usage settings             |
| Recover          | Coordinate with Gio on saving work, restoring the same revision and rechecking permissions. Keep credentials out of saved state and recordings.                 | Interrupt the run and check for lost work or duplicate actions.                                    | Show what resumed, what failed and when someone must intervene.      |

## First handoff to test

1. Steven exposes a budget-limited booking for an approved teammate, a live stream and a recording tied to the run. Label actual hardware, simulators and emulators separately.
2. QA adds two units to the cart, reloads and compares quantity and total across two clean targets. Mark unavailable targets incomplete.
3. Fede shows the live run and opens the recording at the failed step after the devices are released.

## Current limits

Team members can plan and manage their own tasks. The owner can grant admin access with a shared booking budget. Bookings default to off. The existing [Offset demo](offset.md) uses the provider console for live viewing. Shared viewing, automatic app login and full replay still need end-to-end proof.
