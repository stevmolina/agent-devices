import { zeroCost } from "../config.js";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Command, Inputs } from "../schema.js";
import { Blocked } from "./contract.js";

export class ReleaseUnconfirmed extends Blocked {}

type Action = Inputs["device_act"]["action"];
type Reply = Record<string, any>;

// One sign-in per run. It stays in memory and opens the browser when needed.
let session: Promise<string> | undefined;
function token(base: URL, renew = false) {
  if (process.env.DEVICES_TOKEN)
    return Promise.resolve(process.env.DEVICES_TOKEN);
  if (renew) session = undefined;
  session ??= import("../login.js")
    .then(({ login }) => login(new URL("/mcp", base)))
    .catch(() => {
      session = undefined;
      throw new Blocked("No se pudo iniciar sesión en Shiply");
    });
  return session;
}

function service() {
  const base = new URL(process.env.DEVICES_URL ?? "https://devices.mcpbox.dev");
  if (
    base.protocol !== "https:" &&
    !(base.protocol === "http:" && base.hostname === "127.0.0.1")
  )
    throw new Blocked("DEVICES_URL tiene que usar HTTPS");
  return async function call(
    operation: Command,
    body: object,
    signal: AbortSignal,
  ): Promise<Reply> {
    const send = async (renew: boolean) =>
      fetch(new URL("/api/v1/" + operation, base), {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          authorization: "Bearer " + (await token(base, renew)),
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
    let response = await send(false);
    // Rejected before the operation started, so sending it again is safe.
    if (response.status === 401 && !process.env.DEVICES_TOKEN) {
      await response.body?.cancel();
      response = await send(true);
    }
    const reply = (await response.json()) as Reply;
    if (response.ok) return reply;
    const code = /^[A-Z_]+$/.test(reply.error) ? reply.error : response.status;
    throw new Blocked(`Shiply respondió ${code} en ${operation}`);
  };
}

// Books one iPhone simulator. Nothing is charged before device_acquire.
export async function bookIphone(
  minutes: number,
  needsInstall: boolean,
  signal: AbortSignal,
) {
  if (zeroCost(process.env)) throw new Blocked("BOOKINGS_DISABLED");
  const call = service();
  const target = {
    os: "ios",
    kind: "simulator",
    model: "iphone",
    capabilities: [
      "screen",
      "inspect",
      "tap",
      "input",
      "record",
      ...(needsInstall ? ["install"] : []),
    ],
  };
  // Older deployments accept only the target. Refresh the quote with the
  // requested duration once the server advertises priced plans.
  const catalog = await call("device_plan", target, signal);
  const plan =
    "selected" in catalog && minutes !== 5
      ? await call("device_plan", { ...target, minutes }, signal)
      : catalog;
  const choice =
    "selected" in plan
      ? plan.selected
      : plan.offers?.find((o: Reply) => o.reason === null);
  if (!choice)
    throw new Blocked("El servicio no ofrece un iPhone con estas acciones");
  const { task } = await call(
    "task_create",
    { goal: "QA run on an iPhone simulator", key: "qa-" + randomUUID() },
    signal,
  );

  // Uses its own limit, because a cancelled run must still free the device.
  async function release() {
    const limit = AbortSignal.timeout(40_000);
    for (;;) {
      try {
        const { leases } = await call("task_status", { task }, limit);
        const open = leases.filter(
          (l: Reply) => !["released", "unbooked", "conflict"].includes(l.state),
        );
        if (!open.length) return;
        for (const { lease } of open)
          await call("device_release", { task, lease }, limit);
      } catch {
        // A lost reply says nothing about the device. Ask again.
      }
      if (limit.aborted)
        throw new ReleaseUnconfirmed(
          `No se confirmó la liberación del iPhone. Revisá la tarea ${task}`,
        );
      await delay(1_000);
    }
  }
  try {
    const { lease } = await call(
      "device_acquire",
      { task, key: "attempt", minutes, ...target, quoteId: choice.quoteId },
      signal,
    );
    return {
      release,
      async act(action: Action, limit = signal) {
        return call("device_act", { task, lease, action }, limit);
      },
    };
  } catch (e) {
    await release();
    throw e;
  }
}
