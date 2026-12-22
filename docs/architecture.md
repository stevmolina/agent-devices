# How a task moves between machines

A task belongs to an owner and agent. Each step borrows a device for a bounded time. We call that reservation a **lease**. A durable coordinator records progress outside the leased machine. The first client can be any MCP-capable agent or the CLI. Neither client needs provider credentials.

## Proposed interface

These commands describe the longer-term design. The [running service](service.md) uses JSON inputs and implements the task, file, lease and marker workflows. Binding quotes, dollar budgets, access approvals and physical devices remain future work.

```sh
devices plan --os ios --kind physical --need install-signed-app,screen --minutes 10
devices task create --goal "Show the chosen word in the native app" --max-usd 3
devices acquire --task T --os linux --kind vm --need exec,files --minutes 10 --key edit-1
devices exec --lease L -- npm test
devices checkpoint --task T --lease L --include src --next build-ios --if-revision 0
devices release --lease L --mode destroy
devices resume --task T --step build-ios --key build-1
devices status --task T
```

| MCP tool        | CLI equivalent             | Result or invariant                                                                                                                                        |
| --------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| device_plan     | plan                       | Read-only list of eligible targets, excluded options with reasons, estimated total, minimum charge, expiration and evidence quality.                       |
| task_create     | task create                | Stable task, explicit owner, budget and allowed device classes.                                                                                            |
| device_acquire  | acquire                    | Asynchronous operation ID, ready lease, actual provider, device kind, deadline, actions and cost reservation. Same request key returns the same operation. |
| device_act      | exec, screen, tap, install | Typed, scoped action on a ready lease. Reject unsupported actions. Separate screen observation from input control.                                         |
| task_checkpoint | checkpoint                 | Validated artifact reference and new revision. Reject stale writers.                                                                                       |
| task_resume     | resume                     | Resolve the next recipe, re-evaluate grants, allocate a compatible device and verify artifact bytes. A retry must not repeat a completed external action.  |
| task_status     | status                     | Progress, current operator, billed and reserved amounts, evidence and release status.                                                                      |
| device_release  | release                    | Pause, detach or destroy according to ownership and provider support. Return a receipt or a pending cleanup operation.                                     |
| access_request  | access request             | Human decision for a specific account, action and target. Approval and revocation are owner operations outside the agent's tool set.                       |

One service implements all operations. Wrap it in Streamable HTTP MCP and a versioned API for the CLI. Resolve owner identity from authentication and validate token audience on both paths. Bind each device and artifact lookup to that owner. Keep provider keys in the adapter service. Distinguish a provider that books hardware from a driver that sends input and from the broker that performs an authorized account action.

## Route a request

1. Ask adapters for live inventory and quotes. Store the raw offer time, expiry and source. Require exact OS, version, architecture, device kind, region, account class, install source, capabilities and retention policy where specified. Unknown required fields fail closed.
2. Apply tenant policy and the task's maximum price. Include all non-refundable commitments, storage, concurrent runtimes and cumulative spend. An estimate with no enforceable bound requires a human decision. An unavailable physical phone never silently becomes a simulator.
3. Prefer an existing eligible lease when continuity requires it. Otherwise rank by expected time to a verified result and estimated cost. Return the exclusions. Bind the choice to an expiring quote and recheck before booking.
4. Persist a pending reservation before the provider call. Scope the request key to owner and operation, and reject reuse with a different body. A timeout after creation means **unknown**. Look up provider tags or reconcile billing before retrying or switching providers.
5. Confirm OS, hardware class, app source and viewer path at readiness. The coordinator renews only inside a budget and a deadline. At expiry, block actions first and release independently of the agent. Collect final cost after the provider confirms release.

An owned device can only be attached after enrollment and consent. Use an outbound authenticated connection and a single input owner. A visible human takeover disables agent input until explicitly returned. An unresponsive personal device stays unavailable. Keep cloud provider pause, deletion and host release as different operations.

## What survives

