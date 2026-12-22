import { z } from "zod";
import {
  planOffers,
  selectOffer,
  type Rate,
  type RoutingOptions,
} from "./routing.js";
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
export const browser = z.enum([
  "chromium",
  "firefox",
  "webkit",
  "pixel",
  "iphone",
  "compact",
]);
export type Browser = z.infer<typeof browser>;
export type Target = {
  os: OS;
  kind: Kind;
  model?: Model;
  // Which browser a Linux container runs. A phone-sized window is still Linux.
  browser?: Browser;
  // One exact device of a linked computer.
  device?: string;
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
    normalizedModel(requested) === normalizedModel(available) &&
    // A request without a browser or a device matches any.
    (requested.browser === undefined ||
      requested.browser === available.browser) &&
    (requested.device === undefined || requested.device === available.device)
  );
}

export function normalizedModel(target: Target) {
  return target.model ?? modelsFor(target)[0];
}

export type Action =
  | { type: "exec"; cmd: string }
  | { type: "write"; path: string; data: Buffer }
  | { type: "read"; path: string }
  // Own-Mac only: any path on the Mac, up to 32 MiB.
  | { type: "upload"; path: string; data: Buffer; append?: boolean }
  | { type: "download"; path: string }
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
  // iPhone and iPad automation. Android also supports type and record when probed.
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
  privateOwner?: string;
  availability?(
    target: Target,
    ownAllocation?: string,
  ): "available" | "saturated" | "unavailable" | "unknown";
  rate?(target: Target): Rate | undefined;
  metrics?(target: Target): { startupMs?: number; reliability?: number };
  observe?(target: Target, startupMs: number, success: boolean): void;
  actualCents?(remote: string): Promise<number | undefined>;
  metered?: boolean;
  // Billed to the signed-in person's own account and present only in their
  // registry. Never metered against the shared budget.
  personal?: boolean;
  // Costs nothing to anyone: the self-hosted runner or the person's own
  // computer. The paid switches do not stop it. The emergency stop does.
  free?: boolean;
  // Who may see and book it. Without this everyone in the registry may.
  allows?(owner: string): boolean;
  // Called once after a verified release. The video belongs to that lease.
  replay?(
    id: string,
  ): Promise<{ data: Buffer; mime: "video/webm" | "video/mp4" } | undefined>;
  budgetRemainingCents?(): number;
  noteBudgetDenial?(allocation: string, cents: number): void;
  acquire(input: {
    target: Target;
    key: string;
    minutes: number;
    reservationCents?: number;
    validateDispatch?: () => void;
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
// The provider definitely did not create anything (limit, bad key).
export class NotCreated extends Fault {}
// The person cancelled the key, so nothing at the provider can be checked.
export class KeyRejected extends Fault {}
export function requireThat(value: unknown, code: string): asserts value {
  if (!value) throw new Fault(code);
}
export function needs(a: Action): Capability {
  switch (a.type) {
    case "write":
    case "read":
    case "upload":
    case "download":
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
  // True when one of the providers is the caller's own connected account.
  readonly hasPersonal: boolean;
  constructor(
    providers: Provider[],
    private routes: Record<string, string> = {},
    readonly bookingsDisabled = false,
  ) {
    for (const p of providers) {
      requireThat(!this.entries.has(p.id), "DUPLICATE_PROVIDER");
      this.entries.set(p.id, p);
    }
    this.hasPersonal = providers.some((p) => p.personal === true);
  }
  providers() {
    return [...this.entries.values()];
  }
  // Is there a free provider this person may use?
  hasFree(owner: string) {
    return this.providers().some(
      (p) => p.free && (!p.allows || p.allows(owner)),
    );
  }
  get(id: string) {
    const p = this.entries.get(id);
    requireThat(p, "PROVIDER_UNAVAILABLE");
    return p;
  }
  plan(requested: Target, options: RoutingOptions = {}) {
    const route = this.routes[requested.os + "." + requested.kind];
    return planOffers(this.entries, requested, route, options);
  }
  select(requested: Target, options: RoutingOptions = {}) {
    return selectOffer(this.entries, this.plan(requested, options), options);
  }
}
