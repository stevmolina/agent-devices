import express from "express";
const server = express();
server.use((_req, res, next) => {
  res.set("Content-Security-Policy", "connect-src 'self' data: blob:");
  next();
});
server.use(express.static("artifacts/t3code/apps/web/dist"));
server.get("/{*path}", (req, res, next) => {
  if (req.headers.accept?.includes("text/html"))
    res.sendFile("artifacts/t3code/apps/web/dist/index.html", {
      root: process.cwd(),
    });
  else next();
});
server.listen(43871, "127.0.0.1");
