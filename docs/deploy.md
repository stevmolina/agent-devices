# Shiply Cloud

Use the Streamable HTTP server at `https://devices.mcpbox.dev/mcp`. Sign in with
your own WorkOS account. The hosted service uses real provider adapters.
[Planning](routing.md) estimates cost without creating a device. Verified users can run their own tasks in public mode. Paid runs require
enabled bookings and available shared budget. The [local service](service.md)
still defaults to loopback with simulated devices.

```sh
export DEVICES_URL=https://devices.mcpbox.dev
pnpm smoke
pnpm devices device_plan '{"os":"linux","kind":"vm","capabilities":["files"]}'
```

Both commands use browser authorization unless the caller supplies a short-lived
`DEVICES_TOKEN` in memory. Never put a provider credential in a client.

## Team access

The live server defaults to the provider owner's WorkOS subject in
`DEVICES_OWNER`. Keep credentials, webhook URLs and address lists in private
runtime settings. Change permissions by redeploying. Never share an account.

- `DEVICES_PUBLIC_ACCESS=1` gives every verified WorkOS user member access
  without individual approval. There is no per-user request or saved-task limit.
  The shared store stops accepting new non-admin tasks at 10,000 tasks.
  Reads and retries of the same key still work. There is no automatic deletion.
- With public access off, `DEVICES_TEAM_EMAILS` allows planning, task creation
  and status only. `DEVICES_EXECUTOR_EMAILS` grants member access only when the
  signed `org_id` matches `DEVICES_EXECUTOR_ORG_ID` exactly. An unset organization
  matches only unscoped sign-ins. Use exact addresses, never wildcards.
- In both modes, tasks are private to the signed-in subject and organization.
  Members can book one device at a time across their tasks. They can stage
  small text files, act, checkpoint, resume, read results and release. They
  cannot use shell commands, URL installs, the inbox or owner connections.
  Never stage sensitive data. File screening cannot identify every secret.
  Reconnect after a change. Call `task_status` on your own task and follow
  `access` and `nextStep`. At revision zero with `next: "files"`,
  call `device_plan` for the same task. Confirm the reservation cost before
  calling `device_acquire`. New member bookings via `device_acquire` or
  `task_resume` require an approved `maxCents`. Write files with `device_act`
  and call `task_checkpoint` with `ifRevision: 0`.
  Reuse a booking key on a lost response. Always call `device_release`
  and check for `released`. The coordinator sweeps expired leases even after
  removal from the list. Server logs contain hashed identifiers and outcomes.
- `DEVICES_ADMIN_EMAILS` grants the full MCP and CLI toolset to exact addresses.
  Admins can use the configured provider accounts when spending is enabled.
  They cannot read one another's tasks, billing credentials or private files.
  In public mode, include the owner address too. All sign-ins require a signed
  token for this service. Every public request requires matching WorkOS
  UserInfo with a verified email, including for the owner.

## Personal accounts

Set `DEVICES_KEYS_SECRET` (`openssl rand -base64 32`) to let each person connect their own [Namespace account](namespace.md). Their stored keys go in `/data/connections.sqlite`. Back it up with the other databases.

## Linked apps

With `STUDIO_ORIGIN` set on a live server, people can [link an app](pokebots.md) and approve it in Studio. The app calls `/link/*` on the coordinator itself, so the UI proxy does not forward it. The links go in `/data/links.sqlite`, which holds hashes of the tokens only. Back it up with the other databases.

Members cannot use a shell on shared devices. On their own connected Mac they can, and they can upload and download files. Team users and Studio viewers reach only their own Mac.

## Shared booking limits

