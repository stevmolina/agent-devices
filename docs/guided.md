# Run a task on one device

`task_run` plans one target, books it, runs the steps in order and checks the release receipt. Use a unique key for each new task. Retry with the same key and input.

## Free examples

These requests work with the local fixture. Neither request allows a live booking.

```sh
pnpm devices task_run '{"goal":"Save a note","key":"note-1","os":"linux","kind":"vm","steps":[{"type":"write","path":"note.txt","text":"Azul"},{"type":"read","path":"note.txt"},{"type":"checkpoint","include":["note.txt"]}]}'
pnpm devices task_run '{"goal":"Capture a frame","key":"frame-1","os":"ios","kind":"simulator","model":"iphone","steps":[{"type":"screen"}]}'
```

Supply 1–8 steps. The runner derives the capabilities and pins the quote and provider returned by `device_plan`. With both `maxCents` and `allowCharges` it does not pin, so a provider that [proves it created nothing](routing.md#when-a-provider-refuses) can be replaced within that cap. Pass `android` needs and `expectedSeconds` to compare more providers. The first compatible offer must be `fixture` unless you explicitly set `allowCharges` to true. Set `maxCents` to cap the estimated reservation. Provider invoices can differ. The normal booking switch, permissions and budget still apply. The requested lease lasts 5 minutes by default. Set `minutes` to any integer from 1 to 15.

| Step         | Fields and result                                                                                                                             |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `write`      | A simple `path` and 1–8192 characters of `text`. Use synthetic data only.                                                                     |
| `read`       | A `path` written earlier in this run. Returns `base64`.                                                                                       |
| `checkpoint` | Last step only. List files written here in `include`. Returns revision 1 and file hashes. Use `artifact_read` to retrieve them after release. |
| `tap`        | Integer coordinates `x` and `y` from 0 to 16000.                                                                                              |
| `inspect`    | Returns device labels as `text` when available.                                                                                               |
| `type`       | Enter synthetic `text` in a focused field on a device offering `input`.                                                                       |
| `record`     | Include one pair, first `state` set to `start`, then `stop`. The stop result carries the MP4 as `base64`.                                     |
| `screen`     | Returns a frame as `base64`. Keep the response if you need it later.                                                                          |

## Results and retries

Only `state: "completed"` means all steps succeeded and the same lease was verified released. The response includes the task, provider, lease, ordered results and release receipt.

- `failed` includes the error, completed step results and verified release. A failed step may already have affected the device.
- `cleanup_pending` means the runner could not verify release, even if the steps passed. Inspect `task_status` and retry `device_release` only for the returned lease. Check `stepError` for an earlier failure.
- `not_replayed` returns the task ID and empty results. The task already had a lease or revision. The runner cannot establish ownership from status alone and leaves every existing lease alone. Check `task_status` to see what persisted. A retry returns the matching prior lease receipt even when bookings are disabled or the shared budget is exhausted. It cannot recover transient results or prove that earlier actions succeeded.
- Planning, authorization and booking errors propagate before a ready receipt. A concurrent call can receive `BUSY`. If a booking reply is lost, retry with the original key. The coordinator reconciles uncertain allocations and sweeps expired leases. Avoid a new booking while cleanup is uncertain.

The CLI exits with a failure code and MCP returns an error for incomplete runs. Check the structured result for the receipt. Release stays available without spare budget. The server refuses to adopt a manual booking that started between planning and acquisition.

Run the offline checks with `pnpm exec tsx --test test/guided.test.ts test/member.test.ts test/limrun.test.ts`.
