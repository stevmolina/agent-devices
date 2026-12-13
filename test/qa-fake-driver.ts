// A driver without a browser. It reads state from the app over HTTP.
// QA_DRIVERS points the CLI and MCP worker at this file.
import { writeFileSync } from "node:fs";
import {
  Blocked,
  type Driver,
  type Scalar,
  type Session,
} from "../src/qa/contract.js";

export type Hooks = {
  video?: boolean;
  opened?: () => void;
  closed?: () => void;
  act?: (text: string) => Promise<void> | void;
  observe?: (actual: Scalar) => Scalar;
};
export const fakeDriver = (hooks: Hooks = {}): Driver => ({
  platform: "web",
  async open({ app, videoPath }): Promise<Session> {
    hooks.opened?.();
    const url = app.launch.web!.url;
    const state = async (change = "") =>
      (await (await fetch(url + change)).json()) as Record<string, Scalar>;
    return {
      environment: {
        platform: "web",
        os: "test",
        engine: "fake 1",
        device: "none",
        kind: "browser",
        viewport: { width: 1, height: 1 },
        locale: "en-US",
      },
      videoStartedAt: Date.now(),
      async act(action) {
        if (action.type === "fill") {
          await hooks.act?.(action.text);
          await state(`?${action.on.value}=${action.text}`);
        } else if (action.type === "tap" && action.on.value === "missing")
          throw new Blocked("No element missing");
      },
      async observe(observation) {
        const actual = (await state())[observation.on.value] ?? null;
        return hooks.observe ? hooks.observe(actual) : actual;
      },
      async screenshot(path) {
        writeFileSync(path, "png");
      },
      async close() {
        hooks.closed?.();
        if (hooks.video === false) return { video: false };
        writeFileSync(videoPath, "video");
        return { video: true };
      },
    };
  },
});
export const web = fakeDriver();
