import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { linuxReport } from "../src/qa/linux-report.js";
import { needsRetry } from "../src/qa/linux-first.js";
import { change, result } from "../src/qa/beta.js";
import {
  deadlineMs,
  maxCommandBytes,
  record,
  records,
  watchCommand,
  type Live,
  type Send,
} from "../src/qa/watch.js";

process.umask(0o077);
process.env.DEVICES_ZERO_COST = "1";

const input = records(process.stdin, maxCommandBytes);
const start = z
  .strictObject({
    type: z.literal("start"),
    input: change,
    live: z.boolean(),
  })
  .parse((await input.next()).value);
const disconnected = new AbortController();
const signal = AbortSignal.any([
  AbortSignal.timeout(deadlineMs),
  disconnected.signal,
]);
const send = (event: unknown) => process.stdout.write(record(event));
process.stdout.on("error", () => disconnected.abort());
const active = new Map<string, Send>();
const live: Live | undefined = start.live
  ? {
      active(target, control) {
        if (control) {
          active.set(target, control);
          send({ type: "active", target });
        } else {
          active.delete(target);
          send({ type: "closed", target });
        }
      },
      frame(target, jpeg) {
        if (!process.stdout.writableLength)
          send({ type: "frame", target, jpeg });
      },
    }
  : undefined;
const pending = new Set<number>();
const commands = (async () => {
  for await (const item of input) {
    const { id, target, action, x, y } = watchCommand.parse(item);
    if (pending.has(id) || pending.size >= 16)
      throw Error("Invalid control queue");
    const control = active.get(target);
    if (!control) {
      send({ type: "ack", id, error: "Profile is not active" });
      continue;
    }
    pending.add(id);
    void control(action, x, y)
      .then(
        () => send({ type: "ack", id }),
        (error: Error) =>
          send({ type: "ack", id, error: error.message.slice(0, 120) }),
      )
      .finally(() => pending.delete(id));
  }
})()
  .catch(() => {})
  .finally(() => disconnected.abort());

try {
  const { run, folder, plan } = await linuxReport(
    "/tmp/runs",
    { ...start.input, user: "fixture", dailyCents: 12 },
    () => [],
    signal,
    live,
  );
  signal.throwIfAborted();
  const read = (path: string) =>
    readFileSync(join(folder, path)).toString("base64");
  const profiles = run.cells.map((cell) => {
    const a = cell.attempts[0];
    return {
      target: cell.target,
      engine: cell.environment?.engine ?? "unavailable",
      passed: !needsRetry(cell),
      checks: a?.checks.filter((c) => c.status === "matched").length ?? 0,
      video: a?.video ? read(a.video) : null,
      shots:
        a?.steps.flatMap((s) =>
          s.screenshot ? [{ step: s.id, data: read(s.screenshot) }] : [],
        ) ?? [],
    };
  });
  const value = result.parse({
    revision: run.app.revision,
    status: plan.status,
    minutes: plan.minutes,
    cents: plan.cents,
    profiles,
  });
  await new Promise<void>((done, fail) =>
    process.stdout.write(record({ type: "result", value }), (error) =>
      error ? fail(error) : done(),
    ),
  );
} finally {
  process.stdin.destroy();
  await commands;
}
