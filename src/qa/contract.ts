import { simulatorUrl as publicUrl } from "../simulator-url.js";
import { z } from "zod";

// Shared by the QA engine, drivers, report and UI. Change it only together.
export const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
export const platform = z.enum(["web", "android", "ios"]);
export const target = z.enum([
  "web-chromium",
  "web-firefox",
  "web-webkit",
  "web-compact", // Chromium with a compact phone viewport
  "web-pixel", // Chromium with a phone profile, not an Android device
  "web-iphone", // WebKit with a phone profile, not an iPhone
  "android-emulator",
  "ios-simulator", // Cloud iPhone simulator. Each attempt books a session.
]);
export type Platform = z.infer<typeof platform>;
export type Target = z.infer<typeof target>;
export const platformOf = (t: Target): Platform =>
  t === "android-emulator" ? "android" : t === "ios-simulator" ? "ios" : "web";

// Commands are argv arrays and run on this computer without a shell.
const command = z.strictObject({
  argv: z.array(z.string().min(1)).min(1),
  cwd: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  timeoutMs: z.int().positive().max(1_800_000).optional(),
});
export type Command = z.infer<typeof command>;
export const app = z.strictObject({
  id,
  name: z.string().min(1),
  revision: z.string().regex(/^[0-9a-f]{40}$/),
  launch: z
    .strictObject({
      web: z
        .strictObject({
          // Runs before every attempt to restore the same synthetic data.
          reset: z.array(command).default([]),
          // Long-running server. Omit it when the URL is already served.
          start: command.optional(),
          url: z.url(),
        })
        .optional(),
      android: z
        .strictObject({
          reset: z.array(command).default([]),
          start: command.optional(),
          // Page to open in Chrome, or an app to install.
          url: z.url({ protocol: /^https?$/ }).optional(),
          apk: z.string().optional(),
          packageName: z.string().optional(),
          activity: z.string().optional(),
          // adb reverse ports, so the app can reach a server on this computer.
          // The port of a local url is added on its own.
          reversePorts: z.array(z.int().min(1).max(65535)).default([]),
        })
        .refine(
          (l) =>
            l.url
              ? !l.apk && !l.packageName && !l.activity
              : l.apk && l.packageName,
          "Set either url, or apk and packageName",
        )
        .optional(),
      // The simulator runs in the cloud, so every address must be public.
      ios: z
        .strictObject({
          reset: z.array(command).default([]),
          start: command.optional(),
          // Page to open in Safari, or a simulator app archive to install.
          url: publicUrl.optional(),
          app: z
            .strictObject({
              url: publicUrl,
              bundleId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/),
            })
            .optional(),
        })
        .refine((l) => !l.url !== !l.app, "Set either url or app")
        .optional(),
    })
    .refine((l) => l.web || l.android || l.ios, "Add at least one platform"),
});
export type App = z.infer<typeof app>;

// Strings in actions and expected values may contain ${data.name}.
export const locator = z.strictObject({
  by: z.enum(["role", "label", "text", "testId", "css", "resourceId"]),
  value: z.string().min(1),
  name: z.string().optional(), // accessible name, for role
  exact: z.boolean().default(true),
  nth: z.int().min(0).optional(),
});
export type Locator = z.infer<typeof locator>;
export const action = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("goto"), path: z.string() }),
  z.strictObject({ type: z.literal("tap"), on: locator }),
  z.strictObject({ type: z.literal("fill"), on: locator, text: z.string() }),
  z.strictObject({ type: z.literal("clear"), on: locator }),
  z.strictObject({ type: z.literal("press"), key: z.string() }),
  z.strictObject({
    type: z.literal("scroll"),
    on: locator.optional(),
    direction: z.enum(["up", "down", "left", "right"]),
    screens: z.number().positive().max(20),
  }),
  z.strictObject({ type: z.literal("back") }),
  // Reload the page, or stop and reopen the app. Keeps saved data.
  z.strictObject({ type: z.literal("relaunch") }),
  z.strictObject({
    type: z.literal("waitFor"),
    on: locator,
    state: z.enum(["visible", "hidden"]),
    timeoutMs: z.int().positive().max(120_000).default(15_000),
  }),
]);
export type Action = z.infer<typeof action>;
export const observation = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("visible"), on: locator }), // boolean
  z.strictObject({ type: z.literal("count"), on: locator }), // number
  z.strictObject({ type: z.literal("text"), on: locator }), // string or null
  z.strictObject({ type: z.literal("value"), on: locator }), // string or null
  // Text of the topmost match inside the viewport. Checks scroll position.
  z.strictObject({ type: z.literal("firstInView"), on: locator }),
]);
export type Observation = z.infer<typeof observation>;
export const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export type Scalar = z.infer<typeof scalar>;

