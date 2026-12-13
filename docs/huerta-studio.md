# Follow Huerta QA on this Mac

Run Studio with the absolute path of Huerta’s private QA data directory. Use a
dedicated directory containing only demo test data. Use its real path without
symlinks. Leave the variable unset for the normal Studio server.

```sh
STUDIO_HUERTA_QA=/absolute/path/to/huerta/.local/agent-devices-qa PORT=8196 pnpm exec tsx src/studio-server.ts
```

Open http://127.0.0.1:8196/huerta. The listener trusts local processes on this
Mac. Do not proxy or expose it to a network. Stop it with Ctrl+C. It never
launches a test, reserves a device, or uploads recordings.

- **Overview** opens first. It shows desktop browser runs above the Patio
  pair and native targets. Desktop sessions are grouped by operating system
  and browser so Chromium on Mac and Linux can appear together. The driver
  supplies the operating system. A laptop frame does not mean a native app
  was launched. An unknown host is labeled Desktop.
- **Patio race** follows the latest Malena and Tomás attempts in the sibling
  directories ending in `-malena` and `-tomas`. These are WebKit and Chromium
  phone profiles. Each side has its own QA run ID. The producer has no shared
  race ID. Studio shows the latest pair when the revisions match and the
  attempts start within 45 seconds of each other.
- **Native** follows Android emulator and iOS simulator QA results when
  available. **Browsers** shows the other web targets. A native desktop
  check, physical device or T3 session has no QA evidence here.
- Cards show the most recent saved step, its file time and the cell verdict.
  A capture updates after a step, independently of interactive streams.
  The session key combines the original run ID, case ID, target and attempt.
  Recent replays covers the latest attempt of each case and target in the
  newest 24 runs per directory. Replay checks the producer’s SHA-256 digest.
  Limits are 2 MiB per manifest, 8 MiB per PNG and 96 MiB per recording.

## Signed-in local Studio

With the existing local WorkOS setup, pass the same variable to
`pnpm exec tsx src/studio-local.ts`. Open **Live devices**. The private panel
requires the configured owner and exact organization. Leave
`STUDIO_HUERTA_ORG` unset for a personal session without an organization.
The browser reads from the local authenticated API. No QA files are copied
into the workspace, hosted service, public sample or browser vault.

Run `pnpm exec tsx --test test/huerta.test.ts` to check isolation with
temporary test data and a simulated sign-in.
