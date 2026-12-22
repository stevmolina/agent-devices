# Shiply for linked apps

Shiply is the device backend. A linked app such as Pokebots is a native client of it. Studio, the API and MCP use the same dispatcher, the same tasks and leases, the same budget and the same replays. This page is the contract between them.

## Rules

1. A person sees only their own tasks, leases, hosts, links and replays. The key is `scopedSubject(sub, org)`. Nothing is shared with other people in this version.
2. Nothing costs money by default. The default spending limit is zero and the default credit use is zero.
3. A free device never needs a spending approval. A paid device always needs one approval by a person, and the approval names the highest cost.
4. An agent can ask for a paid device. It can never approve one. MCP never lists an approval tool.
5. A browser with a phone-sized window is a Linux browser. It is never named or counted as an iPhone or Android device.
6. The server switches `DEVICES_ZERO_COST=1` and `DEVICES_ALLOW_BOOKINGS=0` stop every paid provider. They do not stop free devices. `DEVICES_EMERGENCY_STOP=1`, or the stop button of an admin in Studio, stops every new booking. Release always works.

## Link an app

The shape follows the OAuth device authorization grant (RFC 8628) and token revocation (RFC 7009). The person signs in to Studio with WorkOS and approves. The app never sees that sign-in.

| Call                              | Body                                          | Answer                                                                                        |
| --------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `POST /link/device_authorization` | `{client:{app, name, instance}, scopes}`      | `{device_code, user_code, verification_uri, verification_uri_complete, expires_in, interval}` |
| `POST /link/token`                | `{grant_type:"device_code", device_code}`     | tokens, or 400 with `authorization_pending`, `slow_down`, `access_denied`, `expired_token`    |
| `POST /link/token`                | `{grant_type:"refresh_token", refresh_token}` | tokens, or 400 with `invalid_grant`                                                           |
| `POST /link/revoke`               | `{token}`                                     | 200 always                                                                                    |

Tokens: `{access_token, refresh_token, token_type:"Bearer", expires_in, scope, link:{id, name, email}}`. An access token starts with `shl_` and lives 1 hour. A refresh token starts with `shr_`, lives 90 days from its last use and changes on each use. The previous refresh token stays valid for 60 seconds, for a lost answer. A later reuse revokes the link. The store keeps hashes only.

Scopes: `devices` (list, start, act, stop), `replays` (read), `control` (take control of a live device), `spend` (approve one booking), `host` (offer the devices of this computer).

`verification_uri_complete` is `https://shiply.mcpbox.dev/dashboard?link=CODE#connections`. The page shows the app name, the computer name, the scopes and the code, and asks the person to compare the code. Studio lists the links and can remove each one. A removed link fails on the next call with 401 `LINK_REVOKED`. An expired access token fails with 401 `TOKEN_EXPIRED`.

Every call checks the person again at WorkOS (user exists, email verified, organization membership active), with a cache of at most 60 seconds.

## Shared operations

`POST /api/v1/<operation>` and MCP. These come in addition to the operations in [service](service.md), which do not change.

### `device_list {}`

```json
{
  "devices": [
    {
      "id": "linux:chromium",
      "name": "Linux browser",
      "where": "linux",
      "os": "linux",
      "kind": "container",
      "model": null,
      "browser": "chromium",
      "provider": "shiply-linux",
      "host": null,
      "availability": "available",
      "note": null,
      "free": true,
      "estimatedCents": 0,
      "maxCents": 0,
      "capabilities": ["screen", "tap", "input"]
    }
  ],
  "connections": [
    {
      "provider": "namespace",
      "name": "Namespace",
      "state": "missing",
      "message": "...",
      "action": "connect",
      "url": "..."
    }
  ],
  "policy": {
    "stopped": false,
    "paid": false,
    "dailyLimitCents": 0,
    "monthlyLimitCents": 0,
    "spentTodayCents": 0,
    "spentMonthCents": 0
  }
}
```

- `id`: `linux:<browser>`, `host:<hostId>:<deviceId>` or `cloud:<provider>:<os>.<kind>[.<model>]`. It is stable. One physical device has one id.
- `where`: `linux` (the self-hosted Linux runner), `host` (a linked computer) or `cloud`.
- `availability`: `available`, `busy`, `offline`, `off` (switched off by the operator or by a limit) or `disconnected` (the provider needs a connection). `note` says why in one short sentence.
- `connections[].state`: `connected`, `missing`, `expired`, `off` or `unreachable`. Never a key, an account id or a raw provider message.

### `device_route {goal, platform?, device?, minutes?}`

Reads the goal and answers what it needs, without booking.

- `platform`: `web`, `ios`, `ipados`, `watchos`, `android`, `macos` or `linux`. It wins over the goal text.
- `device`: an id from `device_list`. It wins over the ranking, never over the capability check.
- Answer: `{needs:{platforms, native, why}, stages:[{platform, native, why}], choice, alternatives, reason, approval}`.
- `choice` and `alternatives[]` are devices as in `device_list`, plus `quoteId`. `reason` is one short sentence for a person, such as `Free Linux browser. The goal needs a web page only.`
- `approval` is null, or `{estimatedCents, maxCents, provider, minutes}` when the choice costs money or credits.

