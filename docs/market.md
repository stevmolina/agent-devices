# Who already solves this?

**Device rental is crowded. The question worth testing is whether a task can survive the loss of a worker while an account owner changes what the agent may do.** A useful product would keep the work, apply current permissions and explain each decision across providers.

Research snapshot, December 13, 2026. These are findings from product pages, source repositories and docs. No vendor passed an end-to-end test in this review. A missing capability in the reviewed material remains an open question.

## Closest alternatives

| Product | What already exists | What to test against it |
| --- | --- | --- |
| [Mapier Pod](https://mapier.ai/pod) | The landing page prices Linux, Mac, Windows, Android and iOS under one sandbox API. Its [availability page](https://mapier.ai/pod/computer-use) explicitly limits current service to Linux. [Console](https://mapier.ai/pod/console) also describes connecting owned hardware. | Ask for a real booking on the other four before treating them as supply. Compare hosted inventory separately from attaching a customer's computer. |
| [SandboxPlease](https://sandboxplease.com/) | Advertises routing among 29 sandbox providers with fallback, price and capability filters. [Mobile beta](https://sandboxplease.com/mobile) attaches virtual Android phones and tablets, iPhone, iPad and Watch simulators via onshore.sh. Physical Android is marked coming soon. | Closest routing competitor. Test whether fallback after a worker already changed files preserves the last committed work. Repeat while revoking mail access. |
| [Callstack agent-device and DeviceRouter](https://agent-device.dev/docs/device-clouds) | Open source controls with CLI, MCP and Node. The hosted router selects by cost, capacity and device needs. Paid business early access and virtual inventory. Direct integrations with customers' own providers can reach physical devices. | Reuse the controls. Compare direct Limrun and AWS bookings against routed bookings. Check which path owns closing the session and which returns recordings. |
| [Castle](https://castle.cx/docs/agents/what-each-device-can-do) | Mac, Ubuntu, Windows 11, Android emulator and owned phones. iPhone control uses Mirroring in beta. The guide labels some images prototypes. | Keep the Mac off. Can the agent provision the required target independently? Borrow the clear per-device capability listing. |
| [Cua Spaces](https://cua.ai/docs/spaces/reference) | Shared desktops plus [Teleport and Keyvault](https://cua.ai/docs/cua-cli/reference/cli/files-teleport-and-keys) for moving supported app state and handling credentials. [Cua Cloud and Fleets ended October 18](https://cua.ai/docs/cua-sdk/guides/cua-cloud-ended). | Test supported session transfer separately from task recovery. Do not build a new adapter for the retired cloud service. |
| [Tuist](https://tuist.dev/blog/2026/12/08/sandboxes-for-every-coding-agent) | Demonstrated a Linux agent editing code and using a Mac to build and capture the app. [Limrun](https://docs.limrun.com/) covers Xcode, Gradle, virtual mobile and macOS. | A remote build alone is already available. Terminate the original machine, prove recovery from a checkpoint and switch the device supplier. |
| [Daytona](https://www.daytona.io/docs/en/computer-use/) | Linux and Windows computer use plus [reserved Mac VMs](https://www.daytona.io/docs/en/macos-sandboxes/). | Benchmark one desktop vendor against our mixed path. Check automatic reservation costs, recovery and mobile coverage separately. |
| [Mobilerun](https://mobilerun.ai/mcp/) | A mobile agent can use hosted or connected devices via MCP, with app, number and credential-related tools. Its [device guide](https://mobilerun.ai/blog/posts/giving-your-ai-agent-a-real-phone-number-esim-sms-and-otp-flows) narrows which phones support eSIM. | Strong alternative for phone-only use. Ask whether a number stays attached to the right account after device replacement. |

## Adjacent products and what to borrow

* **Execution.** [Agentbox](https://github.com/TwillAI/agentbox-sdk) normalizes coding agents and providers. A single interface still has to surface provider differences, such as ports that must be declared at creation. Keep device-specific actions discoverable.
* **Continuity.** [OpenClaw](https://docs.openclaw.ai/gateway/cloud-workers/session-lifecycle) documents moving sessions and managing worker state. [Dots](https://learn.chatgpt.com/docs/dots/computers-and-apps) connects cloud and personal computers while keeping browser sessions distinct. Explain what survives loss of a process, disk, account or entire provider separately.
* **Identity.** [Agent Identity](https://www.agent-identity.dev/) markets inboxes, permissions and a vault through SDK, MCP, CLI and REST. [KeyID](https://keyid.ai/) advertises a bundled inbox, number, storage and vault. Compare ownership, recovery, regional availability, deletion and export before buying a bundle. Neither an address nor a rented number establishes permission to create third-party accounts.
* **Human control.** [Aside](https://aside.com/blog/how-to-use-aside) combines tasks with vault-assisted website login. [1Password](https://1password.com/personal-ai-agent-integrations) documents approvals for supported agents. Make it obvious which account a step will use and what the human can revoke.

## Buy, reuse or build

Use providers for hardware, device drivers, phone service, identity verification and secret storage. Reuse existing Linux and mobile clients and evaluate agent-device for common gestures. Build the part that makes one owner, task and evidence trail survive changes of computer, with a live permission check at every sensitive step.

A useful home screen would show the current task, active devices, booked cost, last recoverable step, and which accounts each step can use. A human can observe, take over, revoke one account or end all leases. The event history should explain why a route was refused.

## How to disprove the product idea

Give the same fixture to the strongest alternatives. Score each trial with the [same procedure](architecture.md). Record a pass only with a fresh marker visible in the app, independent termination evidence, a denied read after revocation, proof that no send occurred and a release receipt. Mark missing access as untested. If a vendor can already pass this across another provider's hardware, prefer an integration over duplicating the service.

Before a commercial launch, get written answers on resale, tenant isolation, data regions, deletion of recordings, provider access to screens, service quotas, permitted app categories and who absorbs charges on a failed allocation. Start with accounts the customer controls.