| State                                                             | Where it lives                                | Restore rule                                                                                                                                                                         |
| ----------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Goal, agent ID, task ID, revision, next step, completion receipts | Coordinator                                   | Commit atomically. Fence out the previous worker with a new lease generation.                                                                                                        |
| Source, lockfile, approved assets, build outputs                  | Private object store scoped to owner and task | Upload an explicit file list. Verify sizes and content hashes against trusted metadata before publishing the revision. Reject path traversal, unwanted symlinks and secret material. |
| Toolchain, CPU architecture, signing needs                        | Versioned build recipe                        | Select a compatible image and rebuild dependencies. Never copy a running Linux environment into macOS.                                                                               |
| Auth, browser data, signed-in native apps                         | Broker or original trusted device             | Store only opaque references in the coordinator. Re-evaluate on every use. Require human sign-in when a new endpoint needs it.                                                       |
| Evidence                                                          | Private, expiring artifacts                   | Redact by default. Record source revision, build ID, observed UI value and device kind. Human live-view links are short-lived and revocable.                                         |

A worker can disappear before upload, after upload or after the commit. In the first two cases resume the previous complete revision and remove abandoned uploads later. In the last case resume the new one exactly once. Ignore late writes from the old lease. Treat a checksum as integrity evidence only when its expected value comes from the trusted coordinator.

## First live experiment

1. Start with a tiny native app fixture, a separate test inbox and a word chosen by a participant. Store the original request in the coordinator. Give Linux the one-time edit and a broker-mediated read of message A. Record the sender account and a success receipt without recording message text.
2. Write the word into the app source, run a test and publish the checkpoint. Confirm the hash, then **destroy** the Linux lease and check the provider's status. A paused machine is a different test.
3. Revoke the grant and add message B through the test harness. The coordinator schedules the Mac step from the checkpoint without repeating the prompt. Verify the original task ID and file hash. Attempt a new inbox read through the broker. Expect denial before upstream dispatch.
4. Use a Limrun Xcode build sandbox on the Mac side. Compile a standalone simulator app with its assets embedded. Install it on a separately booked simulator. Avoid a dependency on a Metro server that died with Linux. Capture the rendered word using a screen and an independent UI assertion.
5. Close all leases, verify provider receipts and compare the final cost with the quote. Repeat with a different word and access retained. The second run must read B. Try the same compatible build on Run Cloud to isolate vendor-specific assumptions.
6. For a physical iPhone trial, rebuild for the device and use [Apple signing and provisioning](https://developer.apple.com/help/account/provisioning-profiles/create-a-development-provisioning-profile/) compatible with the provider. Confirm entitlements and any provider re-signing. For a spare Android phone use [owner-authorized debugging](https://developer.android.com/tools/adb) and a test APK. Log the device class visibly.

| Failure to inject                                      | Required observation                                                                     |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| Request a real iPhone on a simulator-only account      | No booking, explicit reason and priced alternatives.                                     |
| Allocation response lost                               | At most one billable instance. Reservation remains until reconciled.                     |
| Original worker restarts or two agents try to resume   | One active writer. Old lease gets a stale-generation error.                              |
| Changed artifact, wrong account or cross-tenant viewer | Refuse before executing code or returning data.                                          |
| Agent disconnects, runs over time or loses a provider  | Expiry still triggers cleanup. Billable unknowns stay visible and block duplicate spend. |
| Human takes over or revokes inbox access               | Old controls stop working. Unrelated build continues. No outgoing message.               |

For each run capture time to readiness, time to visible marker, provider, region, device type, image and SDK versions, cost quote, final spend, retry count, grant decision, evidence location and cleanup receipt. Report both cold and warm runs. Two repeats can demonstrate the workflow. Measure distributions over more trials before promising latency.

## Build order

1. Implement the shared task and lease operations against the existing Linux REST API and a fake mobile adapter. Exercise timeouts, duplicate keys and cleanup without paid machines.
2. Run the two live handoffs with Limrun, then substitute Run Cloud. Prove or narrow the claim that the provider is interchangeable.
3. Add an independent Android lane and a physical device provider. Resolve Apple signing before marketing real iPhone support. Validate Windows with a native installer and a screenshot after reconnect.
4. Add agent-owned inboxes, then scoped delegation. Gate password fills, numbers, voice and messaging behind separate integration tests and consent. Keep the personal WhatsApp path limited to selected input.
