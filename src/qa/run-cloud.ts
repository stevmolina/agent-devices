import { Client } from "@run-cloud/sdk";
import { zeroCost } from "../config.js";

// Internal integration only. Not registered in the production catalog.
// An allocator must atomically authorize this exact request, verify no overage
// and enforce a cumulative allowance. Studio has no such authority.
type Request = {
  platform: "ios" | "android";
  orgId: string;
  userId: string;
  requestId: string;
};
type Authorize = (request: Readonly<Request>, minutes: 2) => Promise<boolean>;
export function runCloud(apiKey: string, authorize: Authorize) {
  const cloud = new Client({
    apiKey,
    apiUrl: "https://api.run.cloud",
    fetch: (url, init) =>
      fetch(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.any([
          AbortSignal.timeout(15000),
          ...(init?.signal ? [init.signal] : []),
        ]),
      }),
  });
  return async (input: Request) => {
    if (zeroCost(process.env) || process.env.DEVICES_ALLOW_BOOKINGS !== "1")
      throw Error("BOOKINGS_DISABLED");
    const request = Object.freeze({ ...input });
    const { orgId, userId, requestId, platform } = request;
    if (
      !orgId ||
      !userId ||
      !requestId ||
      !["ios", "android"].includes(platform)
    )
      throw Error("INVALID_REQUEST");
    let phase = "PREFLIGHT";
    try {
      const credential = await cloud.credential();
      if (
        !credential.runCloud ||
        credential.userId !== userId ||
        !credential.orgs.includes(orgId)
      )
        throw Error();
      const before = await cloud.account();
      if (before.userId !== userId || !(Number(before.balanceMinutes) >= 2))
        throw Error();
      const usageBefore = await cloud.usage({ orgId });
      const device = platform === "ios" ? cloud.ios : cloud.android;
      phase = "NOT_AUTHORIZED";
      if (
        !(await authorize(request, 2)) ||
        zeroCost(process.env) ||
        process.env.DEVICES_ALLOW_BOOKINGS !== "1"
      )
        throw Error();
      phase = "ALLOCATION_UNCONFIRMED";
      const s = await device.create({
        orgId,
        idempotencyKey: requestId,
        inactivityTimeout: "60s",
        hardTimeout: "2m",
      });
      if (!s.id) throw Error();
      let screenshots;
      try {
        phase = "CONTROL_FAILED";
        const lifetime =
          Date.parse(s.expiresAt ?? "") - Date.parse(s.createdAt);
        if (
          s.status !== "active" ||
          s.orgId !== orgId ||
          s.platform !== platform ||
          !(lifetime > 0 && lifetime <= 120000)
        )
          throw Error();
        await device.openUrl(s.id, "https://run.cloud");
        const opened = await device.screenshot(s.id);
        const ack = await device.pressButton(s.id, "home");
        if (
          !ack.ok ||
          ack.status !== "completed" ||
          ack.sessionId !== s.id ||
          ack.platform !== platform
        )
          throw Error();
        screenshots = { opened, home: await device.screenshot(s.id) };
      } finally {
        const prior = phase;
        phase = "RELEASE_UNCONFIRMED";
        await device.delete(s.id);
        const closed = await device.get(s.id);
        if (closed.id !== s.id || closed.status !== "released") throw Error();
        phase = prior;
      }
      phase = "METERING_UNCONFIRMED";
      const after = await cloud.account();
      const usageAfter = await cloud.usage({ orgId });
      return {
        screenshots,
        platform,
        released: true,
        balanceBefore: before.balanceMinutes,
        balanceAfter: after.balanceMinutes,
        usageBefore,
        usageAfter,
      };
    } catch {
      // Do not leak SDK responses, signed viewer URLs or credentials.
      throw Error(phase);
    }
  };
}
