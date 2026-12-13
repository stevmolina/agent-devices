# Agent Devices Cloud

Use the Streamable HTTP server at `https://devices.mcpbox.dev/mcp`. Sign in with
your own approved WorkOS account. The hosted service uses real provider adapters.
Planning checks the configured routes only. Bookings and resumes are locked
on this deployment, including through the CLI. The [local service](service.md)
still defaults to loopback with simulated devices.

```sh
export DEVICES_URL=https://devices.mcpbox.dev
pnpm smoke
pnpm devices device_plan '{"os":"linux","kind":"vm","capabilities":["files"]}'
```

Both commands use browser authorization unless the caller supplies a short-lived
`DEVICES_TOKEN` in memory. Never put a provider credential in a client.

## Team access

Keep `DEVICES_OWNER` set to the provider account owner's WorkOS subject.
For team access, set `DEVICES_TEAM_EMAILS` in the private runtime settings to
a comma-separated list of exact addresses. Keep the list out of Git and build
arguments. Redeploy after edits. Removing the list restores owner-only access.

Team members connect to the same MCP URL using their own WorkOS sign-in.
On every team request the server checks the signed access token and asks the
configured issuer for UserInfo. The subject must match and the email must be
verified and listed. Matching ignores case. Aliases require separate entries.
Failed lookups deny access. No invitation or admin key is needed.

Team members can plan targets, create tasks and check their own task status
through MCP or the CLI. Tasks belong to the WorkOS subject, so reassigning an
email address does not transfer tasks. Even when the owner enables bookings,
team members cannot use provider accounts or book devices.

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
   `DEVICES_DATA=/data`. Inject only `WORKOS_ISSUER`, `DEVICES_OWNER`,
   `COMPUTER_API_KEY` and `LIM_API_KEY` from agent-devices/prd in Doppler
   into Dokploy runtime settings. Use an in-memory transfer to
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
