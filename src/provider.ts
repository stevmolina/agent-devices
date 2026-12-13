import { z } from "zod";
export const os = z.enum(["linux", "macos", "ios", "android", "windows"]);
export const kind = z.enum([
  "vm",
  "sandbox",
  "simulator",
  "emulator",
  "physical",
  "container",
]);
const iosModels = ["iphone", "ipad", "watch"] as const;
const androidModels = ["phone", "tablet", "foldable"] as const;
export const model = z.enum([...iosModels, ...androidModels]);
export const capability = z.enum([
  "exec",
  "files",
  "build-ios",
  "install",
  "screen",
  "inspect",
  "tap",
  "input",
  "record",
]);
export type OS = z.infer<typeof os>;
export type Kind = z.infer<typeof kind>;
export type Model = z.infer<typeof model>;
export type Capability = z.infer<typeof capability>;
export type Target = {
  os: OS;
  kind: Kind;
  model?: Model;
  capabilities: Capability[];
};

function modelsFor({ os, kind }: Pick<Target, "os" | "kind">) {
  if (os === "ios" && kind === "simulator") return iosModels;
  if (os === "android" && kind === "emulator") return androidModels;
  return [];
}

export function validTargetModel(
  target: Pick<Target, "os" | "kind" | "model">,
) {
  return (
    target.model === undefined ||
    modelsFor(target).some((model) => model === target.model)
  );
}

export function targetMatches(requested: Target, available: Target): boolean {
  return (
    requested.os === available.os &&
    requested.kind === available.kind &&
    (requested.model ?? modelsFor(requested)[0]) ===
      (available.model ?? modelsFor(available)[0])
  );
}

export type Action =
  | { type: "exec"; cmd: string }
  | { type: "write"; path: string; data: Buffer }
  | { type: "read"; path: string }
  | { type: "build-ios"; source: Buffer; seed?: Buffer }
  | { type: "install"; bundle: Buffer; appId: string }
  | { type: "poster-png" }
  | { type: "screen" }
  | { type: "inspect" }
  | {
      type: "drag";
      x: number;
      y: number;
      endX: number;
      endY: number;
      duration: number;
    }
  | { type: "tap"; x: number; y: number }
  // Automation of an iPhone or iPad simulator.
  | { type: "elements" }
  | { type: "info" }
  | { type: "install-url"; url: string; appId: string }
  | { type: "launch"; appId: string }
  | { type: "open-url"; url: string }
  | { type: "type"; text: string }
  | { type: "press-key"; key: string; modifier?: "command" | "shift" }
  | {
      type: "scroll";
      direction: "up" | "down" | "left" | "right";
      amount: number;
      x: number;
      y: number;
    }
  | { type: "record"; state: "start" | "stop" };
export type Result = { data?: Buffer; text?: string; exitCode?: number };
export interface Provider {
  id: string;
  targets: Target[];
  // A live adapter binds its leases to one credential and calls dispatch
  // immediately before sending create. Other adapters start as pending.
  accountTag?: string;
  acquire(input: {
    target: Target;
    key: string;
    minutes: number;
    dispatch?: () => void;
  }): Promise<string>;
  act(id: string, action: Action): Promise<Result>;
  connect?(id: string, session: string, sdp: string): Promise<string>;
  interact?(
    id: string,
    session: string,
    ticket: string,
    action: Action,
  ): Promise<void>;
  release(id: string): Promise<boolean>;
  reconcile?(key: string): Promise<string | undefined>;
}
export class BookingConflict extends Error {}
export class Fault extends Error {}
export function requireThat(value: unknown, code: string): asserts value {
  if (!value) throw new Fault(code);
}
export function needs(a: Action): Capability {
  switch (a.type) {
    case "write":
    case "read":
    case "poster-png":
      return "files";
    case "elements":
    case "info":
      return "inspect";
    case "install-url":
      return "install";
    case "drag":
    case "launch":
    case "open-url":
    case "type":
    case "press-key":
    case "scroll":
      return "input";
    default:
      return a.type;
  }
}
export class Registry {
  private entries = new Map<string, Provider>();
  constructor(
    providers: Provider[],
    private routes: Record<string, string> = {},
  ) {
    for (const p of providers) {
      requireThat(!this.entries.has(p.id), "DUPLICATE_PROVIDER");
      this.entries.set(p.id, p);
    }
  }
  get(id: string) {
    const p = this.entries.get(id);
    requireThat(p, "PROVIDER_UNAVAILABLE");
    return p;
  }
  plan(requested: Target) {
    const { os, kind, capabilities } = requested;
    const route = this.routes[os + "." + kind];
    return [...this.entries.values()].flatMap((p) =>
      p.targets.map((t) => {
        const reason =
          t.os !== os || t.kind !== kind
            ? "wrong OS or kind"
            : !targetMatches(requested, t)
              ? "wrong model"
              : route && p.id !== route
                ? "disabled by route"
                : capabilities.some((c) => !t.capabilities.includes(c))
                  ? "missing capability"
                  : null;
        return { provider: p.id, target: t, reason };
      }),
    );
  }
  select(t: Target) {
    const match = this.plan(t).find((m) => !m.reason);
    requireThat(match, "UNSUPPORTED_TARGET");
    return match;
  }
}
