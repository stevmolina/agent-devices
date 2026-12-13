# View existing sessions

Use the CLI on your own workstation with the same authorized account as the active tasks. Set DEVICES_VIEW_LINKS to a JSON object using task and lease UUIDs from the latest receipts. A separate task is needed for each active screen. The following values are placeholders.

```sh
export DEVICES_URL=https://devices.mcpbox.dev
export DEVICES_VIEW_LINKS='{"iphone":{"task":"TASK_UUID","lease":"LEASE_UUID"},"thinkpad":{"task":"OTHER_TASK_UUID","lease":"OTHER_LEASE_UUID"}}'
pnpm devices view "$DEVICES_VIEW_LINKS"
```

Open the private loopback URL printed in the terminal. Treat it as a temporary key. WorkOS authentication stays in the CLI. Close the viewer with Ctrl+C. The existing lease owner remains responsible for release. Screen polling uses device actions and can contend with another action on that task. The authorized account must have device_act access.

| Frame | Required session |
| --- | --- |
| mac | macOS VM with a display |
| thinkpad | Linux VM with screen access |
| dell | Windows VM if provisioned by a compatible adapter |
| iphone, se | iOS iPhone simulator |
| ipad | iOS iPad simulator |
| galaxy, pixel | Android phone emulator |
| tab | Android tablet emulator |

Frames are visual labels. The backend reports a device family, without guaranteeing a particular retail model. Each visible screen requests a fresh PNG or JPEG three seconds after the last response. The viewer checks the latest lease, expiry, OS, model, kind and capabilities. A changed lease requires a new link. A missing or invalid frame never displays the sample store. Local fixture frames are text and will be rejected.

The default is read-only. To enable single taps on a capable lease, add a touch array to its binding, for example "touch":[393,852]. Use the provider's actual tap coordinate dimensions in the current orientation. Restart with updated dimensions after rotation. Letterboxing is excluded. For Mac and Android, follow the [interactive viewer guide](remote.md). These frames now use explicit takeover, keyboard, gestures and private replay. The three-second refresh above describes the other frames.

## Pull requests

The Device viewer workflow builds and runs the offline integration suite on open, update, reopen and ready for review. No cloud secrets are required for these tests.

For a real screen check on same-repository, non-draft PRs, configure a protected GitHub environment named device-viewer with required reviewers. Use environment secrets DEVICES_VIEW_LINKS and a short-lived DEVICES_TOKEN for the authorized task owner. Never use provider keys. Set the repository variable CHECK_DEVICE_SESSIONS to true. Review workflow changes before approving the environment. Keep the credentials and bindings current for each check. The environment is shared, so enable this only for the intended test sessions.

The live job uses the hosted API directly without checking out PR code. It reads one frame per bound session and checks its image signature. It never logs frames, sends taps, deploys PR code, changes reservations or uploads artifacts. An expired or mismatched session fails the live check. When disabled, the job is skipped. Open the private CLI viewer separately to watch or interact.
