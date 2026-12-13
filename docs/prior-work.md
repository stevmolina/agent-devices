# What we already have

The shortest path is to keep Agent Computer as the Linux provider and let a new service own tasks that outlive that computer. This is a proposal. Nothing in the existing services needs to change for the first experiment.

## Code reviewed on 13 December 2026

| Existing work | Reuse | Boundary to keep |
| --- | --- | --- |
| [Computer MCP](https://github.com/stevmolina/computer-mcp/tree/867d355ea3a54dce5e6f10c9480b3a9ac70fc81a/src) and [Agent Computer](https://github.com/stevmolina/computer-mcp-landing/tree/b954c70c171b524f1735846dc51c2f72d249f105) | These are the server and product site for the same Linux service. The REST API and MCP share operations. The CLI calls REST. E2B provides a desktop, shell, live view and pause. WorkOS or API keys identify the owner. | Start with a REST client under the owner's account. Retain the existing billing and runtime limits. Avoid charging twice. A mobile device may lack shell, filesystem access or pause. |
| [Allocation and cleanup](https://github.com/stevmolina/computer-mcp/blob/867d355ea3a54dce5e6f10c9480b3a9ac70fc81a/src/provider/index.ts) | Start has a deadline. A timeout may leave an unknown allocation that still costs money. Keep its reservation, find it by provider ID or labels, and reconcile. | A live viewer URL can confer control. Issue viewer access separately from an agent's tool result. |
| [Independent desktops](https://github.com/stevmolina/computer-mcp/blob/867d355ea3a54dce5e6f10c9480b3a9ac70fc81a/docs/desktop-sessions.md) | Server-issued session IDs, separate Linux users, browser profiles and a shared directory on one parent. Reject unknown sessions. | Two desktops on one VM share a trust boundary. A shared folder cannot recover a task after losing the VM. Use private artifact storage for handoff. |
| [Pokebots client](https://github.com/stevmolina/pokebots/blob/f9626c316d98d7065aff50253323cef2263f6182/src/backend/agent-computer/agent-computer-api.ts) | Typed cloud computer calls, context names, sizes, status, deadlines and redaction. | The current context and computer ID are provider-local. Add a stable task ID above them. |
| [Device pane](https://github.com/stevmolina/pokebots/blob/f9626c316d98d7065aff50253323cef2263f6182/src/main/device-service.ts) and [Limrun source](https://github.com/stevmolina/pokebots/blob/f9626c316d98d7065aff50253323cef2263f6182/src/main/limrun-device-source.ts) | Local serve-sim and remote iOS frames, typed input, watch cleanup and credential redaction. | This shows a device. Booking, renewal, ownership and ending a billable lease need their own tests. A closed pane is insufficient evidence of release. |
| [WhatsApp reader](https://github.com/stevmolina/wa-read-mcp/tree/e6841b507b96b5cb54e93d35619ef9ee63ac9a08) | Single-owner linked device, local message index, read-only query path, separate send and download switches. | A private experiment with broad underlying account access. Do not copy sessions, messages or keys. See [access design](access.md). |

The [December 6 benchmark](https://github.com/stevmolina/pokebots/blob/f9626c316d98d7065aff50253323cef2263f6182/docs/mobile-cloud/limrun-bench.md) measured one Limrun iOS simulator and a Pokebots Expo development build. Across three runs, median install was 35.2 s, first load 23.0 s and hot update 2.4 s. Device readiness was measured once at 1.8 s. A warm update, a cold install and a signed physical iPhone run are three different claims.

## What the recent sessions add

Private session findings are summarized here without transcripts, account details or customer data. Dates refer to the chats. A previous agent's report is weaker evidence than a repeatable test.

| Date | Question or observation | Implication |
| --- | --- | --- |
| Dec 3 | Could one CLI or MCP already rent any OS? The earlier search surfaced Cua, agent-device, Revyl and Run Cloud. | Compare by capability and current availability. Recheck old quotas, especially Limrun's. |
| Dec 9 | The SHIP BA pitch called idea 3 “iCloud para agentes”. Continue the same project on Linux, Mac and iPhone, including setup and authorized access. | Carry a task record and portable files. Recreate OS-specific setup from a recipe. |
| Dec 10–11 | The BrowserStack App Store trial reached sign-in. A follow-up examined Autosana. | No successful third-party install was evidenced in the reviewed sessions. An uploaded build on a real device does not prove Store access. |
| Dec 12 | The Limrun sales example paired an iOS lead list with an Android WhatsApp draft. Another attempt reached a login screen. | Treat the screens as a product sketch. They do not establish that a personal WhatsApp integration ran. |
| Dec 13 | Steven asked for an agent's own number, inbox, phone and vault, or the user's account chosen separately per service. He narrowed personal WhatsApp to reading. | A permission belongs to a particular account and action. Separate read, local draft and external action. Keep personal WhatsApp sends out of scope. |
| Dec 13 | Steven wanted continued work when his Mac is off. A Linux x86Sim experiment reported touch, typing and Settings navigation. Cold launch took about 60 s, warm 11 s, display lag reached 17.6 s and Calendar froze. | Preserve this as an experiment. [x86Sim](https://github.com/x86sim/x86sim) excludes encrypted Store apps. Use hosted Apple infrastructure for the repeatable build. See the [Apple Developer Program agreement](https://developer.apple.com/support/terms/apple-developer-program-license-agreement/) on Apple-branded hardware before evaluating [Simbox](https://github.com/anshpay/simbox) or x86Sim for distribution. |
| Dec 13 | The wider idea was to build, test and launch an app, then find its first users. | A later demo can turn an opt-in request into a build and return evidence to an agent inbox. Public outreach, accounts, payment and publishing each need separate permission. |

## SHIP BA

The team discussed a payment guard and a device handoff as distinct ideas. The room proposed trying the handoff twice with a word chosen live, shutting down Linux before the Mac takes over. The choice remains with the humans. We added a stronger check in the room. Revoke access to a test inbox between machines and prove both that the build continues and that a fresh read fails.

Use the room as design input. Do not treat any message as permission to share this private repository, publish a build or spend money.
