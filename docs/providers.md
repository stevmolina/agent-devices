# Which device should the agent get?

**Start with Agent Computer on Linux, Limrun for Apple builds and virtual phones, then add a physical-device path and Windows.** Test the same mobile build with a second vendor before assuming the design is portable.

Reviewed December 13, 2026. Links point to first-party documentation or vendor claims. The [earlier Pokebots benchmark](prior-work.md) is the only timing baseline used here. No new provider account, live device, inventory or contract was tested in this research. USD examples exclude taxes and discounts. Requote before booking.

## Decide what the task actually needs

| Request | Minimum acceptable device | Easy mistake |
| --- | --- | --- |
| Run a compiler with a kernel feature | A Linux VM with that kernel and required privileges | A command runner may be a restricted container. |
| Test a .NET installer with a desktop | A Windows guest with the right edition, architecture and active display | A hosted Edge tab cannot run an installer. Server and client editions differ. |
| Compile and open an iOS app | Xcode build runner plus a matching simulator, or a provisioned physical target | A simulator bundle and a device archive are different outputs. |
| Open an existing third-party iOS app | Approved install source, suitable account and compatible physical phone with allowed automation | “Real” alone says nothing about Store login, persistence, SIM or app policy. |
| Continue a logged-in Android workflow | Same isolated device or a provider guarantee for retained app data | Google Play services do not establish Play Store login, attestation or carrier service. |
| Keep a web login | An isolated browser profile with explicit permission to reuse it | Reusing a profile may convey authority beyond the requested action. |

## Linux and browser providers

