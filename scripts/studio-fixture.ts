// Isolated loopback demo. No WorkOS connection, real account, provider or budget.
import { execFileSync } from "node:child_process";
import { fixture } from "../test/studio-fixture.js";
const frames = ["before", "after"].map((name) =>
  execFileSync(
    "ffmpeg",
    [
      "-loglevel",
      "error",
      "-ss",
      "1",
      "-i",
      "studio/preview/assets/" + name + ".mp4",
      "-frames:v",
      "1",
      "-f",
      "image2pipe",
      "-vcodec",
      "png",
      "-",
    ],
    { maxBuffer: 8 * 1024 * 1024 },
  ),
);
const { app, base } = await fixture(8186, frames);
app.get("/try", async (_req, res) => {
  const start = await fetch(base + "/studio-api/login", { redirect: "manual" });
  const state = new URL(start.headers.get("location")!).searchParams.get(
    "state",
  );
  const end = await fetch(
    base + "/studio-api/callback?code=alice&state=" + state,
    {
      redirect: "manual",
      headers: { cookie: start.headers.get("set-cookie")!.split(";")[0] },
    },
  );
  res.set("Set-Cookie", end.headers.getSetCookie()).redirect("/dashboard#live");
});
console.log(base + "/try");
