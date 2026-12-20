# Studio sign-in and synchronization

The landing page and /qa work anonymously. The dashboard shell has no private data. Its first request loads the workspace or starts hosted AuthKit. The profile menu shows the current role and opens an explicit import from /local. The original encrypted profiles remain usable there. Passwords, keys, secrets, hooks and local member lists stay local. Preview URLs and report contents may be sensitive. Import only authorized data.

## Try locally

Run pnpm install --frozen-lockfile and pnpm build. With the existing tenant's WORKOS_CLIENT_ID, WORKOS_API_KEY and DEVICES_OWNER injected server-side, run node dist/src/studio-local.js. Open http://127.0.0.1:8080 with that exact host. The registered callback is http://127.0.0.1:8080/auth/callback. Optional DEVICES_TEAM_EMAILS permits specific additional test users. The local database is separate from production. Run pnpm exec tsx --test test/studio-sync.test.ts with the repository's Chromium installed for the synthetic two-client test.

## Release in order

1. Confirm the Vercel owner, production repository, revision and compiled dist/studio/preview output. Reconcile any newer design edits with the deployed activity chart and layout included here. Do not register an unverified origin.
2. In the existing WorkOS tenant verify Google and email, and add exactly the confirmed HTTPS origin plus /auth/callback. Keep existing defaults. Sign-out deletes the opaque session and revokes the WorkOS session via the API. It returns to the same site without a provider redirect. Google Pipes and MCP authorization are independent.
3. Follow deploy.md for the single OVH coordinator. Set STUDIO_ORIGIN to the verified HTTPS origin without a trailing slash. Inject WORKOS_CLIENT_ID and WORKOS_API_KEY into that server only. Keep the existing access, issuer, spending controls and persistent volume. Protect the SQLite file and backups as sensitive unencrypted data. The API is disabled without STUDIO_ORIGIN.
4. Release the compiled site with vercel.json using the existing pipeline. Verify same-origin proxy cookies, query forwarding, no caching or logging of callback parameters and private requests, and byte-range playback. Check anonymous QA, two independent sign-ins, role removal, sign-out, and anonymous MCP rejection. Roll back the frontend first and unset STUDIO_ORIGIN to disable the API. Preserve the volume.

## Boundaries

Sessions expire after eight hours or sooner on provider expiry or revocation. Each operation checks the current verified user, active session and applicable organization membership. Data is private per client, organization and user. A viewer can read only. Browser device settings and saved previews sync. This grants no control of a physical device or paid lease. Device choices use last save. Concurrent project edits return a conflict. Reload to see changes. QA imports with a prior report create a new project. Select a results JSON and its MP4 or WebM files together. Limits are 2 MiB of workspace JSON, 32 MiB per clip, 256 MiB of clips per user workspace and 4 GiB total. Interrupted uploads can leave private unlinked clips counting against quota. No automatic deletion.

## Live devices in the signed-in dashboard

The hosted coordinator mounts the live bridge with the same Store and command dispatcher as MCP. Open /dashboard#live. Studio rechecks WorkOS membership, scopes the task list by account and organization, and requires the current tab binding. The configured owner needs execution privileges and an exclusive grant to tap or type. Booking also requires the coordinator's booking and spending checks. Review the five-minute maximum reservation and confirm before launch. Only “released” confirms destruction. Pending cleanup remains visible and the coordinator retries it.

Watch polls the device screen while visible. Select **Take control** before tapping, then **Resume agent**. Typing and native recording depend on installed Limrun commands. The private viewer's exclusive control blocks Studio input. This page uses authenticated frames, not a WebRTC connection. Native MP4 capture is limited to 64 MiB, browser capture to 32 MiB. Save before expiry. Stopping a recording through Studio stores it privately for replay on another signed-in browser. A browser recording needs the tab to stay open through upload. QA reports sync after import. External recordings and QA files are not discovered on disk.

For a zero-cost local exercise run `pnpm exec tsx scripts/studio-fixture.ts` with ffmpeg installed and open http://127.0.0.1:8186/try. Only synthetic identities, sample frames and an existing sample video are used. Never expose this test server. Restarting clears it. Real hosted access requires the verified deployment and callback described above. The standalone 8080 AuthKit demo has no coordinator.

With Studio enabled, a successful native recording stop through MCP, REST or a guided task also saves the MP4 for that same verified account and organization. This includes recordings made outside the browser. The transient command result is preserved if storage is full or fails. Studio does not turn a recording into a QA verdict. Only imported QA results appear on the QA board.
