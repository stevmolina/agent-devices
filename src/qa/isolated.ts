import {
  execFile,
  spawn,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { randomUUID } from "node:crypto";
import { Duplex, Readable, Writable } from "node:stream";
import { z } from "zod";
import { change, result, type Change, type Result } from "./beta.js";
import {
  deadlineMs,
  maxFrameBytes,
  maxResultBytes,
  record,
  records,
  watchCommand,
  type Live,
  type Send,
} from "./watch.js";

export type { Live, Send } from "./watch.js";

// Trusted host only. No shell, host mounts, client image, host env forwarding or pull.
export function dockerWorker(): Duplex {
  const name = "shiply-qa-" + randomUUID();
  const child = spawn("docker", [
    "run",
    "--name",
    name,
    "--rm",
    "--pull=never",
    "-i",
    "--init",
    "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--user=10001:10001",
    "--pids-limit=384",
    "--memory=2g",
    "--memory-swap=2g",
    "--cpus=2",
    "--tmpfs=/tmp:rw,nosuid,nodev,size=512m",
    "--shm-size=256m",
    "--log-driver=none",
    "shiply-qa:beta",
  ]);
  return workerStream(child, () =>
    execFile("docker", ["rm", "-f", name], { timeout: 8000 }, () => {}),
  );
}

export function workerStream(
  child: ChildProcessWithoutNullStreams,
  cleanup: () => void,
): Duplex {
  child.stderr.resume();
  const exit = new Promise<number | null>((done) => {
    child.once("error", () => done(null));
    child.once("close", done);
  });
  let completed = false;
  const output = Readable.from(
    (async function* () {
      for await (const chunk of child.stdout) yield chunk;
      if ((await exit) !== 0) throw Error("Isolated Linux worker exited");
      completed = true;
    })(),
  );
  // A successful child may close stdin before Node drains its last stdout
  // buffers. Let the validated result and process exit decide completion.
  const commands = new Writable({
    write(chunk, _, done) {
      child.stdin.write(chunk, done);
    },
  });
  child.stdin.on("error", (error) => commands.destroy(error));
  const stream = Duplex.from({ readable: output, writable: commands });
  const limit = setTimeout(
    () => stream.destroy(Error("Isolated Linux worker timed out")),
    deadlineMs + 30_000,
  );
  stream.once("close", () => {
    clearTimeout(limit);
    if (completed) return;
    child.kill();
    cleanup();
  });
  return stream;
}

const target = z
  .string()
  .regex(/^web-[a-z]+$/)
  .max(20);
const response = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("active"), target }),
  z.strictObject({ type: z.literal("closed"), target }),
  z.strictObject({
    type: z.literal("frame"),
    target,
    jpeg: z
      .string()
      .max(Math.ceil(maxFrameBytes / 3) * 4)
      .startsWith("/9j/"),
  }),
  z.strictObject({
    type: z.literal("ack"),
    id: z.int().positive(),
    error: z.string().max(120).optional(),
  }),
  z.strictObject({ type: z.literal("result"), value: result }),
]);

export async function isolated(
  input: Change,
  live?: Live,
  connect: () => Duplex = dockerWorker,
): Promise<Result> {
  const start = record({
    type: "start",
    input: change.parse(input),
    live: Boolean(live),
  });
  const stream = connect();
  const limit = setTimeout(
    () => stream.destroy(Error("QA job timed out")),
    deadlineMs + 30_000,
  );
  let id = 0;
  const active = new Map<string, Send>();
  const pending = new Map<
    number,
    { target: string; reply: ReturnType<typeof Promise.withResolvers<void>> }
  >();
  function close(target: string) {
    if (!active.delete(target)) return;
    for (const [id, command] of pending) {
      if (command.target !== target) continue;
      pending.delete(id);
      command.reply.reject(Error("Profile is closed"));
    }
    live?.active(target, null);
  }
  try {
    let completed: Result | undefined;
    stream.write(start);
    for await (const item of records(stream, maxResultBytes)) {
      if (completed) throw Error("Unexpected data after result");
      const event = response.parse(item);
      if (event.type === "result") completed = event.value;
      if (!live) continue;
      switch (event.type) {
        case "active": {
          if (active.has(event.target) || active.size >= 2)
            throw Error("Unexpected active profile");
          const send: Send = async (action, x, y) => {
            if (active.get(event.target) !== send || stream.destroyed)
              throw Error("Profile is closed");
            if (pending.size >= 16 || stream.writableNeedDrain)
              throw Error("QA worker is busy");
            const command = watchCommand.parse({
              type: "command",
              id: id + 1,
              target: event.target,
              action,
              x,
              y,
            });
            const reply = Promise.withResolvers<void>();
            id = command.id;
            pending.set(id, { target: event.target, reply });
            stream.write(record(command));
            return reply.promise;
          };
          active.set(event.target, send);
          live.active(event.target, send);
          break;
        }
        case "closed":
          close(event.target);
          break;
        case "frame":
          if (active.has(event.target)) live.frame(event.target, event.jpeg);
          break;
        case "ack": {
          const command = pending.get(event.id);
          if (!command) break;
          pending.delete(event.id);
          if (event.error) command.reply.reject(Error(event.error));
          else command.reply.resolve();
          break;
        }
      }
    }
    if (!completed) throw Error("Missing QA worker result");
    return completed;
  } catch {
    throw Error("Isolated Linux run failed");
  } finally {
    clearTimeout(limit);
    stream.destroy();
    for (const target of active.keys()) close(target);
  }
}
