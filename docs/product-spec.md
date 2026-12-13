# Agent Devices product specification

13 December 2026 · Product direction and proposed first release

Give an agent one task across computers and phones. The agent can change machines, keep its work, and use only the accounts the owner still allows.

The first customer is a developer or QA engineer checking a change before release. Today they provision each environment, install dependencies, sign in again, and piece together what failed. They should be able to ask their existing agent once, watch the tests, and open a recording of any failure.

> Test checkout on desktop and mobile. Add two of this item, reload, and verify the total before payment. Show me where the results differ.

The developer should get an answer such as “Desktop kept both items. On the iOS simulator, reload reset the quantity to one.” The report links directly to the failing step. This is an example, not an observed result.

## What the team sets up once

- An administrator connects providers, enables device classes, and authorizes specific test accounts and actions. Provider keys stay on the server.
- A teammate signs in with WorkOS and connects their agent through the Model Context Protocol (MCP) or the command line (CLI). Both use the same service and task history.
- The project defines its source revision or test URL, setup instructions, dependency versions, test data, and expected outcomes. A teammate can reuse these settings without managing each provider.
- Each run belongs to an authenticated owner. Team membership alone grants no access to another person's runs, recordings, or accounts.

## What happens on each run

1. **Plan.** The agent specifies the app, cases, target environments, and time or spending limit. Show the actual targets, capabilities, estimated charges, and unavailable options with reasons. Planning never books a device. Require approval before paid work. Flag unknown costs.
2. **Prepare.** Start clean, time-limited sessions. Restore the same project revision and setup on each compatible target. Record actual OS, browser or app build, device class, locale, and provider. Start each case with known data.
3. **Run.** Execute the same steps and assertions on each selected target. Show the live screen and current step. Record the full test, including the steps before a failure. Keep credentials out of frames and logs. Continue independent cases if one fails.
4. **Report.** Return a summary in chat and a private link to a grid with one row per case and one column per environment. Show completed, failed, and incomplete counts. A missing target stays visible.
5. **Repeat.** Let the developer rerun a failed case or the whole grid against a fix. Keep inputs and environments fixed unless the developer changes them. Preserve both runs, identify changed versions, and show the two recordings side by side.
6. **Release.** Save evidence outside the devices before destroying them. Report elapsed time, human interventions, known charges, and release status per session. Retry pending cleanup after a disconnect. Keep unknown charges distinct from zero.

### How to read a result

| Cell | Meaning | Evidence to open |
| --- | --- | --- |
| Passed | Every required check matched. | Steps, expected and observed values, and full replay |
| Failed | The app produced a different result. | First mismatch, timestamp, reproduction steps, and replay |
| Blocked | Access, setup, or the provider prevented a verdict. | Reason, last completed step, and any partial recording |
| Skipped | The case was deliberately excluded. | Reason and requested target |

Show queued and running work separately. Report missing video as incomplete evidence even when an assertion finished. Never count a blocked, skipped, or unexecuted check as a pass.

## What survives a device change

The service keeps the task ID, goal, project revision, verified files, setup manifest, completed steps, next step, and evidence outside the worker. A checkpoint is a saved version of that state. A new worker verifies the files and resumes the last confirmed step without the old machine or a shared disk.

- Save references to authorized accounts. Exclude passwords, cookies, browser profiles, and provider tokens. Check permission again at use time. Sign in afresh through a credential service using a separate test vault. Pause for human authentication when required.
- Revoking an account blocks the next private action before it reaches the account. Public work can continue. A control run with access retained must still work.
- Save a unique request key before a booking or test order. If the worker dies after the server accepts it, look up the result before retrying. Stop for review if the outcome cannot be determined.
- Keep parallel cases isolated. Reuse the project setup across sessions. Discard each session's private state on release.

## Proposed SHIP BA demo

Use a sandbox store with a fixed catalog and disposable accounts. Let a judge pick an item. Run the same checkout in two clean sessions on the same revision. Project a live desktop viewer if the combined viewer is unfinished. Open the report and replay the failure, apply a fix, then choose **Repeat**. Stop before real payment.

