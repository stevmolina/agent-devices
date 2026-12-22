import { androidNeeds } from "./provider.js";
import { guidedSchema } from "./guided.js";
import { simulatorUrl as url } from "./simulator-url.js";
import { z } from "zod";
import { routingStrategies } from "./routing.js";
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
const target = {
  ...destination,
  capabilities: z.array(capability).max(10),
  android: androidNeeds.optional(),
};
const androidOnly = ({ os, android }: { os: string; android?: object }) =>
  !android || os === "android";
const notAndroid = {
  message: "android needs require os android",
  path: ["android"],
};
const invalidModel = {
  message: "Model is incompatible with OS and kind",
  path: ["model"],
};
const expectedProvider = key.optional();
const routing = {
  strategy: z.enum(routingStrategies).optional(),
  maxCents: z.int().nonnegative().optional(),
  idleSeconds: z.int().min(0).max(900).optional(),
  expectedSeconds: z.int().min(1).max(900).optional(),
  quoteId: z
    .string()
    .regex(/^[A-Za-z0-9_.-]{1,128}$/)
    .optional(),
};
const minutes = z.int().min(1).max(15);
const coordinate = z.int().min(0).max(16000);
const filename = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_-]{0,80}\.(swift|txt|md|js|ts|json)$/);
// Own-Mac files go by path. Bytes travel as base64, up to 135 KB per call.
const machinePath = z
  .string()
  .min(1)
  .max(1024)
  .refine((path) => !path.includes("\0"));
const base64 = z
  .string()
  .max(180000)
  .refine(
    (text) => text.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(text),
  );
const appId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/);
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
  z.strictObject({
    type: z.literal("upload"),
    path: machinePath,
    base64,
    append: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal("download"), path: machinePath }),
  z.strictObject({
    type: z.literal("drag"),
    x: coordinate,
    y: coordinate,
    endX: coordinate,
    endY: coordinate,
    duration: z.int().min(50).max(2000),
  }),
  z.strictObject({ type: z.literal("tap"), x: coordinate, y: coordinate }),
  z.strictObject({ type: z.literal("poster-png") }),
  z.strictObject({ type: z.literal("screen") }),
  z.strictObject({ type: z.literal("inspect") }),
  z.strictObject({ type: z.literal("elements") }),
  z.strictObject({ type: z.literal("info") }),
  z.strictObject({ type: z.literal("install-url"), url, appId }),
  z.strictObject({ type: z.literal("launch"), appId }),
  z.strictObject({ type: z.literal("open-url"), url }),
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
    type: z.literal("scroll"),
    direction: z.enum(["up", "down", "left", "right"]),
    amount: z.int().min(1).max(5000),
    x: coordinate,
    y: coordinate,
  }),
  z.strictObject({
    type: z.literal("record"),
    state: z.enum(["start", "stop"]),
  }),
]);
export const schemas = {
  task_run: guidedSchema,
  device_plan: z
    .strictObject({
      ...target,
      task: task.optional(),
      minutes: minutes.optional(),
      expectedProvider,
      ...routing,
    })
    .refine(validTargetModel, invalidModel)
    .refine(androidOnly, notAndroid),
  task_create: z.strictObject({ goal: z.string().min(1).max(512), key }),
  task_status: z.strictObject({ task }),
  device_acquire: z
    .strictObject({
      task,
      key,
      minutes,
      expectedProvider,
      ...target,
      ...routing,
      open: z
        .union([
          z.strictObject({ app: z.literal("huerta") }),
          z.strictObject({ url }),
        ])
        .optional()
        .describe("Linux browser only: what to show first."),
    })
    .refine(validTargetModel, invalidModel)
    .refine(androidOnly, notAndroid),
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
    ...routing,
  }),
  device_release: z.strictObject({ task, lease }),
  inbox_read: z.strictObject({ task, lease }),
  artifact_read: z.strictObject({
    task,
    revision: z.int().positive(),
    name: z.union([filename, z.literal("screen")]),
  }),
  session_list: z.strictObject({ limit: z.int().min(1).max(50).optional() }),
  session_get: z.strictObject({ task, lease }),
};
export type Command = keyof typeof schemas;
export type Inputs = { [K in Command]: z.infer<(typeof schemas)[K]> };
