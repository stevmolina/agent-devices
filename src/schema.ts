import { z } from "zod";
import { capability, kind, model, os, validTargetModel } from "./provider.js";
const task = z.uuid(),
  lease = z.uuid(),
  key = z.string().regex(/^[a-zA-Z0-9_.-]{1,80}$/);
const destination = {
  os,
  kind,
  model: model
    .optional()
    .describe(
      "iOS simulator: iphone (default), ipad, watch. Android emulator: phone (default), tablet, foldable.",
    ),
};
const target = { ...destination, capabilities: z.array(capability).max(10) };
const invalidModel = {
  message: "Model is incompatible with OS and kind",
  path: ["model"],
};
const expectedProvider = key.optional();
const minutes = z.int().min(1).max(15);
const coordinate = z.int().min(0).max(16000);
const filename = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_-]{0,80}\.(swift|txt|md|js|ts|json)$/);
const action = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("marker"),
    word: z.string().regex(/^[A-Za-z]{1,24}$/),
  }),
  z.strictObject({
    type: z.literal("studio"),
    word: z.string().regex(/^[A-Za-z]{1,24}$/),
  }),
  z.strictObject({ type: z.literal("exec"), cmd: z.string().min(1).max(8192) }),
  z.strictObject({
    type: z.literal("write"),
    path: filename,
    text: z.string().max(65536),
  }),
  z.strictObject({ type: z.literal("read"), path: filename }),
  z.strictObject({ type: z.literal("tap"), x: coordinate, y: coordinate }),
  z.strictObject({ type: z.literal("poster-png") }),
  z.strictObject({ type: z.literal("screen") }),
  z.strictObject({ type: z.literal("inspect") }),
]);
export const schemas = {
  device_plan: z.strictObject(target).refine(validTargetModel, invalidModel),
  task_create: z.strictObject({ goal: z.string().min(1).max(512), key }),
  task_status: z.strictObject({ task }),
  device_acquire: z
    .strictObject({
      task,
      key,
      minutes,
      expectedProvider,
      ...target,
    })
    .refine(validTargetModel, invalidModel),
  device_act: z.strictObject({ task, lease, action }),
  task_checkpoint: z.strictObject({
    task,
    lease,
    ifRevision: z.int().nonnegative(),
    include: z.array(filename).min(1).max(10),
    next: z.enum(["build-ios", "files"]),
  }),
  task_resume: z.strictObject({
    task,
    key,
    minutes,
    expectedProvider,
    ifRevision: z.int().positive(),
    destination: z
      .strictObject(destination)
      .refine(validTargetModel, invalidModel)
      .optional(),
  }),
  device_release: z.strictObject({ task, lease }),
  inbox_read: z.strictObject({ task, lease }),
  artifact_read: z.strictObject({
    task,
    revision: z.int().positive(),
    name: z.union([filename, z.literal("screen")]),
  }),
};
export type Command = keyof typeof schemas;
export type Inputs = { [K in Command]: z.infer<(typeof schemas)[K]> };
