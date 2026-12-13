import { createStudio } from "./studio-web.js";
const port = Number(process.env.PORT ?? 3000);
const server = createStudio().listen(port, "127.0.0.1", () => {
  console.log("Agent Devices running at http://localhost:" + port);
});
server.on("error", (error) => {
  console.error(error);
  process.exitCode = 1;
});
