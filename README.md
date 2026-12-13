# Agent Devices

Give an agent the computer or phone it needs for the next step. Let it keep working when that device goes away. Give the owner control over which accounts it can still use.

**December 13, 2026** · Private service with WorkOS, Streamable HTTP MCP, a CLI and a durable task store. Agent Computer and Limrun adapters are implemented. Cloud bookings are off by default.

## View existing sessions

Run `DEVICES_URL=https://devices.mcpbox.dev pnpm devices view "$DEVICES_VIEW_LINKS"` to open a private viewer for your own active leases. See [session bindings and pull request checks](docs/viewer.md). Viewing never starts or extends a reservation.

## Compare screen sizes

Run `pnpm dev` and open [Studio](http://localhost:3000) or [QA](http://localhost:3000/qa). For a compiled local build, run `pnpm build` followed by `pnpm studio`. Both servers bind to loopback. Studio uses native browser modules and requires an HTTP server.

Choose among seven browser profiles. Your selection and theme stay in this browser. The demo shop mirrors actions between screens. Embedded sites run independently and may restrict framing. The QA dashboard accepts local JSON and video files. Studio does not book devices or expose the private session endpoints.

## Studio workspace

Open [Dashboard](http://localhost:3000/dashboard) to create a browser-local profile. Its password unlocks encrypted project storage in this browser. Sessions use a tab-scoped key for up to eight hours. Signing out locks the current tab. Clearing site data deletes these projects. There is no password recovery, email verification, remote account or team sync. Use test data only.

The dashboard manages browser profiles, saved configurations, QA imports and local limits. API keys are scoped to the browser usage function. Webhook deliveries require an explicit action and a receiver with CORS support. Members is a contact directory. Cost reports use imported numbers only. Use the authenticated CLI for private devices.

## Try Offset

[Open the private browser preview](studio/Offset.html) from your checkout. Type a word, bend it, save a print and export a PNG. [Run the SwiftUI handoff](docs/offset.md) through the CLI or MCP. The browser preview works independently of the native build. [See the cloud iPhone screenshots](docs/offset.md#live-proof--december-13-2026).

## Quick start

Use Node 24.14+ and pnpm 12. After installation the demo and tests work offline.

```sh
pnpm install --frozen-lockfile
pnpm demo Calandria
pnpm demo Jacaranda --keep-access
pnpm check
```

Run `pnpm start`, then `pnpm devices handoff Calandria first-run` in a second terminal for the WorkOS-authenticated service with simulated devices. [Setup, provider switches and recovery](docs/service.md) · [Native simulator recording](docs/proof/marker.mp4)

## The first demonstration

A judge picks a word. The agent edits a native app on Linux, saves the change and loses that computer. The owner revokes access to a test inbox. A cloud Mac picks up the same task, builds the app and opens it in an iOS simulator. The word appears. A fresh inbox read fails. Repeat with access retained to show that the inbox still works.

Start with Agent Computer for Linux and Limrun for Xcode and mobile simulation. Test portability with Run Cloud. Use a separate physical-device trial for hardware-dependent apps. Compare Daytona for Windows once access and cost are confirmed.

## Start here

| Question | Document |
| --- | --- |
| Who owns infrastructure, QA and UX? | [Team responsibilities and handoffs](docs/ownership.md) · [Release checks](docs/product-spec.md) |
| Who else does this, and what would prove the idea useful? | [Competitors and comparisons](docs/market.md) |
| Which provider can actually run the task, at what cost? | [Device options, limitations and price examples](docs/providers.md) |
| How do agent accounts, personal WhatsApp, numbers and passwords work? | [Access and identity](docs/access.md) |
| Which parts have we built or measured before? | [Prior code, sessions and SHIP BA](docs/prior-work.md) |
| What should we build first? | [MCP and CLI design, recovery and live test plan](docs/architecture.md) |

## Original dependency-free example

Use Node.js 22 or later. No packages, login or cloud spending are needed.

```sh
node examples/handoff.mjs Huerta
node examples/handoff.mjs Palermo --keep-access
node --test examples/handoff.test.mjs
```

The first child process turns the word into a small file payload and exits. The parent keeps the bytes, task ID and checksum in memory. A second child checks the saved bytes and recovers the word. The parent models an inbox with a revocable grant. In the first run the second read returns `DENIED` with one upstream call. In the control it returns `OK` with two.

This tests the handoff contract across local processes. Both processes run on the same host. The coordinator is volatile, the mailbox is simulated and there is no operating-system isolation, native build, live cloud booking or external message. Use only synthetic input.

## Research conventions

Keep supplier claims, earlier measurements and fresh live results separate. Record the exact device class and plan. A visible iPhone screen does not establish physical hardware, Store access or a phone number. Keep private messages, keys, login state, recordings and signed URLs out of Git.
