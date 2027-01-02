# Choosing a device

Run a plan first. It reads the catalog and any available capacity signals without reserving money or starting a device.

```sh
pnpm devices device_plan '{"os":"android","kind":"emulator","capabilities":["screen"],"minutes":3,"maxCents":80}'
```

This example requests an Android emulator. With the built-in Limrun rate and enough budget, its estimate is 18 US cents and its conservative reservation is 72 cents. A physical phone is a different target. A null `selected` means nothing qualifies. Read `offers[].reason` for exclusions and `explanation` for ranking and capacity assumptions.

For an approved booking, pass the same target, minutes, strategy, cap and `selected.quoteId` to `device_acquire` with the task and a stable key. Use the same key and original request on a retry. The quote binds the target, credential identity, price terms, duration and any reused lease. A change that invalidates the quote requires a new plan. A quote grants no access. Calls without a quote select at booking time. `task_resume` accepts the same constraints and restores onto a fresh device for its recipe. Plan with the exact capabilities required by that step.

## Preflight summary

`device_plan` also returns `summary`, one concise human-readable string for CLI and MCP. It restates only what the structured fields already show, so read `offers`, `selected` and `decision` for anything exact. Booking behaviour is unchanged.

```text
Preflight: Value (linux vm) for 3 minutes — estimated $0.070 total, $0.070 reservation if booked. Value is the cheapest that fits: about $0.070 for 3 minutes, $0.11 less than Swift (61%). Also eligible but ranked lower: Swift.
```

It always names the selected provider and target, the requested duration (`minutes`, default 5), the estimated total (`estimatedCents`, the whole booking) against the reservation (`reservationCents`, the most held for it), and why that provider was chosen. Eligible providers ranked lower are listed, and excluded ones appear as `Excluded: <provider> — <reason>`.

When nothing qualifies, `selected` and `decision` stay null and the summary starts with `No device matches`, then lists the exclusions. Providers blocked only for price say so plainly:

```text
No device matches for 2 minutes. Excluded: expired — stale price; unknown — unknown price. Price unknown for expired (stale price), unknown (unknown price): a current rate is needed before booking.
```

`Price unknown` therefore covers both missing rates (`unknown price`) and expired ones (`stale price`). A selected offer with no price says `price unknown` instead of a total. Members see the same summary recomputed from their masked offers, so negotiated rates and other tenants' devices never leak into it.

## What can run the task

- The service checks OS, kind, model, capabilities, tenant, route, privacy, availability and reservation limits before ranking. The default models remain iPhone and Android phone. `DEVICES_ROUTES` and `expectedProvider` are hard pins. Conflicting pins fail.
- InstaBox runs Android in a container, not an emulator. It stands in for an `emulator` request only when you say what the app needs, for example `"android":{"nativeAbis":["x86_64"],"playServices":false}`. `nativeAbis` lists the `lib/` folders in the APK. An empty list means no native code. Shiply never guesses these.

| Declared                            | InstaBox container                        |
| ----------------------------------- | ----------------------------------------- |
| nothing                             | No: "app needs not declared"              |
| `x86_64` or empty, no Play services | Yes                                       |
| only ARM or `x86` builds            | No: "app has no build for this processor" |
| Play services needed                | No: "app needs Google Play services"      |

- When a cheaper container is skipped only because nothing was declared, its `explanation` says what to declare. `"android.emulator"` in `DEVICES_ROUTES` still pins emulator requests.
- Providers can report available, unavailable, saturated or unknown capacity. Unknown and saturated block new bookings. Planning and booking first run each provider's free capacity check, for at most 6 seconds. Without a capacity feed, the plan says capacity is unchecked.

## Ranking

