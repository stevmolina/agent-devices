import express from "express";
import type { DatabaseSync } from "node:sqlite";
import { randomUUID, createHash } from "node:crypto";
import {
  change,
  estimate,
  result,
  type Change,
  type Result,
} from "./qa/beta.js";
import { runViews } from "./run-view.js";
import { isolated, type Live } from "./qa/isolated.js";
import { zeroCost } from "./config.js";

const day = 86400000;
export function studioBeta(
  db: DatabaseSync,
  client: string,
  run: (input: Change, live?: Live) => Promise<Result> = isolated,
  origin: string,
  valid: (token: string) => boolean,
  ownerOnly?: string,
) {
  const api = express.Router();
  db.exec(`CREATE TABLE IF NOT EXISTS qa_beta(
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, team TEXT NOT NULL, created INTEGER NOT NULL,
    status TEXT NOT NULL, input TEXT NOT NULL, estimate INTEGER NOT NULL, simulated INTEGER DEFAULT 0,
    elapsed INTEGER DEFAULT 0, summary TEXT);
    CREATE INDEX IF NOT EXISTS beta_team ON qa_beta(team,created);
    CREATE INDEX IF NOT EXISTS beta_owner ON qa_beta(scope,created);
    CREATE TABLE IF NOT EXISTS qa_media(job TEXT, item INTEGER, mime TEXT, data BLOB, PRIMARY KEY(job,item));`);
  const viewerUrl = (id: string) =>
    origin + "/studio-api/ui/dashboard?run=" + id + "#live";
  const canStart = (subject: string) => !ownerOnly || subject === ownerOnly;
  function teamOf(scope: string, org: string) {
    return org
      ? createHash("sha256")
          .update(JSON.stringify([client, org]))
          .digest("hex")
      : scope;
  }
  function clean() {
    const now = Date.now();
    db.prepare(
      "UPDATE qa_beta SET status='interrupted' WHERE status='running' AND created<?",
    ).run(now - 360000);
    db.prepare(
      "DELETE FROM qa_media WHERE job IN (SELECT id FROM qa_beta WHERE created<?)",
    ).run(now - day);
    db.prepare("DELETE FROM qa_beta WHERE created<?").run(now - 30 * day);
    db.exec("DELETE FROM qa_revoked WHERE job NOT IN (SELECT id FROM qa_beta)");
  }
  const enabled = () =>
    process.env.SHIPLY_QA_BETA === "1" && zeroCost(process.env);
  api.use((req, res, next) => {
    const { scope, identity } = res.locals;
    res.locals.team = teamOf(scope, identity.org);
    next();
  });
  const body = express.json({ limit: "6kb" });
  const views = runViews(api, db, body, valid);
  api.post("/estimate", body, (req, res) => {
    const parsed = change.safeParse(req.body);
    if (!parsed.success) return res.sendStatus(400);
    res.json(estimate(parsed.data));
  });
  async function finish(id: string, input: Change) {
    const start = Date.now();
    let stage = "worker execution";
    try {
      const data = result.parse(await run(input, views.start(id)));
      stage = "result validation";
      const quote = estimate(input);
      if (
        data.status !== "stopped" &&
        (data.status !== (quote.minutes ? "simulated" : "linux-only") ||
          data.minutes !== quote.minutes ||
          data.cents !== quote.cents ||
          data.profiles.some(
            (p) =>
              !p.passed || p.checks !== 11 || !p.video || p.shots.length !== 8,
          ))
      )
        throw Error();
      stage = "private storage";
      const media = db.prepare("INSERT INTO qa_media VALUES(?,?,?,?)");
      let index = 0;
      function store(encoded: string, mime: string) {
        const bytes = Buffer.from(encoded, "base64");
        if (!bytes.length) throw Error();
        media.run(id, ++index, mime, bytes);
        return index;
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        const profiles = data.profiles.map(({ video, shots, ...profile }) => ({
          ...profile,
          video: video ? store(video, "video/webm") : null,
          shots: shots.map((s) => ({
            step: s.step,
            item: store(s.data, "image/png"),
          })),
        }));
        const summary = JSON.stringify({ revision: data.revision, profiles });
        db.prepare(
          "UPDATE qa_beta SET status=?,simulated=?,elapsed=?,summary=? WHERE id=?",
        ).run(
          data.status,
          data.status === "simulated" ? data.minutes : 0,
          Date.now() - start,
          summary,
          id,
        );
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    } catch {
      // No exception text, scope identifiers, frames or run inputs in logs.
      console.warn("Linux QA failed during " + stage);
      db.prepare("UPDATE qa_beta SET status='error',elapsed=? WHERE id=?").run(
        Date.now() - start,
        id,
      );
    } finally {
      views.close(id);
    }
  }
  api.post("/runs", body, (req, res) => {
    if (!enabled()) return res.sendStatus(503);
    const parsed = change.safeParse(req.body);
    if (!parsed.success) return res.sendStatus(400);
    if (!canStart(res.locals.identity.subject)) return res.sendStatus(403);
    const started = start(res.locals.scope, res.locals.team, parsed.data);
    if (!started) return res.sendStatus(429);
    res.status(202).json(started);
  });
  function start(scope: string, team: string, input: Change) {
    const id = randomUUID();
    clean();
    // A single conditional insert serializes admission across processes sharing this DB.
    const admitted = db
      .prepare(
        `INSERT INTO qa_beta(id,scope,team,created,status,input,estimate)
      SELECT ?,?,?,?,'running',?,? WHERE
      (SELECT count(*) FROM qa_beta WHERE status='running')<2 AND
      NOT EXISTS(SELECT 1 FROM qa_beta WHERE team=? AND status='running') AND
      (SELECT count(*) FROM qa_beta WHERE team=? AND created>?)<10 AND
      (SELECT count(*) FROM qa_beta WHERE created>?)<50`,
      )
      .run(
        id,
        scope,
        team,
        Date.now(),
        JSON.stringify(input),
        estimate(input).minutes,
        team,
        team,
        Date.now() - day,
        Date.now() - day,
      );
    if (!admitted.changes) return null;
    void finish(id, input).catch(() => {});
    return { id, viewerUrl: viewerUrl(id) };
  }
  api.get("/runs", (_req, res) => {
    clean();
    const { scope, team, member } = res.locals;
    const totals = (column: "team" | "scope", key: string) =>
      db
        .prepare(
          `SELECT count(*) runs,
      total(elapsed) linuxMs,total(estimate) estimatedMinutes,total(simulated) simulatedMinutes
      FROM qa_beta WHERE ${column}=? AND created>=?`,
        )
        .get(key, Date.now() - 30 * day);
    const rows = db
      .prepare(
        "SELECT id,created,status,input,estimate,simulated,elapsed,summary,EXISTS(SELECT 1 FROM qa_revoked WHERE job=id) AS revoked FROM qa_beta WHERE scope=? ORDER BY created DESC LIMIT 10",
      )
      .all(scope);
    res.json({
      enabled: enabled(),
      canRun: member.role !== "viewer" && canStart(res.locals.identity.subject),
      user: totals("scope", scope),
      team: totals("team", team),
      runs: rows.map(({ input, summary, revoked, ...r }) => ({
        ...r,
        viewerUrl:
          !revoked && Number(r.created) > Date.now() - day
            ? viewerUrl(String(r.id))
            : null,
        input: JSON.parse(String(input)),
        summary:
          !revoked && summary && Number(r.created) > Date.now() - day
            ? JSON.parse(String(summary))
            : null,
      })),
    });
  });
  api.get("/runs/:id/:item", (req, res) => {
    const file = db
      .prepare(
        `SELECT mime,data FROM qa_media JOIN qa_beta ON job=id
      WHERE job=? AND item=? AND scope=? AND created>?`,
      )
      .get(req.params.id, req.params.item, res.locals.scope, Date.now() - day);
    if (!file) return res.sendStatus(404);
    const bytes = Buffer.from(file.data as Uint8Array);
    res.type(String(file.mime)).set("Accept-Ranges", "bytes");
    if (!req.headers.range) return res.send(bytes);
    const ranges = req.range(bytes.length);
    if (
      !Array.isArray(ranges) ||
      ranges.type !== "bytes" ||
      ranges.length !== 1
    )
      return res
        .set("Content-Range", "bytes */" + bytes.length)
        .sendStatus(416);
    const [{ start, end }] = ranges;
    res
      .status(206)
      .set("Content-Range", `bytes ${start}-${end}/${bytes.length}`)
      .send(bytes.subarray(start, end + 1));
  });
  return Object.assign(api, {
    enabled,
    startAgent(subject: string, org: string, scope: string, input: Change) {
      if (!enabled() || !canStart(subject)) return null;
      return start(scope, teamOf(scope, org), change.parse(input));
    },
  });
}
