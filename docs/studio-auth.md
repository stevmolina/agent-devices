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