- Every offer is priced for the same expected working time. That is `expectedSeconds` (1–900) if you pass it, else the median real use of the last 5 or more finished leases of that OS and kind, else the booked minutes. It never exceeds the booking.
- `expectedCents` is that cost in fractional US cents: fixed charge, plus working, billed startup and billed idle time after minimum and increment. `estimatedCents` and `reservationCents` still cover the whole booking. Quotes include `expectedSeconds` but nothing learned from history.
- `cheapest` (default) puts reliable providers first, then expected cost per successful start, then startup time. The start rate is (successes + 9) / (starts + 10), so a new provider counts as 90%.
- A provider with at least 3 starts in the last day and under half succeeded ranks last. It stays usable.
- A reused lease costs nothing and always comes first.
- `fastest` ranks by startup time, then expected cost. `balanced` adds one cent per 30 seconds of startup to the expected cost times the failure rate (30 seconds and 50% when unmeasured).
- `private-only` confines selection to the caller’s private infrastructure and ranks it like `cheapest`. A matching owner-private target blocks implicit public fallback even when busy. A cloud pin can explicitly choose cloud outside private-only mode. The `private` runner requires `private-only` or an explicit provider pin to start. Supply an owner and an explicit rate. Private devices are hidden from other tenants. A deployment restricted to private runners remains isolated.
- Include `task` in the plan to see whether its current lease can cover the requested time. A compatible ready lease takes priority, with no additional reservation or extension. It must still match the account and task. Active recordings, viewers, pending cleanup and in-flight work prevent reuse. A second key on a reused lease refers to the same device. Release once.
- `minutes` is 1–15, or 1–120 on your own connected [Namespace Mac](namespace.md), and defaults to 5 for planning. It sets the lease deadline from booking start. Optional `idleSeconds` (0–900) adds expected billable idle time to the estimate only. It never extends a lease. Set `DEVICES_IDLE_SECONDS` to 30–900 (default 180) for automatic release. The service sweeps every 15 seconds. Successful actions refresh activity. The sweep skips busy tasks, keeps a Mac whose background command is still running, and protects recordings and live viewers from idle release. The hard deadline still applies. Older leases without activity timestamps use their original deadline until the next successful action.

## Why this provider

`device_plan` returns `decision`, null when nothing qualifies. The lease keeps it, so `device_acquire`, `task_status` and `device_release` show it too.

```json
{
  "provider": "instabox",
  "kind": "new",
  "strategy": "cheapest",
  "summary": "InstaBox is the cheapest that fits: about $0.003 for 5 minutes, $0.016 less than Agent Computer (85%).",
  "expectedCents": 0.2833,
  "reservationCents": 10,
  "basis": { "seconds": 300, "source": "booked" },
  "savings": { "cents": 1.6367, "percent": 85, "versus": "agent-computer" },
  "alternatives": [
    {
      "provider": "agent-computer",
      "kind": "vm",
      "expectedCents": 1.92,
      "reservationCents": 25,
      "reason": null
    }
  ]
}
```

Savings compare with the cheapest other provider that could have run the task. They are negative when a pinned or faster choice costs more. Members get whole cents when a rate is negotiated, and never see reliability, price sources or other people's private devices.

After release, the receipt adds `usedSeconds` (ready to released) and `measuredCents` (that use at the booked rate, not an invoice).

## When a provider refuses

Shiply tries the next provider only when all of this holds:

- You passed no `expectedProvider` and no `quoteId`, and `DEVICES_ROUTES` does not pin the target.
- Nothing can exist: the provider said it created nothing, or it failed before asking to create.
- The next provider bills the same owner. Private stays private and your own account stays yours.

Timeouts, lost replies, failures after create, budget refusals and changed routes never move. `maxCents` covers the sum of every reservation sent to a provider, because the shared ledger keeps a refused one. Each attempt is its own lease. The refused one stays as `unbooked`, the decision lists it in `failedOver`, and the same key returns the final lease. If nothing else fits, you get the first error. `task_run` can move only when you pass `maxCents` and `allowCharges`.

## Free devices and `device_start`

A goal that names no device runs in a free Linux browser, when the server has
one and the caller may use it. "Native app" with no
platform means Android, the cheaper phone. A goal that names Android and iOS
runs Android first. Apple devices run only for a goal that names them.

A provider marked free costs nothing to anyone, such as the self-hosted Linux runner. It is priced 0, ranks before every paid offer, is never metered and needs no `maxCents`. A free device that fails never moves to a paid one. One account holds at most 3 free leases, and they do not count against the one shared lease of a member. A provider can also admit only some people. Others never see, plan or use it.

`device_list`, `device_route`, `device_start` and `device_next` use the ranking above, across kinds of device. `device_start` reuses a ready free lease of the same task first. It tries at most 3 devices, only when nothing was created, and never a dearer one than was chosen or approved. An unclear create is never retried. The goal is read without a model call, in English and Spanish. A browser is never an iPhone or Android device.

