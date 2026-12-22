# Your own cloud Mac with Namespace

Connect your own [Namespace](https://namespace.so) account to Shiply. Your agents can then book a real macOS VM. They can run commands, copy files, click, type, take screenshots and record.

Namespace bills you, about $0.06 a minute. Shiply's shared budget is not used. Only you can see or use your Macs.

## Connect

1. Sign up at Namespace and [install its command line tool](https://namespace.so/docs/reference/cli/installation).
2. Run `nsc login`, then create a limited key.

```sh
nsc token create --name shiply --expires_in 7d \
  --grant '{"resource_type":"devbox","resource_id":"*","actions":["create","fetch","list","expire","activate"]}' \
  --grant '{"resource_type":"ingress","resource_id":"*","actions":["access"]}' \
  --grant '{"resource_type":"instance","resource_id":"*","actions":["dial_host"]}' \
  --output token
```

The key can start, use and delete devboxes in your workspace. It can do nothing else. It stops working after 7 days.

3. Open Studio, then Connections. Paste all of the output or only the key. Press Connect.

Shiply checks the key with Namespace and stores it encrypted. It never shows it again. Use Replace key when it expires.

## Book and use a Mac

The target is `{"os":"macos","kind":"vm"}`. Over MCP use the same names and JSON as below. With the CLI, set `DEVICES_URL` to your server.

```sh
export DEVICES_URL=https://devices.mcpbox.dev
pnpm devices task_create '{"key":"mac-1","goal":"Try my cloud Mac"}'
# Use the returned task below. Copy quoteId and reservationCents from the plan.
pnpm devices device_plan '{"task":"TASK","os":"macos","kind":"vm","capabilities":["exec","files","screen"],"minutes":10}'
pnpm devices device_acquire '{"task":"TASK","key":"mac-1-book","os":"macos","kind":"vm","capabilities":["exec","files","screen"],"minutes":10,"quoteId":"QUOTE","maxCents":RESERVATION_CENTS}'
pnpm devices device_act '{"task":"TASK","lease":"LEASE","action":{"type":"exec","cmd":"sw_vers"}}'
pnpm devices device_act '{"task":"TASK","lease":"LEASE","action":{"type":"screen"}}'
pnpm devices device_release '{"task":"TASK","lease":"LEASE"}'
```

Always release and check for `released`.

| Action                                                 | Notes                                                   |
| ------------------------------------------------------ | ------------------------------------------------------- |
| `exec`                                                 | Shell command in `~/shiply`. Stops after 3 minutes.     |
| `upload`, `download`                                   | Path is absolute or relative to `~/shiply`.             |
| `write`, `read`                                        | Small text files in `~/shiply`.                         |
| `screen`, `tap`, `drag`, `scroll`, `type`, `press-key` | The screenshot is 1280x800. Coordinates are its pixels. |
| `launch`, `open-url`                                   | Open an app or a link.                                  |
| `record`                                               | Start, then stop to get an MP4.                         |

Over MCP, `screen` returns a picture. REST and the CLI return base64 in JSON.

One Mac runs one action at a time. The Studio live view also takes screenshots. Actions wait up to 20 seconds for their turn. On `BUSY`, wait a few seconds and send the same action again. Do not release.

Run long builds in the background and poll the log.

```sh
nohup xcodebuild -scheme App > build.log 2>&1 &
tail -n 40 build.log
```

## Cancel a key

Disconnect in Studio deletes the stored key from Shiply. It does not cancel the key at Namespace. To cancel it:

```sh
nsc token list -o json
nsc token revoke --token_id <id>
```

Release your Macs before you cancel a key. Shiply cannot delete a Mac with a cancelled key. The Mac then shuts itself down.

## How a Mac stops

- You or your agent release it. Shiply confirms that Namespace no longer has it.
- Shiply checks every 15 seconds for leases that are expired or idle. The idle limit is 3 minutes by default.
- A timer in the server deletes the Mac at the booked time.
- The Mac shuts itself down one minute after the booked time, even if Shiply is gone. A stopped Mac is deleted by Namespace.

## Limits

- One booking lasts 15 minutes at most.
- Your Namespace plan sets how many Macs you can run.
- The Mac is size M with macOS 26.x.
- A command stops after 3 minutes. Output keeps the last 256 KB.
- Upload takes 135 KB per call. Send larger files in pieces with `"append":true`.
- Download takes files up to 32 MiB.
- One transfer has 3 minutes. A 5 MB download can take 30 seconds on a slow link.
- On `TRANSFER_TIMEOUT`, split the file on the Mac with `split -b 4m file part-` and download the parts.
- There is no real notch, battery or microphone. The Mac starts with no logins.

## For the server operator

Set `DEVICES_KEYS_SECRET` to turn connections on. It needs `DEVICES_LIVE=1` and does not work with a private fleet.

```sh
openssl rand -base64 32
```

- Keep it with the other runtime secrets. It encrypts every stored key.
- If you change or lose it, everyone must connect again.
- If you remove it while Macs run, Shiply cannot delete them. Each Mac's own shutdown stops it. Release Macs first.
- Keys are stored in `connections.sqlite` in `DEVICES_DATA`. Back it up with the other databases. Keep the secret out of those backups.
- It works with `DEVICES_ZERO_COST=1` and `DEVICES_ALLOW_BOOKINGS=0`. Those settings guard only the shared accounts.
- The server log records each connect and disconnect with a hashed identifier and an outcome. It never records key text.
