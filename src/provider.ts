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
// What an Android app needs. Declared by the caller, never guessed.
// nativeAbis lists the processor builds inside the APK (its lib/ folders).
// An empty list means the app has no native code and runs anywhere.
export const androidNeeds = z.strictObject({
  nativeAbis: z
    .array(z.enum(["x86_64", "x86", "arm64-v8a", "armeabi-v7a"]))
    .max(4),
  playServices: z.boolean(),
});
export type AndroidNeeds = z.infer<typeof androidNeeds>;
export type OS = z.infer<typeof os>;
export type Kind = z.infer<typeof kind>;
export type Model = z.infer<typeof model>;
export type Capability = z.infer<typeof capability>;
// A booking lasts this long at most, unless its provider allows longer.
export const MAX_MINUTES = 15;
// What a person's own Mac allows: a booking, and a command in the background.
export const OWN_MAC_MINUTES = 120;
export const OWN_MAC_COMMAND_MINUTES = 30;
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
  // On a request only.
  android?: AndroidNeeds;
  // On a provider's target only: what this Android cannot do.
  limits?: { abis: AndroidNeeds["nativeAbis"]; playServices: boolean };
};

function modelsFor({ os, kind }: Pick<Target, "os" | "kind">) {
  if (os === "ios" && kind === "simulator") return iosModels;
  if (os === "android" && (kind === "emulator" || kind === "container"))
    return androidModels;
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

// Why this target cannot do the request, or null. An Android container can
// stand in for an emulator only when the caller said what the app needs.
export function mismatch(requested: Target, available: Target): string | null {
  const container =
    requested.os === "android" &&
    requested.kind === "emulator" &&
    available.kind === "container";
  if (
    requested.os !== available.os ||
    (requested.kind !== available.kind && !container)
  )
    return "wrong OS or kind";
  // A request without a browser or a device matches any.
  if (
    requested.browser !== undefined &&
    requested.browser !== available.browser
  )
    return "wrong browser";
  if (requested.device !== undefined && requested.device !== available.device)
    return "wrong device";
  if (normalizedModel(requested) !== normalizedModel(available))
    return "wrong model";
  const { limits } = available;
  if (!limits) return null;
  const needs = requested.android;
  if (!needs) return container ? "app needs not declared" : null;
  if (needs.playServices && !limits.playServices)
    return "app needs Google Play services";
  if (
    needs.nativeAbis.length &&
    !needs.nativeAbis.some((abi) => limits.abis.includes(abi))
  )
    return "app has no build for this processor";
  return null;
}

export function normalizedModel(target: Target) {
  return target.model ?? modelsFor(target)[0];
}

export type Action =
  | { type: "exec"; cmd: string }
  // Own-Mac only: a command that outlasts one request, polled by its job id.
  // The caller picks the job id, so it is saved before anything is sent.
  | { type: "exec-start"; cmd: string; minutes?: number; job: string }
  | { type: "exec-status"; job: string }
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
export type Result = {
  data?: Buffer;
  text?: string;
  exitCode?: number;
  job?: string;
};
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
  // Free read-only check of capacity and access, run before planning. It must
  // cache, never throw, and only feed availability(). Never creates anything.
  refresh?(): Promise<void>;
  // The provider deletes every machine by itself soon after the booked end,
  // so one that cannot be found long after that end is certainly gone.
  selfDeletes?: boolean;
  rate?(target: Target): Rate | undefined;
  // Without runs, reliability is taken as measured.
  metrics?(target: Target): {
    startupMs?: number;
    reliability?: number;
    runs?: number;
  };
  observe?(target: Target, startupMs: number, success: boolean): void;
  // How long a released lease was used, from ready to released.
  observeUse?(target: Target, seconds: number): void;
  // since is a time in ms before the machine was made.
  actualCents?(remote: string, since?: number): Promise<number | undefined>;
  metered?: boolean;
  // Billed to the signed-in person's own account and present only in their
  // registry. Never metered against the shared budget.
  personal?: boolean;
  // Longest booking it accepts, when over MAX_MINUTES.
  maxMinutes?: number;
  // Costs nothing to anyone: the self-hosted runner or the person's own
  // computer. The paid switches do not stop it. The emergency stop does.
  free?: boolean;
  // Who may see and book it. Without this everyone in the registry may.
  allows?(owner: string): boolean;
  // Called once after a verified release. The video belongs to that lease.
  replay?(
    id: string,
  ): Promise<{ data: Buffer; mime: "video/webm" | "video/mp4" } | undefined>;
  // Which devices have a video. Without this, all of them when replay exists.
  replays?(target: Target): boolean;
  // What to call one device, kept on the lease.
  label?(
    target: Target,
  ): { name: string; host: { id: string; name: string } } | undefined;
  // True when the device of this allocation is gone and the lease must end.
  lost?(allocation: string): boolean;
  budgetRemainingCents?(): number;
  noteBudgetDenial?(allocation: string, cents: number): void;
  acquire(input: {
    target: Target;
    key: string;
    minutes: number;
    reservationCents?: number;
    // What a browser shows first. Without it, the bundled test app.
    open?: { app: "huerta" } | { url: string };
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
    case "exec-start":
    case "exec-status":
      return "exec";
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
    private history?: {
      typicalSeconds(os: OS, kind: Kind): number | undefined;
    },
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
  // The provider the server's configuration pins this kind of device to.
  routeFor(requested: Target): string | undefined {
    return this.routes[requested.os + "." + requested.kind];
  }
  typicalSeconds(requested: Target) {
    return this.history?.typicalSeconds(requested.os, requested.kind);
  }
  // Free capacity checks, all at once. A slow or failing one is left behind.
  // Undefined when there is nothing to check, so callers need not wait.
  refresh(): Promise<void> | undefined {
    const checks = [...this.entries.values()].filter((p) => p.refresh);
    if (!checks.length) return;
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, 6000);
      void Promise.allSettled(checks.map(async (p) => p.refresh!())).then(
        () => {
          clearTimeout(timer);
          resolve();
        },
      );
    });
  }
  plan(requested: Target, options: RoutingOptions = {}) {
    return planOffers(this.entries, requested, this.routeFor(requested), {
      typicalSeconds: this.typicalSeconds(requested),
      ...options,
    });
  }
  select(requested: Target, options: RoutingOptions = {}) {
    return selectOffer(this.entries, this.plan(requested, options), options);
  }
}
