import { authKit } from "./studio-auth.js";
import { studioApi } from "./studio-api.js";
import express from "express";
import { createStudio } from "./studio-web.js";
import { resolve } from "node:path";
import { mkdirSync } from "node:fs";
// Opt-in loopback integration using the tenant's registered localhost callback.
const { WORKOS_API_KEY, WORKOS_CLIENT_ID, DEVICES_OWNER } = process.env;
const dir = resolve(".devices/studio");
mkdirSync(dir, { recursive: true, mode: 0o700 });
const app = express();
const api = studioApi(
  "http://127.0.0.1:8080",
  resolve(dir, "local.sqlite"),
  authKit(WORKOS_CLIENT_ID ?? "", WORKOS_API_KEY ?? "", {
    owner: DEVICES_OWNER,
    publicAccess: false,
    adminEmails: new Set(),
    teamEmails: new Set(
      (process.env.DEVICES_TEAM_EMAILS ?? "")
        .toLowerCase()
        .split(",")
        .filter(Boolean),
    ),
  }),
  undefined,
  process.env.STUDIO_HUERTA_QA && DEVICES_OWNER
    ? {
        root: process.env.STUDIO_HUERTA_QA,
        subject: DEVICES_OWNER,
        org: process.env.STUDIO_HUERTA_ORG ?? "",
      }
    : undefined,
);
app.use((req, res, next) => {
  if (req.headers.host !== "127.0.0.1:8080") return res.sendStatus(403);
  next();
});
app.use("/studio-api", api);
app.get("/auth/callback", (req, res, next) => {
  req.url = req.originalUrl.substring("/auth".length);
  api(req, res, next);
});
app.use(createStudio());
app.listen(8080, "127.0.0.1");
