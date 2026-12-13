import { randomUUID } from "node:crypto";
import { marker } from "./marker.js";
import { Operations } from "./operations.js";
import { requireThat, type Kind } from "./provider.js";
import type { Command } from "./schema.js";

export async function scenario(
  ops: Operations,
  owner: string,
  word: string,
  keep: boolean,
  kind: Kind = "vm",
) {
  const source = marker(word).toString();
  const created = await ops.call(owner, "task_create", {
    goal: "Show a marker in a standalone iOS app",
    key: randomUUID(),
  });
  requireThat("task" in created, "NO_TASK");
  const task = created.task;
  const call = (name: Command, args: object) =>
    ops.call(owner, name, { task, ...args });
  async function step<T>(
    name: "device_acquire" | "task_resume",
    args: object,
    run: (lease: string) => Promise<T>,
  ) {
    const allocation = await call(name, { ...args, minutes: 5 });
    requireThat(
      "lease" in allocation && allocation.state === "ready",
      "NOT_READY",
    );
    const { lease } = allocation;
    try {
      return await run(lease);
    } finally {
      const receipt = await call("device_release", { lease });
      requireThat(
        "state" in receipt && receipt.state === "released",
        "CLEANUP_PENDING",
      );
    }
  }
  ops.syntheticInbox(owner, task, true, "A");
  const checkpoint = await step(
    "device_acquire",
    { os: "linux", kind, capabilities: ["files"], key: "edit" },
    async (lease) => {
      const a = await call("inbox_read", { lease });
      requireThat("message" in a && a.message === "A", "INBOX_OFFLINE");
      await call("device_act", {
        lease,
        action: { type: "write", path: "main.swift", text: source },
      });
      const cp = await call("task_checkpoint", {
        lease,
        ifRevision: 0,
        include: ["main.swift"],
        next: "build-ios",
      });
      requireThat("files" in cp && cp.revision === 1, "CHECKPOINT_FAILED");
      return cp.files["main.swift"];
    },
  );
  ops.syntheticInbox(owner, task, keep, "B");
  const inbox = await step(
    "task_resume",
    { ifRevision: 1, key: "build" },
    async (lease) => {
      const b = await call("inbox_read", { lease });
      requireThat(
        "decision" in b &&
          (keep
            ? b.decision === "OK" && b.message === "B" && b.calls === 2
            : b.decision === "DENIED" && b.calls === 1),
        "GRANT_FAILED",
      );
      return { decision: b.decision, calls: b.calls };
    },
  );
  await step("task_resume", { ifRevision: 2, key: "install" }, async () => {});
  const done = await call("task_status", {});
  requireThat(
    "observed" in done && done.observed === word && done.next === "done",
    "VERIFY_FAILED",
  );
  return {
    task,
    checkpoint,
    observed: done.observed,
    inbox,
    leases: done.leases.map((l) => [
      l.provider,
      l.target.os,
      l.target.kind,
      l.state,
    ]),
    screen: done.files.screen,
  };
}
