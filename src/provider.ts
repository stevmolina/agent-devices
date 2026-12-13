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
export const capability = z.enum([
  "exec",
  "files",
  "build-ios",
  "install",
  "screen",
  "inspect",
  "tap",
]);
export type OS = z.infer<typeof os>;
export type Kind = z.infer<typeof kind>;
export type Capability = z.infer<typeof capability>;
export type Target = { os: OS; kind: Kind; capabilities: Capability[] };
export type Action =
  | { type: "exec"; cmd: string }
  | { type: "write"; path: string; data: Buffer }
  | { type: "read"; path: string }
  | { type: "build-ios"; source: Buffer; seed?: Buffer }
  | { type: "install"; bundle: Buffer; appId: string }
  | { type: "poster-png" }
  | { type: "screen" }
  | { type: "inspect" }
  | { type: "tap"; x: number; y: number };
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
  release(id: string): Promise<boolean>;
  reconcile?(key: string): Promise<string | undefined>;
}
export class BookingConflict extends Error {}
export class Fault extends Error {}
export function requireThat(value: unknown, code: string): asserts value {
  if (!value) throw new Fault(code);
}
export function needs(a: Action): Capability {
  return a.type === "write" || a.type === "read" || a.type === "poster-png"
    ? "files"
    : a.type;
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
  plan({ os, kind, capabilities }: Target) {
    const route = this.routes[os + "." + kind];
    return [...this.entries.values()].flatMap((p) =>
      p.targets.map((t) => {
        const reason =
          t.os !== os || t.kind !== kind
            ? "wrong OS or kind"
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