const recipe = z.strictObject({
  steps: z.record(id, z.array(action).min(1)), // step id to actions
  checks: z.record(id, observation), // check id to observation
});
export const testCase = z
  .strictObject({
    id,
    appId: id,
    title: z.string().min(1),
    goal: z.string().min(1),
    data: z.record(z.string(), scalar).default({}),
    steps: z.array(z.strictObject({ id, title: z.string().min(1) })).min(1),
    checks: z
      .array(
        z.strictObject({
          id,
          title: z.string().min(1),
          afterStep: id,
          expected: scalar,
        }),
      )
      .min(1),
    // Same goal and checks everywhere. Only how to do each step differs.
    recipes: z.partialRecord(platform, recipe),
  })
  .superRefine((c, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: "custom", message });
    const steps = c.steps.map((s) => s.id),
      checks = c.checks.map((x) => x.id);
    if (new Set(steps).size !== steps.length) fail("Duplicate step id");
    if (new Set(checks).size !== checks.length) fail("Duplicate check id");
    for (const x of c.checks)
      if (!steps.includes(x.afterStep)) fail(`Unknown step ${x.afterStep}`);
    if (!Object.keys(c.recipes).length) fail("Add at least one recipe");
    for (const [p, r] of Object.entries(c.recipes)) {
      const same = (a: string[], b: string[]) =>
        a.length === b.length && a.every((v) => b.includes(v));
      if (!same(steps, Object.keys(r.steps))) fail(`${p}: steps do not match`);
      if (!same(checks, Object.keys(r.checks)))
        fail(`${p}: checks do not match`);
    }
  });
export type TestCase = z.infer<typeof testCase>;

// passed: every check matched. failed: the app gave a different value.
// blocked: setup or an action failed, so there is no verdict about the app.
// skipped: excluded on purpose, or the case has no recipe for the platform.
export const verdict = z.enum(["passed", "failed", "blocked", "skipped"]);
export type Verdict = z.infer<typeof verdict>;
export type Environment = {
  platform: Platform;
  os: string;
  engine: string; // browser and version, or Android version
  device: string;
  kind: "browser" | "browser-emulation" | "emulator" | "simulator";
  viewport: { width: number; height: number };
  locale: string;
};
// Every *Ms is milliseconds from the start of the attempt's video.
// Every path is relative to the run folder.
export type StepResult = {
  id: string;
  startMs: number;
  endMs: number;
  status: "done" | "blocked" | "not-run";
  screenshot?: string;
  error?: string;
};
export type CheckResult = {
  id: string;
  expected: Scalar;
  actual?: Scalar; // absent when it was never observed
  status: "matched" | "mismatched" | "not-run";
  atMs?: number;
};
export type Attempt = {
  number: number;
  verdict: Verdict;
  startedAt: string;
  steps: StepResult[];
  checks: CheckResult[];
  video?: string;
  videoDigest?: string;
  reason?: string;
};
export function sameFailure(attempts: Attempt[]) {
  const mismatches = (a: Attempt) =>
    a.checks
      .filter((c) => c.status === "mismatched")
      .map((c) => [c.id, c.expected, c.actual]);
  const first = attempts[0];
  return (
    attempts.length === 3 &&
    !!first &&
    mismatches(first).length > 0 &&
    attempts.every(
      (a) =>
        a.verdict === "failed" &&
        JSON.stringify(mismatches(a)) === JSON.stringify(mismatches(first)),
    )
  );
}
export type Cell = {
  caseId: string;
  target: Target;
  status: "queued" | "running" | "finished";
  verdict?: Verdict; // of the first attempt
  // Reproduction requires the same mismatch across all three attempts.
  reproduction?: "reproducible" | "intermittent" | "unconfirmed";
  evidenceComplete: boolean; // every attempt has a playable video
  environment?: Environment;
  attempts: Attempt[];
  reason?: string;
};
export type Run = {
  id: string;
  status: "running" | "finished" | "interrupted";
  startedAt: string;
  finishedAt?: string;
  app: App; // frozen copy
  cases: TestCase[]; // frozen copies
  targets: Target[];
  repeatOf?: string;
  cells: Cell[];
};

