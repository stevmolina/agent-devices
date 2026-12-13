# QA report handoff

Open report.html or choose QA report in index.html. The bundled demo shows a staged cart regression and a fixed version. The two clips use frames from the print shop preview. Other results are illustrative.

Use Export JSON for an example of the proposed browser import format. Select one JSON and its local video files together in Import results. Reloading clears imported data. Keep evidence and logs free of credentials. A retry export is a request for the QA runner, and does not allocate a device.

- Supply runs in display order, with the desired initial run first. Set demo to false for actual results. Include id, revision, finishedAt (ISO timestamp), duration, targets and apps.
- Keep target names unique within a run. Include type (hardware, emulator, simulator or browser profile), environment, duration, interventions, costUSD (null if unknown) and release for each target.
- Each app has a unique name and cases. Each case has a unique name within its app, expected text, steps and results in target order. Use null for missing checks. Keep unavailable targets in the list.
- Each result has status (Passed, Failed, Blocked, Skipped or Not run) and actual text or reason. Optional fields include log, video (unique local MP4 or WebM filename) and second (nonnegative step offset). No remote URLs are fetched from reports.
- The comparison uses the first other run with matching app, case, steps, expected result and target name, type and environment with a clip. Supply two runs for a specific comparison.
