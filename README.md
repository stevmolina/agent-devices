# Shiply

[Website](https://shiply.mcpbox.dev/) · [Dashboard](https://shiply.mcpbox.dev/dashboard)

**Give your agent one test. See where it breaks across screens.**

**Does cancelling a room give the customer their credits back on both screens?** In the independent Huerta demo, Shiply booked Sala Patio for four people from 15:00 to 16:00, reopened the booking and cancelled it. Both balances went from **9 to 7 to 9**.

[Watch the 12-second side-by-side replay](docs/proof/huerta-qa.mp4) · Synthetic data. No real reservation or payment.

[![After cancellation both screens show a two-credit refund and a balance of nine](docs/proof/huerta-refund.jpg)](docs/proof/huerta-qa.mp4)

The agent registered the app and test case through Shiply’s QA tools over MCP, the protocol that connects an agent to tools. The team replayed the saved case from the command line and reported these results.

| Browser target | Checks passed | Final balance |
| --- | ---: | ---: |
| Desktop Chromium | 8/8 | 9 credits |
| WebKit with an iPhone browser profile | 8/8 | 9 credits |

Both runs tested the web app. The iPhone profile emulates a mobile browser. Native iOS, the iOS simulator and physical phones were outside this test.

```mermaid
flowchart LR
  A[One booking case] --> B[Desktop Chromium]
  A --> C[WebKit iPhone profile]
  B --> D[Confirm and cancel]
  C --> D
  D --> E[Verify both refunds]
```

## 30-second demo

Play the recording above. Pause on the last frame to compare the two balances.

> **Guion para el jurado · borrador**
> Si cancelo una reserva desde el celular, ¿me devuelven los créditos igual que en la compu? Con Shiply le dimos al agente una sola prueba en la demo de Huerta. Reservó Sala Patio para cuatro, de tres a cuatro de la tarde. El saldo bajó de nueve a siete. Al cancelar, tenía que volver a nueve. Ahí lo ven en las dos pantallas. Pasaron los ocho controles en Chromium y los ocho en WebKit con perfil de iPhone. Usamos datos ficticios y dos navegadores.

## Quick start

From the repository root with Node 24.14+ and pnpm 12, start Studio locally. The preview needs internet access and no account or cloud booking.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open [Studio](http://localhost:3000). Compare Huerta Coworking across screen sizes. Open [QA](http://localhost:3000/qa) to explore the **example report**. Its staged recordings illustrate a failure independently of your clicks.

Studio previews the public site. The reservation flow above runs in a separate demo app. The QA example shows a staged checkout failure. Choose **Needs review** and open **Reload cart** to see a $25 cart drop to $12.50.

## Run the PR check locally

With dependencies installed, FFmpeg on PATH and Chromium available
(`pnpm exec playwright install chromium`), run this from the repository root.

```sh
pnpm exec tsx scripts/qa-pilot.ts
```

The check starts a local copy of Vista, adds two prints and removes one.
Both desktop Chromium and an emulated Pixel must show $12.50, $25.00 and
$12.50 in order. No account or device booking is needed. Import the printed
board folder’s JSON and videos together in Studio QA.

On pull requests, download **vista-qa** from the Device viewer workflow
within seven days. For the first five PRs, use the run summaries to compare
time to replay and count setup failures and mismatches unique to one screen.
This checks the sample shop. For a change to another app, give your agent this prompt.

> Identify one user action affected by the diff. Register the app at the
> tested commit with disposable data and save a case with an explicit expected
> result. Follow [QA tools](docs/qa-tools.md) to run `pnpm qa:ui` locally.
> Report each screen’s verdict, the first mismatch and its replay time.
> Repeat the saved run after the fix and compare both recordings.
> If native testing is needed, call `device_plan` and show the provider,
> estimated total, reservation and alternatives. Stop before booking.

## What runs where

| Environment | What you can check |
| --- | --- |
| Studio in your browser | Compare layouts at different sizes. Each profile uses your current browser engine. |
| [Local QA tools](docs/qa-tools.md) | Run saved cases with test data, compare results and inspect recordings. Browser emulation changes browser settings. An Android emulator runs a virtual Android system. |
| Private cloud service | With providers enabled, hand work from Linux to Xcode and run a native app in an iOS simulator. Cloud bookings are off by default and can cost money. |
| Planned hardware checks | Physical phones require separate testing for hardware features. A simulator screenshot proves only the simulator run. |

## A native handoff you can inspect

In the December 13 Offset run, a Linux worker changed the starting word to **Bruma**. After that machine was released, Xcode built the saved revision. A separate cloud iOS simulator opened it with Bruma intact. The team then saved **Marea** and reopened it after relaunch.

<img src="docs/proof/offset-first.jpg" width="205" alt="Bruma at first launch in the iOS simulator"> <img src="docs/proof/offset-echo.jpg" width="205" alt="Marea in the Echo style"> <img src="docs/proof/offset-persisted.jpg" width="205" alt="Marea recovered after relaunch">

## View existing sessions

Run `DEVICES_URL=https://devices.mcpbox.dev pnpm devices view "$DEVICES_VIEW_LINKS"` to open a private viewer for your own active leases. See [session bindings and pull request checks](docs/viewer.md). Viewing never starts or extends a reservation.

## Compare screen sizes

For a compiled local build, run `pnpm build` followed by `pnpm studio`. Both servers bind to loopback. Studio uses native browser modules and requires an HTTP server.

Choose among seven browser profiles. Your selection and theme stay in this browser. Embedded sites run independently and may restrict framing. The QA dashboard accepts local JSON and video files. Studio does not book devices or expose the private session endpoints.

## Studio workspace

Open [Dashboard](http://localhost:3000/dashboard) to create a browser-local profile. Its password unlocks encrypted project storage in this browser. Sessions use a tab-scoped key for up to eight hours. Signing out locks the current tab. Clearing site data deletes these projects. There is no password recovery, email verification, remote account or team sync. Use test data only.

The dashboard manages browser profiles, saved configurations, QA imports and local limits. API keys are scoped to the browser usage function. Webhook deliveries require an explicit action and a receiver with CORS support. Members is a contact directory. Cost reports use imported numbers only. Use the authenticated CLI for private devices.

## Try Offset

[Open the private browser preview](studio/Offset.html) from your checkout. Type a word, bend it, save a print and export a PNG. [Run the SwiftUI handoff](docs/offset.md) through the CLI or MCP. The browser preview works independently of the native build. [See the cloud iPhone simulator screenshots](docs/offset.md#live-proof--december-13-2026).

## Replay a local handoff

Use synthetic words to compare revoked and retained inbox access. These runs simulate the providers.

```sh
pnpm demo Calandria
pnpm demo Jacaranda --keep-access
pnpm check
```

Run `pnpm start`, then `pnpm devices handoff Calandria first-run` in a second terminal for the WorkOS-authenticated service with simulated devices. [Setup, provider switches and recovery](docs/service.md) · [Native simulator recording](docs/proof/marker.mp4)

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
