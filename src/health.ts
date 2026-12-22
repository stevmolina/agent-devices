import { Fault, KeyRejected } from "./provider.js";

// The last thing a provider told us. Nothing here ever calls a provider, and
// only the state is kept, never its message.
const staleMs = 5 * 60_000;

export class ProviderHealth {
  private seen = new Map<
    string,
    { state: "expired" | "unreachable"; at: number }
  >();
  constructor(private now: () => number = Date.now) {}
  failed(scope: string, error: unknown) {
    if (
      error instanceof KeyRejected ||
      (error instanceof Fault && error.message.endsWith("_KEY_REJECTED"))
    )
      this.seen.set(scope, { state: "expired", at: this.now() });
    else if (
      !(error instanceof Fault) ||
      /_UNAVAILABLE$|_NOT_ALLOWED$|_BILLING$|^PROVIDER_FAILED$/.test(
        error.message,
      )
    )
      this.seen.set(scope, { state: "unreachable", at: this.now() });
  }
  worked(scope: string) {
    this.seen.delete(scope);
  }
  state(scope: string) {
    const last = this.seen.get(scope);
    if (!last) return;
    // A refused key stays refused. An outage is forgotten after a while.
    if (last.state === "unreachable" && this.now() - last.at > staleMs) return;
    return last.state;
  }
}
