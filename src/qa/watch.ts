import type { Readable } from "node:stream";
import { z } from "zod";

export type WatchAction = "pause" | "resume" | "tap" | "heartbeat";
export type Send = (
  action: WatchAction,
  x?: number,
  y?: number,
) => Promise<void>;
export type Live = {
  frame(target: string, jpeg: string): void;
  active(target: string, send: Send | null): void;
};

export const deadlineMs = 300_000;
export const maxFrameBytes = 180 * 1024;
export const maxCommandBytes = 8192;
export const maxResultBytes = 40 * 1024 * 1024;
export const watchCommand = z
  .strictObject({
    type: z.literal("command"),
    id: z.int().positive(),
    target: z
      .string()
      .regex(/^web-[a-z]+$/)
      .max(20),
    action: z.enum(["pause", "resume", "tap", "heartbeat"]),
    x: z.number().min(0).max(1).optional(),
    y: z.number().min(0).max(1).optional(),
  })
  .refine(({ action, x, y }) =>
    action === "tap"
      ? x !== undefined && y !== undefined
      : x === undefined && y === undefined,
  );

export function record(value: unknown) {
  return JSON.stringify(value) + "\n";
}

// Bound each record independently, including a partial record from a dead peer.
export async function* records(stream: Readable, maxBytes: number) {
  let parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    for (let start = 0; start < bytes.length;) {
      const newline = bytes.indexOf(10, start);
      const end = newline === -1 ? bytes.length : newline;
      const part = bytes.subarray(start, end);
      size += part.length;
      if (size > maxBytes) throw Error("QA worker record too large");
      if (part.length) parts.push(part);
      start = end + 1;
      if (newline !== -1) {
        const line = Buffer.concat(parts, size).toString("utf8");
        parts = [];
        size = 0;
        yield JSON.parse(line) as unknown;
      }
    }
  }
  if (size) throw Error("Incomplete QA worker record");
}
