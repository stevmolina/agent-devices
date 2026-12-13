import express from "express";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";

export const studioRoot = fileURLToPath(
  new URL("../studio/preview/", import.meta.url),
);

// In development the private CLI viewer and Studio use the same source modules.
// The production image contains only the compiled browser modules.
export function studioAssets(index: boolean) {
  const router = express.Router();
  if (import.meta.url.endsWith(".ts")) {
    router.get(/^\/(app|picker|profiles|ui)\.js$/, async (req, res) => {
      const source = await readFile(studioRoot + req.params[0] + ".ts", "utf8");
      res.type("js").send(stripTypeScriptTypes(source));
    });
  }
  router.use(
    express.static(studioRoot, {
      index: index ? "index.html" : false,
      redirect: false,
    }),
  );
  return router;
}

export function createStudio() {
  const app = express();
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.set({
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-cache",
    });
    next();
  });
  app.get(["/qa", "/dashboard", "/local"], (_req, res) =>
    res.sendFile("report.html", { root: studioRoot }),
  );
  app.use(studioAssets(true));
  return app;
}
