import { z } from "zod";
import { browsers } from "./humboldt.js";
import { destinations } from "./linux-first.js";

export const change = z.strictObject({
  changes: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(180)
        .regex(/^[\w. /-]+$/)
        .refine((v) => !v.startsWith("/") && !v.split("/").includes("..")),
    )
    .min(1)
    .max(24),
  iosBuildReady: z.boolean(),
});
export type Change = z.infer<typeof change>;
export function estimate(input: Change) {
  const jobs = destinations(input.changes, input.iosBuildReady).map(
    ({ target, why }) => ({ os: target.os, kind: target.kind, why }),
  );
  return { jobs, minutes: jobs.length * 2, cents: jobs.length * 4 };
}
export const result = z.strictObject({
  revision: z.string().regex(/^[a-f0-9]{40}$/),
  status: z.enum(["linux-only", "simulated", "stopped"]),
  minutes: z.int().min(0).max(6),
  cents: z.int().min(0).max(12),
  profiles: z
    .array(
      z.strictObject({
        target: z.string().regex(/^web-[a-z]+$/),
        engine: z.string().max(120),
        passed: z.boolean(),
        checks: z.number().int().min(0).max(11),
        video: z.string().nullable(),
        shots: z
          .array(
            z.object({ step: z.string().regex(/^[a-z]+$/), data: z.string() }),
          )
          .max(8),
      }),
    )
    .length(6)
    .refine((list) => browsers.every((t) => list.some((p) => p.target === t))),
});
export type Result = z.infer<typeof result>;
