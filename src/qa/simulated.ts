import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  type Provider,
  requireThat,
  targetMatches,
  type Target,
} from "../provider.js";

export const simulationConfig = z.strictObject({
  nomac: z.number().nonnegative().default(2),
  runCloud: z.number().nonnegative().default(2),
  capacity: z.int().min(1).max(10).default(1),
  idleMs: z.int().positive().max(900000).default(30000),
  maxMinutes: z.int().min(1).max(15).default(5),
});
export type SimulationConfig = z.input<typeof simulationConfig>;
const mobile = (os: "ios" | "android"): Target => ({
  os,
  kind: os === "ios" ? "simulator" : "emulator",
  capabilities: ["inspect"],
});
const mac: Target = {
  os: "macos",
  kind: "sandbox",
  capabilities: ["build-ios", "inspect"],
};

// These adapters have no credentials, endpoints, subprocesses or external fallback.
export function simulate(
  id: "nomac" | "runCloud",
  input: SimulationConfig = {},
) {
  const config = simulationConfig.parse(input);
  const targets =
    id === "nomac" ? [mobile("ios"), mac] : [mobile("android"), mobile("ios")];
  const sessions = new Map<
    string,
    { target: Target; idle: NodeJS.Timeout; expiry: NodeJS.Timeout }
  >();
  const events: string[] = [];
  function close(remote: string, reason: string) {
    const session = sessions.get(remote);
    if (!session) return;
    clearTimeout(session.idle);
    clearTimeout(session.expiry);
    sessions.delete(remote);
    events.push("release:" + reason);
  }
  const provider: Provider = {
    id,
    targets,
    rate: () => ({
      source: "Synthetic USD cents per minute",
      centsPerMinute: config[id],
    }),
    availability: () =>
      sessions.size >= config.capacity ? "saturated" : "available",
    async acquire({ target, minutes, dispatch }) {
      requireThat(
        Number.isInteger(minutes) &&
          minutes > 0 &&
          minutes <= config.maxMinutes,
        "DURATION_LIMIT",
      );
      requireThat(sessions.size < config.capacity, "CAPACITY");
      const supported = targets.find((t) => targetMatches(target, t));
      requireThat(
        supported &&
          target.capabilities.every((c) => supported.capabilities.includes(c)),
        "UNSUPPORTED_TARGET",
      );
      dispatch?.();
      const remote = randomUUID();
      sessions.set(remote, {
        target: supported,
        idle: setTimeout(() => close(remote, "idle"), config.idleMs).unref(),
        expiry: setTimeout(
          () => close(remote, "expired"),
          minutes * 60000,
        ).unref(),
      });
      events.push("acquire:" + target.os);
      return remote;
    },
    async act(remote, action) {
      const session = sessions.get(remote);
      requireThat(session, "SESSION_CLOSED");
      try {
        const operation = action.type;
        requireThat(
          operation === "inspect" ||
            (operation === "build-ios" && session.target.os === "macos"),
          "UNSUPPORTED_ACTION",
        );
        session.idle.refresh();
        events.push("simulate:" + operation);
        return { text: "simulation only" };
      } catch (error) {
        close(remote, "error");
        throw error;
      }
    },
    async release(remote) {
      close(remote, "end");
      return true;
    },
  };
  return { provider, events, active: () => sessions.size };
}