With public access, member execution or admin emails configured, set `DEVICES_ALLOW_BOOKINGS=1`
only after approval and provide `DEVICES_SPENDING_WEBHOOK` from the private
Doppler project. Use a dedicated T3 webhook for Steven. Keep the spending
database at `/data/spending.sqlite` on the same persistent volume and back it
up with the tasks. Never remove it to retry a failed deployment.
`/data/routing.sqlite` only helps [ranking](routing.md#history). It is safe to lose.
After a rollback, an older server answers a repeated booking key with the first
lease. If that booking moved provider, read the final lease from `task_status`.

The server reserves USD cents before the provider create call. All members, admins and
providers share **$10 per UTC day and $20 per UTC calendar month**. Limits
apply to bookings started in each period. Each attempt counts at full estimated
cost even if the provider times out or the device is released early. Retrying
the same operation key cannot book a second device. A refused request needs a
new key when funds are available. Cleanup never requires spare budget.

| Target                             | Reservation                                                                                                                   |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Agent Computer standard Linux      | $0.25 for the 55-minute provider deadline at the [E2B compute rate](https://e2b.dev/pricing) for 2 vCPU and 8 GiB, rounded up |
| Limrun iOS simulator or Xcode      | $0.12 × (requested minutes + 1) × 3                                                                                           |
| Limrun Android emulator            | $0.06 × (requested minutes + 1) × 3                                                                                           |
| Run Cloud iPhone or Android        | $0.02 × (requested minutes + 1), rounded up ([list price](run-cloud.md#price))                                                |
| InstaBox Linux or Android          | $0.10, or the price of the booking plus 300 seconds if higher ([list price](routing.md#prices-and-spending))                  |
| Limrun macOS VM                    | $0.24 × (requested minutes + 1) × 3                                                                                           |
| Unpriced route on a shared account | Blocked before creation                                                                                                       |

[Limrun trial overage](https://limrun.com/pricing) covers the highest listed
standard rates. Allow one rounding minute and up to three create attempts
including the two automatic SDK retries. Only scoped instances with a
[hard timeout](https://docs.limrun.com/reference/instances) are supported.
Recheck rates, limits and retry behavior before changing a plan, CLI or SDK.
These caps cover reservations through this deployment. Provider invoices can
differ because of pricing changes, credits, taxes, storage, subscriptions or
use elsewhere. No provider billing settings change.

The MCP and CLI report shared reservations to admins. The server queues
private alerts at 50% and 80% and the first denial per day or month. Delivery
retries every 30 seconds until T3 accepts the notice. T3 reads the latest
aggregate alert on OVH. The private T3 client needs SSH access to OVH.
No account details, user emails, task data or provider keys go in the notice.

### Paid devices for the owner only

Set `DEVICES_OWNER_PAID=1` when one person pays. Then:

- Only `DEVICES_OWNER` can plan or book a shared paid device. Everyone else gets
  `PAID_DEVICES_RESTRICTED`, admins and included Pokebots accounts too.
  Personal accounts stay open to them. The free Linux browsers stay open to the
  people who could already use them: the owner, the admins and included accounts.
- The owner starts with the shared limits as their own limits, so agents of the
  owner book inside them with no approval for each device. A limit that the
  owner saved in Studio, even 0, always wins.

Add `DEVICES_NO_LIMIT=1` to remove the shared daily and monthly limits. It needs
`DEVICES_OWNER_PAID=1`, so only the owner can spend. The owner then starts with no
limit of their own, and an empty field in Studio means the same. The ledger still
records each booking, one booking still ends after 15 minutes, and the stop button
still works. Use the billing limits of the providers as the last guard.

With bookings on, set `SHIPLY_SESSION_SOCKET` and `SHIPLY_TUNNEL_BLOCK`
explicitly. The host fallback for the free browsers works only while bookings
are off.

## Spending rules for each person

Shiply keeps them in `policy.sqlite` in the data folder (mode 0600). Amounts are US cents, days and months are UTC.

- Every person starts with a daily and monthly limit of 0 in each organization and in their personal sign-in. They change it in Studio, Connections, Spending. Approvals and usage follow the same sign-in scope.
- A paid booking through `device_start` or a linked app needs the shared switches on, and either a one-use approval or the person's own limits, both above 0. An approval lasts 10 minutes, covers one booking and may pass the limit. Only a linked app with the `spend` scope can create it (`POST /api/v1/spend/approve`). No MCP tool can.
- The older calls (`device_acquire`, `task_resume`, `task_run` with `maxCents`, without a linked app) work as before for a person who never saved a limit, including on their own connected Mac when shared bookings are off. A saved limit, even 0, applies to them too.
- This covers every provider that is not free, including InstaBox and a person's own connected account. The amount is reserved before the create call and returned only when nothing was created.
- To stop every new booking, an admin or the owner uses the stop button in Studio, or set `DEVICES_EMERGENCY_STOP=1` and redeploy. The variable cannot be undone from Studio. Release, status and replays keep working.
- `DEVICES_ZERO_COST=1` or `DEVICES_ALLOW_BOOKINGS=0` stops new paid bookings through linked apps and `device_start`. Free devices stay open.

## Deploy on OVH

1. Check `pnpm install --frozen-lockfile` and `pnpm check` on the release.
   Use the private GitHub repo in Dokploy, root Dockerfile, automatic deploys off.
   Build from the reviewed main revision. Set the non-secret build argument
   `REVISION` to its full Git SHA. Docker example below. Compare the checkout
   on OVH to that SHA before accepting the deployment.
2. Use the dedicated agent-devices application, one replica, 512 MiB, update
   **and rollback** order stop-first, parallelism one. Keep the named local volume
   `agent-devices-data` mounted at `/data` on this node. A new volume inherits
   UID 1000 and mode 0700 from the image. Never run two coordinators against
   the same store. SQLite takes an exclusive lock. Use synthetic task data,
   protect disk and backups, and remember the database itself is unencrypted.
3. Point the DNS-only A record at OVH. Dokploy Traefik terminates TLS with
   Let's Encrypt and forwards the original Host and Authorization to port 8080
   on the internal network. Do not publish a host port. In WorkOS Connect add
   only the exact resource above. Keep the default, existing indicators and
   registration settings. Verify the owner using the same issuer.
4. Set runtime `DEVICES_LIVE=1`, `DEVICES_URL=https://devices.mcpbox.dev` and
   `DEVICES_ALLOW_BOOKINGS=0`. The image sets `DEVICES_BIND=0.0.0.0` and
   `DEVICES_DATA=/data`. Inject `WORKOS_ISSUER`, `DEVICES_OWNER`,
   `COMPUTER_API_KEY` and `LIM_API_KEY` from agent-devices/prd in Doppler
   into Dokploy runtime settings. Add `INSTABOX_API_KEY` the same way to turn
   on [InstaBox](instabox.md). Add the approved access settings above. Use an in-memory transfer to
   `application.saveEnvironment` with createEnvFile false. Disable shell tracing.
   Never include credentials in build arguments, Docker context, logs or Git.
   The image pins the Node digest and installs Limrun from its own lockfile.
5. Deploy manually and verify health, discovery and a 401 with a Bearer
   challenge for anonymous MCP. Run both signed-in commands above. For provider
   reachability check only the Computer machine list and Limrun identity or
   inventory from the container. Suppress response bodies. Save a synthetic
   task via task_create, restart the single replica and read it via task_status.
   A successful plan alone proves neither capacity nor execution.

```sh
docker build --build-arg REVISION="$(git rev-parse HEAD)" -t agent-devices:check .
curl -fsS https://devices.mcpbox.dev/healthz
curl -fsS https://devices.mcpbox.dev/.well-known/oauth-protected-resource/mcp
curl -si -X POST https://devices.mcpbox.dev/mcp
```

## Deploy the UI

The Shiply site at `https://shiply.mcpbox.dev` is a second Dokploy application,
`shiply-ui`, on the same OVH host. It builds `Dockerfile.ui` and deploys by
itself on every push to main. It holds no data or secrets, so releasing or
rolling it back never restarts the coordinator.

nginx serves the compiled `studio/preview` files and forwards `/studio-api/*`
and `/auth/callback` to `https://devices.mcpbox.dev`. The rules live in
`deploy/ui`. The coordinator above still deploys manually, so release it first
when a UI change needs a new API.

## Roll back

Keep the previous source revision and its matching runtime settings. Before
upgrades, drain leases, stop the app and take a protected snapshot of the whole
volume. Leave the volume attached. Use Dokploy to rebuild the last verified
revision (a release branch at that commit works), set the matching REVISION
and keep bookings disabled. Restore the snapshot only if needed for schema
compatibility, with the app stopped and newer data preserved separately.
Recheck the revision, owner access and saved task. On first deployment stop
the app if verification fails. Do not delete the volume.

Only enable `DEVICES_ALLOW_BOOKINGS=1` with separate spending approval.
It permits billable requests. Disabling new bookings does not cancel existing
leases. Keep cleanup running and confirm releases before rotating account keys.

## Private Linux QA on a single Linux host

Build the pinned [synthetic worker](qa-linux.md) with the matching revision. Keep both the fixture server and the Docker API off the public network. The production web image needs neither Docker access nor a host shell. The host service accepts a Unix socket and executes one fixed command in a fresh container per run. It allows one job at a time on this host. Check the service user, Docker group and UID 1000 against the host and image before installing the supplied systemd units.

```sh
sudo install -m 0644 deploy/shiply-qa.socket deploy/shiply-qa@.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now shiply-qa.socket
```

Mount only /run/shiply-qa read-only at the same path in the coordinator. Set SHIPLY_QA_SOCKET=/run/shiply-qa/job.sock, DEVICES_ZERO_COST=1, DEVICES_ALLOW_BOOKINGS=0 and SHIPLY_QA_BETA=1. The hosted beta admits only the configured owner. Keep the existing Studio origin, WorkOS settings, data volume and one stop-first replica. Use the same mount and variables on redeploy. Verify an anonymous 401, then start the fixed demo, watch two profiles and verify replay after the worker exits. The 24-hour access window starts with admission. For rollback, disable SHIPLY_QA_BETA, drain the worker, remove the socket mount and stop the socket unit. Keep bookings disabled.
