import { huertaStudio } from "./huerta.js";
import { createStudio } from "./studio-web.js";
const port = Number(process.env.PORT ?? 3000);
const source = process.env.STUDIO_HUERTA_QA;
const server = (source ? huertaStudio(source) : createStudio()).listen(
  port,
  "127.0.0.1",
  () => {
    console.log("Shiply running at http://127.0.0.1:" + port);
  },
);
server.on("error", (error) => {
  console.error(error);
  process.exitCode = 1;
});
