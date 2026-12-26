# Included devices for Pokebots

This is an opt-in service for one Shiply coordinator with its existing persistent task volume. A normal Shiply account, a personal Namespace key and linked hosts stay separate. There is no checkout or user payment.

## Web-only rollout

1. Verify the isolated session worker, tunnel restrictions and replay on the real host. Test a synthetic page, take control, return control, release and play the private replay. A socket or a catalog entry alone does not verify the worker.
2. Keep the existing global spend switches unchanged. Install only the Ed25519 public key (SPKI PEM) as POKEBOTS_PUBLIC_KEY on the live coordinator. Its counterpart belongs only to the official Pokebots auth service in POKEBOTS_SHIPLY_INCLUDED_PRIVATE_KEY (PKCS8 PEM). Never give the private key to an app, a self-host or a bot.
3. Deploy the issuer and the updated Pokebots host and clients. Exchange a one-use proof at POST /link/included with JSON field proof. The issuer is https://api.pokebots.xyz and the audience is shiply:included. Shiply accepts only a verified free account with the devices, control and replays scope. The proof expires in at most 60 seconds. The returned bearer expires in five minutes. It cannot grant spend approval or register a host.
4. Verify a second server cannot see the first server's tasks, control or replay. It must see the same allowance. Check the original personal link separately.
5. To pause, set stopped in POKEBOTS_LIMITS and restart the coordinator. Keep the public key for cleanup. The operator stop also blocks new bookings. Drain leases before removing provider credentials. Keep the task database on rollback. Do not fork it across replicas or change the issuer directory.

## Limits

POKEBOTS_LIMITS is an optional strict JSON object. Defaults below are provider costs in US cents and calendar periods in UTC.

```json
{
  "monthlyCents": 50,
  "starts": 3,
  "maxMinutes": 5,
  "active": 1,
  "globalStarts": 60,
  "globalMonthlyStarts": 600,
  "globalDailyCents": 0,
  "globalMonthlyCents": 0,
  "stopped": false,
  "contracts": {},
  "futureMonthlyCents": 1700
}
```

One device per verified account across workspaces. The active setting also limits the whole included pool, so it leaves one of the two default browser slots for other work. Each provider attempt consumes one daily start, including failures and free browsers. At most two attempts per rolling minute. Task creation is limited to 24 per account and 240 in total per rolling day. The existing idle timer defaults to three minutes. The shorter of the idle timer and the lease deadline wins. The worker has an independent shutdown timer. The future ceiling is inactive and adjustable for fees.

The task and the cost hold commit in one SQLite transaction before provisioning. All starts, retries, guided tasks, resumes and direct requests use this path. A failed preflight with no device frees the cost. A request with uncertain cleanup holds the slot for the existing sweep. A confirmed release closes the slot. With finalUsage explicitly set, a verified final cost can replace the hold. Missing or partial cost data keeps the full reservation. The separate existing operator budget remains conservative and never refunds. The usage response shows remainingCents, remainingStarts, resetAt and dailyResetAt in epoch milliseconds and maxMinutes.

## Native activation is separate

No native provider is approved by default. Keep zero cost on during web rollout. A paid route needs the existing budget, alerts, explicit shared booking authorization, nonzero included ceilings, an installed adapter and a valid server price. It also needs a customer-use contract in the operator configuration. Each contract is keyed by provider/os/kind with customerUse true, an expiry validUntil in epoch milliseconds, and maxCents, the provider-guaranteed all-in ceiling for that session including startup, retries, rounding, traffic and teardown. Only bookings whose server reservation covers the guarantee are eligible. If no such bound exists, omit the contract. Do not set finalUsage unless the usage API is authoritative for the entire bill.

- instabox/android/container requires a [customer key](https://instabox.sh/pricing) and enforceable traffic and disk bounds. The five-minute reservation floor is 10 cents, within the trial. Only name it for compatible x86_64 apps without Google Play. Its compute usage alone is insufficient for finalUsage.
- limrun/android/emulator, limrun/ios/simulator and limrun/macos/vm require [written customer permission](https://limrun.com/terms) and hard cost bounds. At the repository rates the five-minute holds are 108, 216 and 432 cents respectively. A three-minute Android run holds 72 cents. Set the trial and shared ceilings accordingly only after authorization. No final charge feed is assumed.
- Namespace stays personal. A phone-sized browser is never a native device.

## Verification

Run pnpm exec tsx --test test/included.test.ts. Set PB_SMOKE_DIR to an existing empty proof directory on a Linux test host with Chromium and ffmpeg to include the real browser worker. The test uses a local synthetic site, an ephemeral signer and an isolated database. Native tests use fixtures only.
