# Sample QA results

**All data here is invented.** No app was tested. The app, revisions, environments, times and results are placeholders for building the interface. The video and screenshot paths point to files that do not exist.

- `report.json` is what `qa_report` returns for one run: 4 cases on 4 targets, with every verdict.
- `comparison.json` is what `qa_compare` returns for that run and a later one, with every outcome.

The types are `Report` and `Comparison` in [contract.ts](../../../src/qa/contract.ts). To rewrite both files, edit `generate.ts` and run `pnpm exec tsx examples/qa/sample/generate.ts`.

## report.json

| Field         | Meaning                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------- |
| `run`         | Run details: app, revision, targets, times and status (`running`, `finished` or `interrupted`).               |
| `counts`      | Cells by result. `incompleteEvidence` overlaps the others: it counts finished cells without all their videos. |
| `rows`        | The grid. One row per case, one cell per target, in the order of `run.targets`.                               |
| `failures`    | First mismatch of each failed cell: step, check, expected, actual, video and `atMs`.                          |
| `differences` | Cases that pass on some targets and fail on others.                                                           |
| `summary`     | Plain text in Spanish for a chat, one line per item.                                                          |

A cell has a `verdict` only when its `status` is `finished`:

- `passed`: every check matched.
- `failed`: the app gave a different value. `reproduction` says whether clean repeats also failed.
- `blocked`: setup or an action failed, so there is no verdict about the app. See `reason`.
- `skipped`: not run on purpose. See `reason`. It has no attempts or environment.

Queued and running cells stay in the grid, possibly with no attempts. This sample has none:

```json
{
  "caseId": "search",
  "target": "web-webkit",
  "status": "queued",
  "evidenceComplete": false,
  "attempts": []
}
```

A failed cell has several `attempts`. `failures[].attempt` says which one the video belongs to. Times ending in `Ms` count from the start of that attempt's video. Paths are relative to the run folder, `runs/<run.id>/`. `environment.kind` is `browser-emulation` for phone profiles. Do not label those as Android or iOS.

## comparison.json

| Field                               | Meaning                                                                                                            |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `before`, `after`                   | Run id and app revision of each side.                                                                              |
| `comparable`                        | False when the cases, data, recipes, targets or environments differ. `differencesInSetup` explains why in Spanish. |
| `cells[].outcome`                   | `fixed`, `still-failing`, `broken`, `passing` or `inconclusive`. The reason for `inconclusive` is in `summary`.    |
| `cells[].checks`                    | Expected value and what each side showed. A missing side was not observed; `null` means nothing appeared.          |
| `cells[].beforeVideo`, `afterVideo` | Paths relative to the QA data folder, unlike the report. Either can be missing.                                    |
| `cells[].steps`                     | When each step starts in each video. Either side can be missing.                                                   |
| `summary`                           | Plain text in Spanish for a chat.                                                                                  |

To play both videos from the same step, seek one to `beforeMs` and the other to `afterMs`. The videos have different lengths, so seek again at each step.