| Provider | Control and continuity | Selection rule |
| --- | --- | --- |
| [Agent Computer](prior-work.md) on [E2B](https://e2b.dev/) | Existing MCP, CLI and REST. Linux microVM, live desktop, shell, files, pause and resume. [Prices and session limits](https://e2b.dev/pricing). | First choice for work that fits existing sizes. Check the remaining runtime before a long build. |
| [Daytona](https://www.daytona.io/docs/en/computer-use/) | Computer Use starts a desktop with display and input. [VM and container lifecycle](https://www.daytona.io/docs/en/troubleshooting/) differs. | Compare VM pause with container stop. Check the desktop stack on custom images. Useful second provider when Windows matters. |
| [DigitalOcean Droplets](https://docs.digitalocean.com/products/droplets/details/pricing/) | Standard Linux VM. Supply a locked-down image and an authenticated control channel. Powered-off bundled CPU machines continue billing until destroyed. | Long-lived or custom kernel workloads. Include image maintenance, disk, network and cleanup. |
| [Cloudflare Sandboxes](https://developers.cloudflare.com/sandbox/commands/open-a-terminal-in-the-browser/) | Container with a programmable terminal. | Good for a command-only phase. Require a separate desktop capability for GUI work. |
| [Browserbase](https://docs.browserbase.com/platform/browser/core-features/contexts) | A context persists website data between sessions. [Live debug view](https://docs.browserbase.com/integrations/vercel/quickstart). | Use a separate context for each owner and account. Serialize profile writes. Start fresh for untrusted pages. |
| [Kernel](https://www.kernel.sh/ai-library/browser-session-persistence-for-ai-agents) | A saved browser profile and reconnecting to a running browser solve different problems. | Compare resume after process loss with simple reconnect. Check expiry, MFA and who can view a live session. |

## Mac providers

| Provider | What to rent | What to verify |
| --- | --- | --- |
| [Limrun](https://docs.limrun.com/) | Xcode sandbox for builds or [full macOS VM](https://docs.limrun.com/macos/run-vm) with desktop, app launch, files and screen control via CLI or SDK. | First test a simulator build from a Linux client. Check Xcode and SDK versions and CPU architecture. Quote the full VM separately from Xcode minutes. |
| [Tuist Sandboxes](https://tuist.dev/blog/2026/12/08/sandboxes-for-every-coding-agent) | Cloud Mac alongside a Linux agent via CLI, API or MCP. [Rex](https://tuist.dev/en/docs/guides/features/sandboxes/rex) exposes shells and a simulator. | Strong alternative for Xcode projects. Test a clean checkout and cold dependency cache with the original worker gone. |
| [Daytona macOS](https://www.daytona.io/docs/en/macos-sandboxes/) | macOS VM on a reserved Apple host, persistent disk option, SSH and desktop control. | Creation can purchase a reservation even on startup timeout. Require an existing reservation for automatic routing. Check renewal and host charges separately. |
| [AWS EC2 Mac](https://aws.amazon.com/ec2/instance-types/mac/faqs/) | Dedicated host. Manage OS images and build capacity. | 24-hour minimum host allocation. Pool scheduled work. Stopping a guest is insufficient proof of host release. |
| [Scaleway Apple silicon](https://www.scaleway.com/en/developers/api/apple-silicon) | API for dedicated Mac minis. | [24-hour minimum](https://www.scaleway.com/en/docs/billing/faq/). Check stock, region and erase time. |
| [MacStadium Orka](https://macstadium.com/orka) | CLI/API to create macOS VMs on a managed cluster. | Consider for sustained parallel builds. Obtain host capacity and support quote before projecting cost per job. |
| [Tart](https://tart.run/quick-start/) on owned Apple silicon | Clone and boot VM images. Operator supplies the Mac and control plane. | Review [license](https://github.com/openai/tart/blob/main/LICENSE), capacity, disk cloning and update burden. An offline laptop cannot meet the always-available requirement. |

## Windows providers

| Provider | What it can do | First check |
| --- | --- | --- |
| [Daytona Windows](https://www.daytona.io/docs/en/windows-sandboxes/) | Windows kernel, PowerShell, installer support, input, screen and accessibility tree. Pause and resume preserve memory. | Best first API trial. The referenced guide asks users to request access. Check account entitlement, version and [current rates](https://www.daytona.com/pricing) before promising it. |
| [Windows 365 for Agents](https://learn.microsoft.com/en-us/microsoft-copilot-studio/mcp-windows-365-agents) | Microsoft-hosted MCP for Cloud PC desktop control, browser and UI inspection. [Provisioning sample](https://learn.microsoft.com/en-us/samples/microsoft/agent365-samples/w365-computer-use-sample/). | Choose for a customer with a compatible tenant. Validate admin setup, license and token audience with that customer. |
| [Azure VMs](https://learn.microsoft.com/azure/virtual-machines/states-billing) | Infrastructure path for a managed Windows image and private desktop runner. | Test that the runner sees an interactive desktop after disconnect. Deallocate to stop compute billing. Disks and associated resources can remain billable. |
| [Google Compute Engine](https://docs.cloud.google.com/compute/docs/instances/windows/creating-managing-windows-instances) | Windows Server images, administrative setup and RDP. | Backup for server-compatible apps. Include OS fees, an interactive session and patching. Verify desktop-only apps on the requested edition. |

## Virtual mobile devices

| Provider | Surface | Best use and limit |
| --- | --- | --- |
| [Limrun](https://docs.limrun.com/guides/mobile-simulator-mcp) | CLI, SDK, MCP, live iOS Simulator and Android emulator, logs, tap and text. | First integration. Reuse the Pokebots viewing work. Check that an uploaded build survives the handoff. |
| [Run Cloud](https://run.cloud/mcp/) | MCP for uploaded builds on virtual iOS and Android. [Active minutes](https://run.cloud/). | Price challenger. Measure actual billable time, cold launch, viewer delay and cleanup. |
| [Expo Simulators](https://docs.expo.dev/eas/simulators/introduction/) | Remote iOS and Android, Expo Go, archive or local build. | Fast Expo loop. Check native module compatibility and the exact build fingerprint. |
| [Revyl](https://docs.revyl.com/dev-loop) | CLI development loop, install, viewer and hot reload. | Good for ongoing mobile iteration. Confirm what happens to Metro when the original machine dies. |
| [Appetize](https://docs.appetize.io/platform/app-management/uploading-apps/ios) | Compressed iOS simulator app bundle. | Good for a shareable preview. Cannot install an App Store distribution archive through that path. |
| [Genymotion](https://www.genymotion.com/product-cloud/) | Android virtual devices with ADB, an Android debugging connection. | Test API level, ABI, graphics and Google service needs. Keep debugging connections private. |
| [Phonebox](https://phonebox.dev/guides/phones-for-your-ai-product) | Android REST, SDK, CLI and MCP, screen control, APK install and live view. [Parking retains sign-ins](https://phonebox.dev/docs/billing/pricing). | Strong persistent Android candidate. Default 15-minute sessions, up to three hours. Isolate by account and test wipe on deletion. |
| [Mobilerun](https://mobilerun.ai/devices/) | On-demand Android and iOS. Stopped Android retains apps and data. [MCP](https://mobilerun.ai/mcp/) supports OAuth or API key. | Prefer the [specific hardware table](https://mobilerun.ai/blog/posts/giving-your-ai-agent-a-real-phone-number-esim-sms-and-otp-flows) over general marketing. It classifies both on-demand options as virtual. Require written or live confirmation before treating any slot as physical. |

## Physical phones and user hardware

| Provider | Authority and controls | Decision |
| --- | --- | --- |
| [AWS Device Farm](https://docs.aws.amazon.com/devicefarm/latest/developerguide/appium-endpoint-interaction.html) | Real iOS and Android. A remote access session exposes an Appium automation endpoint. [Price](https://aws.amazon.com/device-farm/pricing/) and [cleanup caveats](https://aws.amazon.com/device-farm/faqs/). | First physical QA candidate for our own build. Synthetic accounts only on shared devices. The vendor warns residual data is possible. |
| [BrowserStack App Live](https://www.browserstack.com/docs/app-live/app-source/app-store) | Interactive Store installation on real iOS with an appropriate Apple Account. [Trial FAQ](https://www.browserstack.com/support/faq/app-live/features-app-live/can-i-install-apps-from-apple-app-store-and-google-play-store-on-app-live) mentions up to three iOS sessions alongside a paid-plan restriction. | Trial entitlement needs confirmation. Separately test [App Automate](https://www.browserstack.com/docs/app-automate/appium/advanced-features/ios-keychain-support) with Appium. Do not infer unattended Store installs or persistent logins from App Live. |
| [Autosana](https://docs.autosana.ai/sandboxes) | CLI for real phones, virtual devices and browsers with live view and replay. Upload a compatible build or use a build URL. | Check company slots and real-device pricing. An uploaded IPA is sufficient for our app test, insufficient evidence for Store access. |
| [Mobilerun dedicated](https://mobilerun.ai/devices/) | Reserved physical iPhone. [eSIM requires support](https://mobilerun.ai/blog/posts/giving-your-ai-agent-a-real-phone-number-esim-sms-and-otp-flows). Also accepts an owned phone. Its documented iPhone connection uses a Mac, USB and a browser. | Candidate for a long-lived app identity. Confirm Apple Account rules, permitted apps, erase proof, port-out and replacement policy first. |
| [Apple iPhone Mirroring](https://support.apple.com/en-us/120421) | A nearby, locked iPhone and eligible signed-in Mac. | User-assisted path. Unlock and disconnection can interrupt it. Unsuitable when the Mac is off. |
| [Derrors iphone-control](https://github.com/Derrors/iphone-control) | Community MCP for USB iPhone or iPad on Linux or Mac. Successor to [iphone-control-toolkit](https://github.com/Derrors/iphone-control-toolkit/blob/main/README.md). | Lab only. Requires trusted pairing and compatible setup, potentially Developer Mode and signing. Use spare hardware. Verify reboot, re-pairing, lock behavior and update compatibility. |
| [agent-device](https://agent-device.dev/docs/introduction) | CLI, MCP and Node control layer for attached devices, including Android, Apple platforms and some TV targets. [Provider integrations](https://agent-device.dev/docs/device-clouds). | Reuse drivers. Bind a short exclusive control lease to an enrolled device. On release, detach and restore control to the owner. Never erase a user's phone. |

Tablet, watch and TV requests should specify form factor and pairing requirements. [SandboxPlease](https://sandboxplease.com/mobile) lists iPad and paired Apple Watch simulation. Agent-device also lists Android TV, Fire TV and other targets. Validate a specific OS and driver combination before listing it as bookable.

## Cost of a short run

Prices describe different products and billing units. A fixed subscription may dominate a small demo. These are illustrative calculations, not invoices.

| Example | Published basis | Estimate |
| --- | --- | --- |
| [E2B default desktop](https://e2b.dev/pricing) for ten minutes | 8 vCPU at $0.000112/s total plus 8 GiB at $0.000036/s total | $0.0888 before disk or extras. Our existing service may use a different template and rate. |
| [Limrun](https://limrun.com/pricing) monthly included usage | Five active Xcode minutes and five simulator minutes at $0.08/min each | $0.80 of included usage, $1.00 at paid overage or $1.20 at trial overage. Warm time is separate. |
| [Run Cloud](https://run.cloud/) for ten active minutes | $0.02/min | $0.20 for virtual device time. |
| [Mobilerun](https://mobilerun.ai/pricing/) for ten on-demand minutes | One credit per Android minute, three per iOS minute, $0.03 per extra credit | $0.30 or $0.90. Free credits are pooled. [Dedicated iPhone](https://mobilerun.ai/devices/) with IP lists $200 monthly or $160/month billed annually. |
| [AWS Device Farm](https://aws.amazon.com/device-farm/pricing/) for ten physical device minutes | $0.17/min metered after applicable trial | $1.70. A parallel ten-minute run on two phones doubles that. |

For a Linux edit, Xcode build and simulator check the first two rows total $0.8888 at those usage rates. Do not treat that as a spending cap. Add setup, idle, retries, traffic, storage, quotas and taxes. Compare **total cost divided by verified successful tasks**. Record a provider receipt after release, including outstanding commitments. Never convert a 24-hour minimum into a five-minute quote.
