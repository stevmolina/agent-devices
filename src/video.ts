import type express from "express";
import type { Store } from "./store.js";

// One own replay with Range support. False when this person has no such video.
export function sendVideo(
  store: Store,
  owner: string,
  id: string,
  req: express.Request,
  res: express.Response,
) {
  const info = store.replay(owner, id);
  if (!info) return false;
  const { size } = info;
  const ranges = req.range(size);
  let start = 0,
    end = size - 1;
  if (ranges !== undefined) {
    if (
      typeof ranges === "number" ||
      ranges.type !== "bytes" ||
      ranges.length !== 1
    ) {
      res
        .status(416)
        .set("Content-Range", "bytes */" + size)
        .end();
      return true;
    }
    ({ start, end } = ranges[0]);
    res.status(206).set("Content-Range", `bytes ${start}-${end}/${size}`);
  }
  res
    .set("Accept-Ranges", "bytes")
    .type(info.mime)
    .end(store.replayBytes(owner, id, start, end - start + 1));
  return true;
}
