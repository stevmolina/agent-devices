import { z } from "zod";
import { browser } from "../provider.js";
import { tcpMessage } from "./tunnel.js";
import { maxFrameBytes } from "./watch.js";

// Newline-delimited JSON over stdio between the coordinator and one container.

export const maxLeaseMs = 15 * 60_000;
// The coordinator releases first. This is the worker's own margin past it.
export const marginMs = 30_000;
export const maxRecordBytes = 512 * 1024;
export const videoChunkBytes = 256 * 1024;
export const maxVideoBytes = 24 * 1024 * 1024;
export const maxTextBytes = 64 * 1024;

export const open = z.union([
  z.strictObject({ app: z.literal("huerta") }),
  z.strictObject({ url: z.url({ protocol: /^https?$/ }).max(2048) }),
]);
export type Open = z.infer<typeof open>;

const coordinate = z.int().min(0).max(16000);
export const input = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("tap"), x: coordinate, y: coordinate }),
  z.strictObject({
    type: z.literal("drag"),
    x: coordinate,
    y: coordinate,
    endX: coordinate,
    endY: coordinate,
    duration: z.int().min(50).max(2000),
  }),
  z.strictObject({
    type: z.literal("scroll"),
    direction: z.enum(["up", "down", "left", "right"]),
    amount: z.int().min(1).max(5000),
    x: coordinate,
    y: coordinate,
  }),
  z.strictObject({
    type: z.literal("type"),
    text: z.string().min(1).max(2000),
  }),
  z.strictObject({
    type: z.literal("press-key"),
    key: z.string().regex(/^[a-z0-9]{1,12}$/),
    modifier: z.enum(["command", "shift"]).optional(),
  }),
  z.strictObject({
    type: z.literal("open-url"),
    url: z.url({ protocol: /^https?$/ }).max(2048),
  }),
  z.strictObject({ type: z.literal("inspect") }),
  z.strictObject({ type: z.literal("elements") }),
  z.strictObject({ type: z.literal("info") }),
]);
export type Input = z.infer<typeof input>;

const id = z.int().positive();
export const toWorker = z.union([
  z.strictObject({
    type: z.literal("start"),
    browser,
    open,
    deadlineMs: z
      .int()
      .positive()
      .max(maxLeaseMs + marginMs),
  }),
  z.strictObject({ type: z.literal("command"), id, action: input }),
  z.strictObject({ type: z.literal("stop") }),
  tcpMessage,
]);
export type ToWorker = z.infer<typeof toWorker>;

// The worker renders untrusted pages, so the coordinator checks every record.
export const fromWorker = z.union([
  z.strictObject({
    type: z.literal("ready"),
    width: z.int().positive().max(4000),
    height: z.int().positive().max(4000),
  }),
  z.strictObject({
    type: z.literal("frame"),
    jpeg: z
      .string()
      .max(Math.ceil(maxFrameBytes / 3) * 4)
      .startsWith("/9j/"),
  }),
  z.strictObject({
    type: z.literal("ack"),
    id,
    text: z.string().max(maxTextBytes).optional(),
    error: z.string().max(120).optional(),
  }),
  z.strictObject({
    type: z.literal("video"),
    data: z.string().max(Math.ceil(videoChunkBytes / 3) * 4),
  }),
  z.strictObject({
    type: z.literal("done"),
    mime: z.enum(["video/mp4", "video/webm"]).nullable(),
  }),
  tcpMessage,
]);
export type FromWorker = z.infer<typeof fromWorker>;
