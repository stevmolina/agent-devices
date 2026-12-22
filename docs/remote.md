# Watch a session and take control

## Linux QA in Studio

In the signed-in dashboard, open **Watch live** on an active Linux QA run. The profiles are browser sessions on Linux. Taking control requires editing access, and one tab can control a profile at a time. Select **Take control** to pause the automated sequence for that profile. Use single taps in the visible page and select **Resume agent** to return control. The other profiles can continue in parallel.

The controlling tab renews its hold every eight seconds. After 30 seconds without renewal, the sequence resumes automatically. Leaving the view requests release immediately. A dropped connection falls back to the timeout. A tap uses the current frame dimensions. The run's time limit still applies while a profile is paused.

Live frames use the private Studio session. When the run ends, use its saved replay. See [viewer access](viewer.md#linux-qa-in-studio).

## Existing Limrun sessions

Use the CLI from the same revision as the coordinator. Use only a dedicated test desktop or phone with isolated data. A viewer can see the entire display and can record what it sees. Do not use a personal desktop, signed-in accounts, passwords or notifications.

Set up the [authenticated service](deploy.md) and [Limrun adapter](limrun.md). Use a ready macOS VM with a display or Android phone/tablet emulator with screen access. The Xcode sandbox has no interactive desktop. This feature never books a machine to view it. Shared spending rules still block unpriced full Mac bookings.

Use the task owner's account. Replace both example identifiers with the current task and lease receipts. Use mac for a Mac, pixel or galaxy for an Android phone, tab for a tablet. Use one task per display.

```sh
pnpm devices view '{"mac":{"task":"TASK_UUID","lease":"LEASE_UUID","role":"control"}}'
```

Open the private loopback link. Do not forward the link or the CLI port. The CLI keeps WorkOS credentials out of the browser. Each binding defaults to watch. Explicit watch overrides a legacy touch setting. On these devices legacy touch requests control but still requires takeover. The configured service owner can control their own task. Other administrators can watch their own sessions. Free users cannot open streams. Agent API permissions are independent of viewer permissions.

- Select **Take control** to pause new agent actions. If an action is already running, wait for it to finish and retry. This cannot suspend software already running inside the device. Only one tab can hold control.
- Click or tap, hold or drag, scroll and type with the canvas focused. Use simple English text and navigation keys. Multi-touch and clipboard transfer are unsupported. Android runner text accepts letters, digits, spaces and ._@+-. Escape sends Android Back.
- **Resume agent** invalidates that control grant. Closing the tab leaves the pause in place. Reopen, take control, then resume. A missing heartbeat invalidates the session within 12 seconds. The pause survives coordinator restarts. Release and expiry end access.
- **Record** captures only the device canvas, without audio. Stop and select **Replay**. The latest clip lives in memory in this tab, including after disconnect. Reloading discards it. No public recording URL or server upload. Use a current Chromium browser with canvas capture, MediaRecorder and WebRTC.
- Disconnect stops viewing. Release the lease separately with device_release and verify released. A private release closes the device connection and leaves the device powered on and its data intact.

The [Limrun embed guide](https://docs.limrun.com/docs/macos/create-and-embed) and [instance reference](https://docs.limrun.com/docs/reference/instances) describe RemoteControl. Its stream credential permits input. A user retaining it could keep controlling the device after handoff. This viewer therefore uses the existing authenticated Limrun CLI for screenshots and actions. It requests a frame 500 ms after decoding the previous one. Latency depends on the CLI. This is a slower live view than the private video path. No stream URL, instance token or API key goes to the viewer.

## Private equipment

Use a separate, owner-only coordinator with a new data directory and private HTTPS origin on the customer's network. Follow the [service setup](service.md) with DEVICES_LIVE=1, DEVICES_OWNER, WORKOS_ISSUER, DEVICES_URL and DEVICES_DATA. Enable private bookings with DEVICES_ALLOW_BOOKINGS=1. Leave public access, team/admin lists and all cloud provider keys unset. Restrict ingress to the VPN. Use a private LAN or VPN with directly routable UDP between runner and viewer. Block non-private media traffic at the firewall. The runner initiates HTTPS polling and uses direct encrypted WebRTC media. It opens no HTTP server and configures no public STUN or TURN service. If direct connectivity fails, there is no cloud fallback.

Generate one independent high-entropy secret per device in a secret manager. Inject RUNNER_TOKEN on that device only. On the coordinator set DEVICES_PRIVATE_RUNNERS to a JSON object mapping device names to the lowercase SHA-256 hex of the exact token bytes, without a newline. Supported names are macos.physical, android.physical and android.emulator. One runner per name. For example, compute the digest locally with the token already injected.

```sh
node -e 'console.log(require("node:crypto").createHash("sha256").update(process.env.RUNNER_TOKEN).digest("hex"))'
```

Example configuration shape, with a placeholder hash.

```json
{ "android.emulator": "REPLACE_WITH_64_LOWERCASE_HEX_DIGITS" }
```

On the dedicated Mac allow Accessibility and Screen Recording for the runner process. Use one unlocked test display. For Android install adb, authorize the test device over USB or launch a local emulator, and pin ANDROID_SERIAL to its exact adb identifier. The runner checks device state and the Android emulator property. Never point it at a personal phone. Use Python 3.12 and synchronized clocks. Run from the checkout root with the private HTTPS origin, RUNNER_TOKEN and optional ANDROID_SERIAL already injected.

```sh
uv venv --python 3.12
uv pip install -r runner/requirements.txt
export DEVICE=android.emulator
export VIEWER_NETWORK=192.168.10.0/24
export TEST_DISPLAY=isolated
.venv/bin/python runner/main.py
```

Replace the example network with the private subnet shared by both peers. Set DEVICE to the enrolled name. On the client, sign in to that coordinator and request only the private route.

```sh
pnpm devices task_create '{"goal":"Test Settings","key":"settings-1"}'
pnpm devices device_acquire '{"task":"TASK_UUID","key":"screen-1","expectedProvider":"private","os":"android","kind":"emulator","capabilities":["screen","input","tap"],"minutes":5}'
pnpm devices view '{"pixel":{"task":"TASK_UUID","lease":"LEASE_UUID","role":"control"}}'
pnpm devices device_release '{"task":"TASK_UUID","lease":"LEASE_UUID"}'
```

Use physical for a Mac or USB Android device. The device must be online before booking. The coordinator authorizes the offer against the current owner, device and lease. The runner accepts a human action only when the server dispatches it and the matching one-use ticket arrived over that peer's data channel. Expired tickets cannot be replayed. A runner that loses coordinator contact closes peers after five seconds. Reconnect the same runner for pending release cleanup. Drain all leases before changing enrollment keys. Stop the runner and remove its enrollment after release to revoke access.

## Reproduce the integration check

Install the Node and Python dependencies and Playwright Chromium with FFmpeg. Set VIEWER_NETWORK to the machine's private interface subnet. With ANDROID_SERIAL unset, run `pnpm exec tsx scripts/check-remote.ts` for generated test frames over real WebRTC. For Android, use a freshly created emulator named ViewerDisposable, set ANDROID_SERIAL and TEST_DISPLAY=isolated, and run the same check. It uses a loopback test identity and generated runner secret, opens Settings, verifies exclusive control, plays back a recording, releases the lease and writes test evidence under artifacts. Shut down the disposable emulator afterwards.
