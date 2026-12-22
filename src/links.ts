// Placeholder until the app linking work lands. The integrator takes that file.
import type { Caller, LinkScope } from "./access.js";
import { requireThat } from "./provider.js";

export function requireScope(caller: Caller, scope: LinkScope): void {
  requireThat(
    caller.link
      ? caller.link.scopes.has(scope)
      : scope === "devices" || scope === "replays",
    "SCOPE_REQUIRED",
  );
}
