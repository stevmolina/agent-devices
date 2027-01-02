import { lookup } from "node:dns";
import { get } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { Fault } from "./provider.js";
import { publicAddress } from "./qa/tunnel.js";

// The address that was checked is the one that is dialed, so a name cannot
// point somewhere else between the check and the connection.
export const publicLookup: LookupFunction = (host, options, done) =>
  lookup(host, { all: true, verbatim: true }, (error, found) => {
    // One private answer refuses the whole name.
    if (error || !found.length || !found.every((a) => publicAddress(a.address)))
      return done(new Error("Refused address"), "", 4);
    if (options.all) done(null, found);
    else done(null, found[0].address, found[0].family);
  });

// An app file from a public HTTPS link. The server makes this request, so it
// must never reach the server's own network.
export async function download(
  link: string,
  maxBytes: number,
  { request = get, hops = 5, ms = 150_000 } = {},
): Promise<Buffer> {
  const signal = AbortSignal.timeout(ms);
  let url = URL.parse(link);
  for (let hop = 0; hop <= hops; hop++) {
    if (
      url?.protocol !== "https:" ||
      url.username ||
      url.password ||
      (url.port && url.port !== "443") ||
      // Literal addresses skip the lookup, so they are refused outright.
      isIP(url.hostname.replace(/^\[(.*)\]$/, "$1"))
    )
      throw new Fault("INVALID_URL");
    const target = url;
    const next = await new Promise<Buffer | string>((resolve, reject) => {
      const fail = () => reject(new Fault("DOWNLOAD_FAILED"));
      request(
        target,
        { lookup: publicLookup, signal, headers: { "user-agent": "shiply" } },
        (res) => {
          const { statusCode = 0, headers } = res;
          if (statusCode >= 300 && statusCode < 400 && headers.location) {
            res.destroy();
            return resolve(headers.location);
          }
          if (
            statusCode !== 200 ||
            Number(headers["content-length"] ?? 0) > maxBytes
          ) {
            res.destroy();
            return fail();
          }
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (chunk: Buffer) => {
            size += chunk.length;
            // The announced size may be missing or wrong.
            if (size > maxBytes) {
              res.destroy();
              return fail();
            }
            chunks.push(chunk);
          });
          res.on("end", () =>
            size && res.complete ? resolve(Buffer.concat(chunks)) : fail(),
          );
          res.on("error", fail);
        },
      ).on("error", fail);
    });
    if (typeof next !== "string") return next;
    url = URL.parse(next, target);
  }
  throw new Fault("DOWNLOAD_FAILED");
}
