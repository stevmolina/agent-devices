import type { Command } from "./schema.js";
import type { Lease } from "./store.js";
import { closed } from "./store.js";

export type Caller = {
  subject: string;
  account: string;
  org?: string;
  role: "owner" | "admin" | "member" | "team";
  // Has connected their own Namespace account, so may use that Mac alone.
  personal?: boolean;
  // Signed in through a linked app instead of a WorkOS token.
  link?: { id: string; scopes: ReadonlySet<LinkScope> };
};
export const linkScopes = [
  "devices",
  "replays",
  "control",
  "spend",
  "host",
] as const;
export type LinkScope = (typeof linkScopes)[number];
const free = new Set<Command>([
  "device_plan",
  "task_create",
  "task_status",
  "session_list",
  "session_get",
]);
const execution = new Set<Command>([
  "device_list",
  "device_route",
  "device_start",
  "device_next",
  "task_run",
  "device_acquire",
  "task_resume",
  "device_release",
  "device_act",
  "task_checkpoint",
  "artifact_read",
]);
export function privileged(c: Caller) {
  return c.role === "owner" || c.role === "admin";
}
export function permitted(c: Caller, name: Command) {
  return (
    privileged(c) ||
    free.has(name) ||
    ((c.role === "member" || c.personal === true) && execution.has(name))
  );
}
type Status = {
  revision?: number;
  next?: string;
  leases?: Pick<Lease, "state" | "until">[];
  offers?: { reason: string | null }[];
  selected?: { personal?: boolean; provider?: string } | null;
  connect?: string;
};
export function guidance(
  c: Caller,
  disabled: boolean,
  status: Status = {},
  error?: string,
) {
  const approved = permitted(c, "device_acquire");
  const access = {
    role: c.role,
    canBook:
      approved &&
      // Their own Mac needs neither the shared switch nor the shared budget.
      (c.personal === true ||
        (!disabled &&
          error !== "BUDGET_UNAVAILABLE" &&
          error !== "SPENDING_LIMIT_REACHED" &&
          !status.offers?.some(
            (o) =>
              o.reason === "shared spending limit" &&
              !status.offers?.some((x) => !x.reason),
          ))),
    scope: "own tasks",
    restrictedActions:
      c.role === "member" ? ["exec", "install-url"] : undefined,
    ...(c.personal ? { ownMacs: true } : {}),
  };
  const step = (nextStep: string) => ({ access, nextStep });
  if (status.connect && !status.selected)
    return step(
      "Connect your own Namespace account in Studio, Connections, then call device_plan again.",
    );
  if (!approved)
    return step(
      "Execution requires an explicit grant for your verified account and organization. Ask the operator, then reconnect and call task_status.",
    );
  if (
    error === "SPENDING_LIMIT_REACHED" ||
    (!access.canBook &&
      status.offers?.some((o) => o.reason === "shared spending limit"))
  )
    return step(
      "Wait for shared budget to reset. Check task_status before retrying with a new booking key.",
    );
  if (error === "NAMESPACE_KEY_REJECTED")
    return step(
      "Namespace refused your key. Make a new key on Namespace, then reconnect it on the Connections page in Studio.",
    );
  if (error === "NAMESPACE_KEY_TOO_LIMITED")
    return step(
      "Your Namespace key is missing a right it needs. Create a new key with the exact command shown on the Connections page in Studio, then connect it there.",
    );
  if (error === "NAMESPACE_LIMIT_REACHED")
    return step(
      "Your Namespace account is at its limit. Delete another Mac on Namespace or wait, then book again.",
    );
  if (error === "COMMAND_TIMEOUT")
    return step(
      "The command ran past 3 minutes. Start it with exec-start and minutes up to 30, then poll exec-status with the returned job.",
    );
  if (error === "COMMAND_RUNNING")
    return step(
      "A background command is still running on this Mac. Poll exec-status with its job until exitCode appears.",
    );
  if (error === "BUSY")
    return step(
      "Something else is still using this device: another action, a booking, or a screenshot for the Studio live view. Wait a few seconds and send the same action again. Do not release.",
    );
  if (error === "TRANSFER_TIMEOUT")
    return step(
      "The transfer ran past 3 minutes. On your Mac, split the file (split -b 4m) and download the parts. Upload in smaller pieces with append.",
    );
  if (error === "COST_CAP_REQUIRED" || error === "MAX_COST_EXCEEDED")
    return step(
      "Call device_plan and confirm the reservation cost before passing an approved maxCents to the booking.",
    );
  if (error === "CHARGES_NOT_ALLOWED")
    return step(
      "Check device_plan and obtain spending approval before setting allowCharges on task_run.",
    );
  if (error === "PLAN_MINUTES_EXHAUSTED")
    return step(
      "The person's plan has too few phone minutes left for this booking. Ask for fewer minutes, or wait until the plan renews. Studio, Connections shows the minutes left.",
    );
  if (error === "PLAN_COVERS_PHONES")
    return step(
      "The person's plan pays for iPhone simulators and Android phones only. Pick one of those, or a free browser.",
    );
  if (error === "BOOKINGS_STOPPED")
    return step(
      "An admin stopped all new bookings. Release, status and replays still work. Ask the admin before you book again.",
    );
  if (error === "SPENDING_APPROVAL_REQUIRED")
    return step(
      "This device costs money. The person must approve it in their app, or set a spending limit in Studio. An agent cannot approve it.",
    );
  if (error === "PERSONAL_LIMIT_REACHED")
    return step(
      "This booking is over your own spending limit. Change the limit in Studio, Connections, or use a free device.",
    );
  if (error?.startsWith("APPROVAL_"))
    return step(
      "The approval is used, expired or for another booking. Call device_route and ask the person to approve again.",
    );
  if (error === "FREE_LEASE_LIMIT")
    return step(
      "You already hold 3 free devices. Call device_release on one and confirm released.",
    );
  if (error === "MEMBER_LEASE_OUTSTANDING")
    return step("Call device_release on your other task and confirm released.");
  if (
    error === "INSTABOX_KEY_REJECTED" ||
    error === "INSTABOX_NOT_ALLOWED" ||
    error === "INSTABOX_BILLING"
  )
    return step(
      "InstaBox refused this server's account. Contact the operator, or plan again with a new booking key.",
    );
  if (error === "TEXT_NOT_ENTERED" || error === "NO_FOCUSED_FIELD")
    return step(
      "The text did not show up in any field. Look at the screen, tap the field, and type again.",
    );
  if (error?.startsWith("RUN_CLOUD_"))
    return step(
      "Run Cloud did not start this device and nothing was charged. Call device_plan again and book with a new key, or contact the operator.",
    );
  if (error === "INSTABOX_NO_CAPACITY" || error === "INSTABOX_LIMIT_REACHED")
    return step(
      "InstaBox has no room now. Call device_plan again, or book without expectedProvider and quoteId, with a new booking key.",
    );
  if (
    error === "ANDROID_ABI_UNSUPPORTED" ||
    (status.offers?.every((o) => o.reason !== null) &&
      status.offers.some((o) => o.reason?.startsWith("app ")))
  )
    return step(
      'Declare the app\'s real android.nativeAbis and android.playServices, or call device_plan for os "android", kind "emulator".',
    );
  if (error === "NOT_FOUND")
    return step(
      "Check your own task, revision and organization or call task_create.",
    );
  if (
    error === "MEMBER_ACTION_RESTRICTED" ||
    error === "TEAM_ACCESS_RESTRICTED"
  )
    return step(
      c.personal
        ? "Use device_act with a permitted action on your own lease. Shell is allowed on your own connected Mac. On shared devices shell, URL installs and inbox access are restricted."
        : "Use device_act with a permitted action on your own lease. Shell, URL installs and inbox access are restricted.",
    );
  if (error === "UNSAFE_FILE" || error === "INVALID_FILE")
    return step(
      "Use device_act write with small UTF-8 source without credentials.",
    );
  if (error && error !== "BOOKINGS_DISABLED" && error !== "BUDGET_UNAVAILABLE")
    return step(
      "Call task_status before retrying. Release any outstanding lease with device_release.",
    );
  if (status.selected?.provider === "host")
    return step(
      "Book the free device on your computer. Call task_create if you have no task, then device_acquire with the same fields, a stable key and the selected quoteId.",
    );
  if (status.selected?.personal)
    return step(
      "Book the selected Mac. Call task_create if you have no task, then device_acquire with the same fields, a stable key, the selected quoteId and an approved maxCents of at least reservationCents.",
    );
  const lease = status.leases?.at(-1);
  if (lease && !closed(lease)) {
    if (
      lease.state !== "ready" ||
      lease.until <= Date.now() ||
      status.next !== "files"
    )
      return step(
        "Call device_release with task and lease. Confirm released before continuing.",
      );
    return step(
      "Use device_act on this lease. For files, write then task_checkpoint at revision " +
        status.revision +
        ". Finish with device_release.",
    );
  }
  if (status.next === "done")
    return step(
      "Call artifact_read with name screen and revision " +
        status.revision +
        ".",
    );
  if (disabled || error)
    return step(
      "New bookings require enabled bookings and a working shared budget. Contact the operator. Release remains available.",
    );
  if (status.offers?.every((o) => o.reason !== null))
    return step("Call device_plan with a supported target and capabilities.");
  if (status.revision === undefined)
    return step(
      "Call task_create with goal and key, or task_status for an existing task.",
    );
  if (status.revision === 0)
    return step(
      'For files, call device_plan with this task, minutes, os "linux", kind "vm" and capabilities ["files"]. After cost approval, call device_acquire with those fields, a stable key, the selected quoteId and an approved maxCents. Use device_act write, task_checkpoint with ifRevision 0, then device_release.',
    );
  return step(
    "Call task_resume with task, key, minutes and ifRevision " +
      status.revision +
      (status.next === "files" ? " and destination." : ".") +
      (c.role === "member"
        ? " Confirm the cost first and include maxCents."
        : ""),
  );
}