// Thrown by drivers when an action or setup cannot complete.
export class Blocked extends Error {}
export interface Session {
  environment: Environment;
  videoStartedAt: number; // Date.now() at the first video frame
  act(action: Action): Promise<void>; // throws Blocked
  // Missing elements give false, 0 or null. They never throw.
  observe(observation: Observation): Promise<Scalar>;
  screenshot(path: string): Promise<void>;
  betweenSteps?(holdMs: number): Promise<void>;
  // Always releases resources. Resolves to whether the video was written.
  close(): Promise<{ video: boolean }>;
}
export interface Driver {
  platform: Platform;
  // Fresh profile or cleared app data each time. The engine runs reset and start.
  open(input: {
    target: Target;
    app: App;
    videoPath: string; // absolute, .webm for web and .mp4 for phones
    signal: AbortSignal;
  }): Promise<Session>;
}

export type Failure = {
  caseId: string;
  target: Target;
  reproduction: NonNullable<Cell["reproduction"]>;
  attempt: number;
  stepId: string;
  checkId: string;
  expected: Scalar;
  actual: Scalar;
  video?: string;
  atMs: number;
};
export type Report = {
  run: Omit<Run, "cases" | "cells">;
  counts: Record<Verdict | "queued" | "running" | "incompleteEvidence", number>;
  rows: { caseId: string; title: string; cells: Cell[] }[];
  failures: Failure[];
  // Same case, data and revision, with at least one pass and one failure.
  differences: { caseId: string; passed: Target[]; failed: Target[] }[];
  summary: string; // short text for chat
};
export type Comparison = {
  before: { run: string; revision: string };
  after: { run: string; revision: string };
  // False when cases, data, recipes or environments differ. Then never "fixed".
  comparable: boolean;
  differencesInSetup: string[];
  cells: {
    caseId: string;
    target: Target;
    // fixed needs a reproducible failure before and a pass with video after.
    outcome: "fixed" | "still-failing" | "broken" | "passing" | "inconclusive";
    checks: { id: string; expected: Scalar; before?: Scalar; after?: Scalar }[];
    beforeVideo?: string; // relative to the QA data folder
    afterVideo?: string;
    steps: { id: string; beforeMs?: number; afterMs?: number }[];
  }[];
  summary: string;
};

export const schemas = {
  qa_app_add: app,
  qa_case_save: testCase,
  qa_run: z.union([
    z.strictObject({
      appId: id,
      revision: app.shape.revision,
      caseIds: z.array(id).min(1),
      targets: z.array(target).min(1),
    }),
    // Same frozen cases and targets. Only the app revision may change.
    z.strictObject({
      repeatOf: id,
      revision: app.shape.revision.optional(),
      caseIds: z.array(id).min(1).optional(),
      targets: z.array(target).min(1).optional(),
    }),
  ]),
  qa_report: z.strictObject({ runId: id }),
  qa_compare: z.strictObject({ beforeRunId: id, afterRunId: id }),
};
// Implemented in report.ts as pure functions over saved runs.
export type BuildReport = (run: Run) => Report;
export type CompareRuns = (before: Run, after: Run) => Comparison;