**Smallest useful proof.** Run Linux with the same browser in `es-AR` and `en-US`. Two units priced at `12,50` or `12.50` must total 2,500 cents after reload. Compare against the catalog value in cents. A display separator alone passes. A deliberately seeded parser bug that yields 2,400 cents fails. Label the injected bug. The repeat must show 2,500 in both locales on the fixed build.

**Cross-platform proof.** Repeat on a different operating system, ideally the iOS simulator, with the locale held constant. Two Linux locales prove a regional difference only. Show exactly which targets ran live.

**Full demo target.** Five cases across five environments produce 25 independently inspectable results. The following cases and targets are candidates pending team selection.

| Case | Pass condition |
| --- | --- |
| Search | The chosen catalog item and price appear. |
| Cart | Two units remain after reload. |
| Coupon | The configured discount applies once, even after refresh. |
| Checkout | The total equals quantity times unit price less the discount, in cents. |
| Sign-in | A clean session opens the authorized test account and shows the expected identity. |

Candidate columns are desktop Chromium, Firefox, WebKit, mobile Chromium with a Pixel profile, and mobile WebKit with an iPhone profile. Label browser emulation explicitly. WebKit alone does not prove Safari compatibility. Replace a profile with a native target only when the same flow runs there.

## Device coverage and current limits

The agent requests capabilities such as building with Xcode, inspecting a screen, or tapping. Provider adapters translate those requests. Switching providers must preserve the task and report format. Reject unsupported requirements explicitly. Never substitute a simulator for requested hardware.

| Target | Evidence as of 13 December |
| --- | --- |
| Linux VM | Agent Computer ran the source preparation step in the cloud. |
| macOS | Limrun built the SwiftUI app with Xcode. A build worker alone proves no interactive desktop coverage. |
| iOS | Limrun ran the native app on a simulator. The cloud run recovered a PNG after export. |
| Android | Limrun emulator actions exist in the adapter. The store workflow remains unverified. |
| Windows and physical phones | Future adapters. Hardware, signing, and account availability need separate verification. |

Approved teammates can plan devices and manage private tasks. Only the provider account owner can book devices. Bookings default to off. Planning checks configuration. It does not enforce a dollar limit. The existing [Offset proof](offset.md) demonstrates a cloud handoff. The [offline inbox test](service.md) demonstrates revocation with synthetic data. Neither establishes a working store test grid, automatic app login, or a shared live viewer.

## Release checks

- A teammate starts the same test through either client without receiving a provider key. A second owner cannot open the first owner's replay.
- A reviewer watches a live run, selects a failed cell, reproduces the mismatch, and compares it with a passing rerun. The original evidence remains available after release.
- Stop the first worker after a checkpoint. A second worker restores the chosen change under the same task ID. Revoke test access between workers and verify the denied and retained controls.
- Interrupt a sandbox order after acceptance but before acknowledgment. Resume and verify one order in the independent store. Retry the run request and verify no duplicate booking.
- Request unavailable hardware and interrupt a running session. Verify an explicit blocked result for the former and a release receipt or visible cleanup warning for the latter.

## Decisions still open

The team still needs to choose the live targets, final store cases, and whether the demo shows simultaneous streams or one live viewer plus replays. Set recording retention, sharing permissions, and spending limits before broader rollout. Measure setup time, manual sign-ins, and actual cost against a manual run before claiming savings.

Development and apps that require a particular operating system remain longer-term uses. Customer-hosted deployments, usage pricing, physical phone numbers, and personal messaging accounts are outside the first QA release.

## Sources

- SHIP BA team room, 13 December. Messages 1544 to 1559 cover continuation and duplicate orders. Messages 1591 to 1601 cover QA, recordings, and the grid. Messages 1612 to 1618 cover login, isolation, the store, and locale checks.
- Agent Devices project room and T3 project discussions, 13 December. The original device request, provider choice, cloud trials, deployment, and team access inform the product boundaries.
- [Service behavior](service.md), [task and provider contracts](architecture.md), [account controls](access.md), [cloud deployment](deploy.md), and [native run evidence](offset.md).
