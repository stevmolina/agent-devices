# Leased Linux browsers

Shiply can open an interactive browser on its own Linux host. It starts with the
synthetic Huerta Humboldt app unless the caller supplies an HTTP or HTTPS URL.
Chromium, Firefox and WebKit run on Linux. Pixel, iPhone and compact are
browser profiles with touch and smaller viewports.

The verified owner and administrators can start sessions. Two workers can run
at a time on the host. A lease is limited to 15 minutes. Its worker ends on
release, after the lease deadline with a short grace period, or when it loses
its connection to the coordinator. Release also saves the recording under the
task owner's Studio workspace when Studio is configured. Each saved replay is
private to the signed-in person and organization. When the storage quota runs
out, Shiply can evict that person's oldest lease replays to make room.

## Install

1. Use the reviewed coordinator revision on the Linux host. Prepare the pinned
   fixture and dependencies as in [Linux QA](qa-linux.md). Run
   `bash scripts/build-qa.sh` to build the shared worker image locally. The
   image contains the fixture, Playwright and FFmpeg.
2. Verify that UID 1000 matches the coordinator process and that the host's
   Docker operator account and group match the supplied units. Install and start
   the socket.

   ```sh
   sudo install -m 0644 deploy/shiply-session.socket deploy/shiply-session@.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now shiply-session.socket
   ```

3. Mount `/run/shiply-qa` read-only at the same path in the coordinator. Set
   `SHIPLY_SESSION_SOCKET=/run/shiply-qa/session.sock`. Keep the coordinator's
   existing Studio, WorkOS and persistent volume settings. Set
   `SHIPLY_TUNNEL_BLOCK` to a comma-separated list of any additional names and
   public addresses that reach this host or its services. Include addresses
   behind load balancers or NAT that the coordinator cannot see on its own.
   The coordinator already includes its local interfaces, API origin and Studio
   origin.
4. As the owner, start a Huerta browser, tap through a booking, release it and
   check the matching task and replay. Check that a second authorized person
   cannot read that replay. Verify that excess concurrent sessions are refused.

Docker starts each worker without a network or host volumes, as an unprivileged
user with a read-only filesystem and a bounded temporary filesystem. For
external pages the worker sends TCP requests over the socket. The coordinator
resolves names, checks every returned address and dials a checked public address
only on port 80 or 443. The tunnel limits idle connections, concurrent
connections and transfer size. The synthetic fixture loads directly from
loopback inside the worker. The coordinator does not need the Docker socket.

## Keep the socket configured across redeploys

For a live owner deployment with `DEVICES_ZERO_COST=1` and `DEVICES_ALLOW_BOOKINGS=0`,
the host can opt in by creating `/run/shiply-qa/session-block.txt` next to
`session.sock`. Use a comma-separated list of the host's public IPv4 and IPv6
addresses, including any public addresses that forward to this host. The file
must contain at least one valid IP address. Keep the existing read-only mount.
When `SHIPLY_SESSION_SOCKET` is absent, Shiply uses the socket and adds the file's
IPs to any `SHIPLY_TUNNEL_BLOCK` entries. Because `/run` is temporary, arrange
for the host to recreate the file after reboot.

## Roll back

Release active Linux leases and confirm their replays. Set
`SHIPLY_SESSION_SOCKET=0` in the coordinator configuration and redeploy.
Remove the host opt-in file to keep the fallback off across future redeploys. Stop
`shiply-session.socket` after the workers have finished. The QA socket and
stored recordings can stay in place.

## Test locally

With the prepared fixture, all three Playwright engines, FFmpeg and ffprobe,
run the targeted tests in order. The real-browser test uses a local worker
process and a test site. Verify the container and socket on the Linux host
before enabling the provider.

```sh
pnpm exec tsc --noEmit
pnpm exec tsx --test --test-concurrency=1 test/linux-browser.test.ts test/tunnel.test.ts test/linux-browser-real.test.ts
```
