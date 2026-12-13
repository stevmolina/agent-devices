import { z } from "zod";
import { createDevices } from "../studio/preview/profiles.js";
const models = new Set<string>(createDevices(null).map((d) => d.model));
const model = z.string().refine((m) => models.has(m));
const name = z.string().trim().min(1).max(120);
const preview = z.strictObject({
  id: z.uuid(),
  name,
  model,
  url: z
    .string()
    .max(4096)
    .refine((s) => {
      const u = URL.parse(s);
      return (
        !s || !!(u && u.protocol === "https:" && !u.username && !u.password)
      );
    })
    .optional(),
  updated: z.int().optional(),
  builtin: z.boolean().optional(),
});
const result = z
  .object({
    status: z.enum(["Passed", "Failed", "Skipped", "Blocked", "Not run"]),
    actual: z.string(),
    video: z.string().optional(),
    second: z.number().nonnegative().nullish(),
  })
  .passthrough();
const named = z.object({ name: z.string().min(1) }).passthrough();
const report = z
  .object({
    runs: z
      .array(
        z
          .object({
            id: z.string(),
            revision: z.string(),
            duration: z.string(),
            finishedAt: z
              .string()
              .refine((s) => Number.isFinite(Date.parse(s))),
            targets: z
              .array(
                named.extend({ type: z.string(), environment: z.string() }),
              )
              .min(1),
            apps: z
              .array(
                named.extend({
                  cases: z
                    .array(
                      named.extend({
                        expected: z.string(),
                        steps: z.array(z.string()).min(1),
                        results: z.array(result.nullable()),
                      }),
                    )
                    .min(1),
                }),
              )
              .min(1),
          })
          .passthrough(),
      )
      .min(1),
  })
  .passthrough();
export const selection = z.array(model).min(1).max(7);
export const workspace = z
  .strictObject({
    workspace: name,
    current: z.int().nonnegative(),
    projects: z
      .array(
        z.strictObject({
          id: z.uuid(),
          name,
          templates: z.array(preview).min(1),
          builds: z.array(preview),
          sandboxes: z.array(
            preview.extend({
              started: z.int(),
              browser: name.optional(),
              ended: z.int().optional(),
            }),
          ),
          max: z.int().min(1).max(50),
          budget: z.number().min(0).max(100000),
          report: report.optional(),
          clips: z
            .array(z.strictObject({ name: z.string().max(512), id: z.uuid() }))
            .optional(),
        }),
      )
      .min(1)
      .max(100),
  })
  .refine((w) => w.current < w.projects.length);