The InstaBox Android container only runs x86_64 apps without Google Play. A goal does not say what an app needs, so `device_start` uses the container only when it is named with `device`.

## History

Live servers keep start times, start results and real use in `routing.sqlite` for 30 days. Start success looks at the last 20 starts in one day, so a provider recovers. Startup time is the mean of successful ones among the last 20 in 7 days. Connected personal accounts are left out. The file holds no money or task data and is safe to delete.

## Prices and spending

The service rounds billable seconds up to the billing increment after applying the minimum, adds any fixed charge, then rounds up to whole USD cents. Prices checked December 13, 2026 expire March 13, 2027 UTC.

- InstaBox list price, checked December 22, 2026, expires March 22, 2027 UTC: 4 vCPU at $0.004 plus 8 GiB at $0.00225 an hour, 3.4 cents an hour, billed by the second. Linux starting time is free. Android bills about 20 seconds of boot. The reservation is the booking plus 300 seconds until self-delete, at least 10 cents.
- [Run Cloud](https://run.cloud/pricing) list price, checked January 2, 2027, expires April 2, 2027 UTC: 2 cents a minute for iPhone simulators and Android emulators, billed by the second from create to release.
- [Limrun](https://limrun.com/pricing) trial overage is 12 cents per minute for iOS simulator or active Xcode and 6 for Android emulator. Model whole minutes conservatively. Startup is inside the existing hard timeout. The reservation covers an extra minute and three possible attempts.
- Limrun macOS VM trial estimate as of 2026-12-22. Two one-minute runs in [usage analytics](https://docs.limrun.com/platform/usage-analytics) each used four credits. Android used one per minute. [Overage is per credit](https://docs.limrun.com/billing/billing-accounts), so the estimated rate is 4 × $0.06 = $0.24 per minute. Limrun does not separately list a desktop price.
- [E2B compute](https://e2b.dev/pricing) for 2 vCPUs and 8 GiB is $0.000064 per second. This estimates Agent Computer’s Linux compute only. Its reservation covers the 55-minute deadline with a 25-cent floor.
- Free planning accounts see public estimates only. The authenticated booking path uses configured customer rates and the remaining [shared limits](deploy.md#shared-booking-limits). `maxCents` caps the whole reservation for one booking. It cannot guarantee the final invoice. The shared ledger reserves atomically at dispatch and retains the reservation after release. Shared bookings still require operator approval.

A connected [Namespace account](namespace.md) adds `namespace` macOS VMs for that person only. The estimate is 6 cents per minute and the person pays Namespace. It never counts against the shared limits. The adapter lacks the install action.

Set `DEVICES_RATES` to a JSON object in server runtime settings. Keys use provider/OS/kind and optionally model. A model entry replaces the base entry. Example data only, with expiry in Unix milliseconds.

```json
{
  "private/android/emulator": {
    "source": "Example internal allocation",
    "fixedCents": 1,
    "centsPerMinute": 2,
    "minimumSeconds": 60,
    "incrementSeconds": 15,
    "startupSeconds": 8,
    "billStartup": true,
    "billIdle": true,
    "validUntil": 1804896000000
  }
}
```

Supply a nonsecret source label and at least one price. Zero must be explicit. Missing or expired prices block fresh bookings. Omitted expiry keeps an operator rate in force until replaced. Defaults are no minimum, one-second increments, billed startup and idle time. No known startup duration adds zero to the estimate. Observed startup and start success are kept in [history](#history) per model. A provider can report final cents after verified release. Missing `actualCents` means no invoice data was available. InstaBox returns its metered compute. The other cloud adapters return no final charges.

## Replay locally

```sh
ROUTING_PROOF=1 pnpm exec tsx --test test/routing-mcp.test.ts
```

The test uses the real local HTTP and MCP handlers with synthetic authentication, prices and devices. It needs no cloud credentials.

After a successful switch, read `recovery.summary` on the booking or guided run.
The `refused` list records each provider, the reason switching was safe and
whether the request was sent. A failure before dispatch adds zero to the
reservation total. An unknown amount stays null. The replacement appears in
`tookOver` with its own reservation. These amounts describe reservations,
not final invoices. You can retrieve the record again from task status.