Stages run cheap checks first: web on Linux before native. A goal that asks for native only has native stages only.

### `device_start {goal, key, platform?, device?, browser?, open?, minutes?, approval?}`

Creates the task, picks the device and books it. The same `key` never books twice.

- `open`: `{"app":"huerta"}` (the test app, the default for a Linux browser) or `{"url":"https://..."}`.
- Answer: `{state:"ready", session, reason, attempts}`, or `{state:"approval_required", approval, choice, reason}`, or `{state:"unavailable", reason, action?}`.
- When a device fails to start for a reason that is not the app, the next eligible device is tried, at most 3 attempts in total, and never a dearer class than approved. An unclear result (a timeout after the create call) is never retried. It goes to cleanup.

### `device_next {task, key, outcome}`

`outcome` is `passed`, `app_defect` or `infrastructure`. `passed` starts the next stage. `app_defect` stops: no other device is booked, and the answer says so. `infrastructure` tries the same stage on another eligible device, at most twice. The current lease is released first.

### `session_list {limit?}` and `session_get {task, lease}`

```json
{
  "task": "uuid",
  "lease": "uuid",
  "goal": "...",
  "device": {
    "id": "linux:chromium",
    "name": "Linux browser",
    "where": "linux",
    "os": "linux",
    "kind": "container",
    "model": null,
    "browser": "chromium",
    "host": null
  },
  "state": "ready",
  "reason": "Free Linux browser. ...",
  "startedAt": 0,
  "until": 0,
  "endedAt": null,
  "free": true,
  "estimatedCents": 0,
  "maxCents": 0,
  "actualCents": 0,
  "capabilities": ["screen", "tap", "input"],
  "control": "agent",
  "replay": { "state": "recording", "id": null, "mime": null },
  "endReason": null,
  "viewerUrl": "https://shiply.mcpbox.dev/..."
}
```

- `state`: `starting`, `ready`, `stopping`, `ended`, `failed`.
- `control`: `agent`, `you` (this link holds it) or `person` (another viewer holds it).
- `replay.state`: `recording`, `saving`, `ready`, `none`.
- `endReason`: `released`, `idle`, `expired`, `failed`, `cancelled` or null.

## For the app only, never MCP tools

| Call                                   | Scope   | Use                                                                                                                   |
| -------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/session/frame?task&lease` | devices | The newest frame, JPEG or PNG. 204 when there is none yet. `ETag` and 304. Reading a frame never counts as activity.  |
| `POST /api/v1/session/control`         | control | `{task, lease, holder, op:"take"                                                                                      | "beat"    | "resume"}`or`{..., op:"input", action}`. `holder`is a UUID per view. Control ends 12 seconds after the last`beat`. The agent is then paused until `resume`, or for 60 seconds.                      |
| `GET /api/v1/replays/:id`              | replays | Video of one own lease. Supports `Range`.                                                                             |
| `POST /api/v1/spend/approve`           | spend   | `{goal, device, minutes, quoteId, maxCents}` gives `{approval, expiresAt}`. One use, 10 minutes, bound to that quote. |
| `GET /api/v1/events?since=N`           | devices | Server-sent events: `{seq, type:"session"                                                                             | "devices" | "policy", task?, lease?}`. An event says what changed, never the data. `since`replays missed events. When the gap is too old the stream sends`{type:"reset"}` and the client reads the lists again. |
| `POST /api/v1/host/poll`               | host    | Below.                                                                                                                |
| `POST /api/v1/host/replay?task&lease`  | host    | MP4 of a lease on this host, at most 32 MB.                                                                           |

Limits and the stop button are in Studio only.

## Devices of a linked computer

A Pokebots host with the `host` scope offers its own booted simulators. It calls `host/poll` again and again. Shiply never calls the computer.

- Request: `{host:{id, name}, devices:[{id, name, os, kind, model, osVersion, capabilities}], replies:[{id, ok, data?, error?}]}`. `host.id` is a UUID that the computer makes once. A frame reply carries base64 JPEG.
- Answer, after at most 20 seconds: `{commands:[{id, device, lease, action, deadline}], leases:[{lease, task, device, until}], epoch}`.
- `action` is `{type:"start"}`, `{type:"stop"}`, `{type:"screen"}`, or an input action of `device_act`.
- A host is offline 45 seconds after its last poll. Its lease then shows `offline`, and ends after 90 seconds. A host that comes back gets `stop` for a lease that ended meanwhile.
- A new link for the same host can replace its previous link after that link is revoked or expires. The replacement starts with no commands or leases from the previous link.
- The host keeps the last word: it can refuse a device that a local person uses, and it answers `busy`.
- These devices are free and belong to the person of the link. Another person never sees that the host exists.

## The free Linux browser

Provider `shiply-linux` leases one browser in a fresh container with no network, no host files and no credentials. A page outside the container goes through a tunnel to the coordinator, which opens public addresses only, on ports 80 and 443. Private, loopback, link-local and tailnet addresses are refused after DNS, and the connection uses the checked address.

The container records the browser. On release Shiply saves the video with the task and the lease, and Studio and the app show the same replay. Two sessions can run at once. The owner and the admins of the server can use it.
