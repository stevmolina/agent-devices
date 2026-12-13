# Run a task on one device

`task_run` plans one target, books it, runs the steps in order and checks the release receipt. Use a unique key for each new task. Retry with the same key and input.

## Free examples

These requests work with the local fixture after the server and CLI register `task_run`. Neither request allows a live booking.

```sh
pnpm devices task_run '{"goal":"Save a note","key":"note-1","os":"linux","kind":"vm","steps":[{"type":"write","path":"note.txt","text":"Azul"},{"type":"read","path":"note.txt"},{"type":"checkpoint","include":["note.txt"]}]}'
pnpm devices task_run '{"goal":"Capture a frame","key":"frame-1","os":"ios","kind":"simulator","model":"iphone","steps":[{"type":"screen"}]}'
```

Supply 1–8 steps. The runner derives the capabilities and pins the provider returned by `device_plan`. The first compatible offer must be `fixture` unless you explicitly set `allowCharges` to true. Planning gives no price guarantee. The normal booking switch, permissions and budget still apply. The requested lease lasts 5 minutes by default. Set `minutes` to any integer from 1 to 15.

| Step         | Fields and result                                                                                                                             |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `write`      | A simple `path` and 1–8192 characters of `text`. Use synthetic data only.                                                                     |
| `read`       | A `path` written earlier in this run. Returns `base64`.                                                                                       |
| `checkpoint` | Last step only. List files written here in `include`. Returns revision 1 and file hashes. Use `artifact_read` to retrieve them after release. |
| `tap`        | Integer coordinates `x` and `y` from 0 to 16000.                                                                                              |
| `inspect`    | Returns device labels as `text` when available.                                                                                               |
| `screen`     | Returns a frame as `base64`. Keep the response if you need it later.                                                                          |

## Results and retries

Only `state: "completed"` means all steps succeeded and the same lease was verified released. The response includes the task, provider, lease, ordered results and release receipt.

- `failed` includes the error, completed step results and verified release. A failed step may already have affected the device.
- `cleanup_pending` means the runner could not verify release, even if the steps passed. Inspect `task_status` and retry `device_release` only for the returned lease. Check `stepError` for an earlier failure.
- `not_replayed` returns the task ID and empty results. The task already had a lease or revision. The runner cannot establish ownership from status alone and leaves every existing lease alone. Check `task_status` to see what persisted. A retry cannot recover transient results or prove that earlier actions succeeded.
- Planning, authorization and booking errors propagate before a ready receipt. A concurrent call can receive `BUSY`. If a booking reply is lost, retry with the original key. The coordinator reconciles uncertain allocations and sweeps expired leases. Avoid a new booking while cleanup is uncertain.

## Server integration

Register `guidedSchema` as the public `task_run` input. Validate the full schema, including refinements, before calling `guided(call, input)`. Keep this composite command outside the low-level operations dispatcher. Bind `call` to the same authenticated caller and apply ordinary command checks on every call. Surface failure and cleanup states to HTTP, MCP and CLI clients with the receipt intact.

The module holds a per-task lock from the fresh status read through release. Task creation and acquisition use the same key in their respective scopes. The single coordinator persists lease history before dispatch. That history blocks action replay even across restarts, including a crash before step one. Keep the history intact. Multiple coordinators would need a shared atomic claim before acquisition and a durable outcome store to return original results on retries.

Run the offline checks with `pnpm exec tsx --test test/guided.test.ts`.
