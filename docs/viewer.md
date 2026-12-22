# View private sessions

## Linux QA in Studio

Start a run in the Linux QA panel and select **Watch live** to see its active browser profiles in the dashboard. The link opens the same run after Studio sign-in. It works for the account and organization that started the run. Opening it does not reserve resources or extend the run.

Each screen shows its own Linux browser profile and receives JPEG frames. A phone-shaped screen is a web viewport. When the run ends, open the saved video and screenshots from the same run. Studio grants access for 24 hours from the start. Use the revoke action to end access to the viewer and its replay sooner.

See [Linux QA controls](remote.md#linux-qa-in-studio) and [local setup](qa-linux.md#beta-de-studio--20-de-diciembre-de-2026).

## Hosted tasks

Open the agent's `viewerUrl` or [Live devices](https://shiply.mcpbox.dev/dashboard#live). A task link selects the task, including its current lease and saved recordings. A run link selects a single Linux QA execution. IDs locate data only. WorkOS checks the account and organization on every request. To sign out or remove someone's access use Studio or the identity provider.

When enabled the coordinator owner can call `qa_humboldt` with `{"changes":["web/home.ts"],"iosBuildReady":false}`. This starts only the pinned synthetic demo. It returns a run ID and a private URL. Linux QA uses two slots. Focus opens one browser and All profiles returns to the grid. Profiles waiting for a slot have no live image.

Other tasks use periodic screen requests on compatible active leases with screen access. Android emulators, iOS simulators and desktop VMs require an actual adapter with the advertised capability. A launch button or a frame alone does not establish availability. Private LAN equipment still uses the dedicated local path. Use **Take control** on the owner's capable session to pause new actions, then **Resume agent**. A lost native connection drops control after 12 seconds and leaves the agent paused until explicit recovery. Release or lease expiry ends live access. Existing saved native recordings follow the workspace's private retention policy, separate from the 24-hour Linux run.

## Optional local CLI

Use the CLI on your own workstation with the same authorized account as the active tasks. Set DEVICES_VIEW_LINKS to a JSON object using task and lease UUIDs from the latest receipts. A separate task is needed for each active screen. The following values are placeholders.

```sh
export DEVICES_URL=https://devices.mcpbox.dev
export DEVICES_VIEW_LINKS='{"iphone":{"task":"TASK_UUID","lease":"LEASE_UUID"},"thinkpad":{"task":"OTHER_TASK_UUID","lease":"OTHER_LEASE_UUID"}}'
pnpm devices view "$DEVICES_VIEW_LINKS"
```

Open the private loopback URL printed in the terminal. Treat it as a temporary key. WorkOS authentication stays in the CLI. Close the viewer with Ctrl+C. The existing lease owner remains responsible for release. Screen polling uses device actions and can contend with another action on that task. The authorized account must have device_act access.

| Frame         | Required session                                  |
| ------------- | ------------------------------------------------- |
| mac           | macOS VM with a display                           |
| thinkpad      | Linux VM with screen access                       |
| dell          | Windows VM if provisioned by a compatible adapter |
| iphone, se    | iOS iPhone simulator                              |
| ipad          | iOS iPad simulator                                |
| galaxy, pixel | Android phone emulator                            |
| tab           | Android tablet emulator                           |

Frames are visual labels. The backend reports a device family, without guaranteeing a particular retail model. Each visible screen requests a fresh PNG or JPEG three seconds after the last response. The viewer checks the latest lease, expiry, OS, model, kind and capabilities. A changed lease requires a new link. A missing or invalid frame never displays the sample store. Local fixture frames are text and will be rejected.

The default is read-only. To enable single taps on a capable lease, add a touch array to its binding, for example "touch":[393,852]. Use the provider's actual tap coordinate dimensions in the current orientation. Restart with updated dimensions after rotation. Letterboxing is excluded. For Mac and Android, follow the [interactive viewer guide](remote.md). These frames now use explicit takeover, keyboard, gestures and private replay. The three-second refresh above describes the other frames.

## Optional local dashboard connection

Build the latest CLI with `pnpm install --frozen-lockfile` and `pnpm build`. Run the viewer command above on the computer where you open the dashboard. The terminal prints a separate read-only dashboard code. In [Live devices](https://shiply.mcpbox.dev/dashboard#live), expand **Local CLI viewer and browser previews** and select the local connection, paste the code and allow local network access if your browser requests it. You can also use Studio on localhost port 3000. Keep the code private. Stop the CLI to revoke it.

The dashboard asks the loopback viewer directly for the linked screens. The code stays in memory for the current project in this tab. Refreshing, signing out, disconnecting or switching projects clears it. Polling pauses when you leave the section or hide the tab. Disconnecting does not release devices. Each remote screen is a snapshot refreshed about every three seconds. Browser previews are separate interactive frames of the open local sandboxes and reload on entering the section. They do not represent remote leases.

## Pull requests

The Device viewer workflow builds and runs the offline integration suite on open, update, reopen and ready for review. No cloud secrets are required for these tests.

For a real screen check on same-repository, non-draft PRs, configure a protected GitHub environment named device-viewer with required reviewers. Use environment secrets DEVICES_VIEW_LINKS and a short-lived DEVICES_TOKEN for the authorized task owner. Never use provider keys. Set the repository variable CHECK_DEVICE_SESSIONS to true. Review workflow changes before approving the environment. Keep the credentials and bindings current for each check. The environment is shared, so enable this only for the intended test sessions.

The live job uses the hosted API directly without checking out PR code. It reads one frame per bound session and checks its image signature. It never logs frames, sends taps, deploys PR code, changes reservations or uploads artifacts. An expired or mismatched session fails the live check. When disabled, the job is skipped. Open the private CLI viewer separately to watch or interact.
