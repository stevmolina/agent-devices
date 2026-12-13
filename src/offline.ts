import { randomUUID } from "node:crypto";
import { readMarker } from "./marker.js";
import { needs, requireThat, type Provider, type Target } from "./provider.js";

// No host exec, cloud fallback, native compilation or persistent worker files.
export function offline(id = "fixture"): Provider {
  const workers = new Map<
    string,
    { target: Target; files: Map<string, Buffer>; label?: string }
  >();
  return {
    id,
    targets: [
      { os: "linux", kind: "vm", capabilities: ["files"] },
      { os: "macos", kind: "sandbox", capabilities: ["build-ios"] },
      {
        os: "ios",
        kind: "simulator",
        capabilities: ["install", "inspect", "screen"],
      },
    ],
    async acquire({ target }) {
      const id = randomUUID();
      workers.set(id, { target, files: new Map() });
      return id;
    },
    async act(id, a) {
      const w = workers.get(id);
      requireThat(
        w && w.target.capabilities.includes(needs(a)),
        "UNSUPPORTED_ACTION",
      );
      switch (a.type) {
        case "write":
          w.files.set(a.path, Buffer.from(a.data));
          return {};
        case "read":
          return { data: w.files.get(a.path) };
        case "build-ios":
          return { data: Buffer.from("fixture:" + readMarker(a.source)) };
        case "install":
          requireThat(
            /^fixture:[A-Za-z]+$/.test(a.bundle.toString()),
            "INVALID_BUNDLE",
          );
          w.label = a.bundle.toString().slice(8);
          return {};
        case "inspect":
          return { text: w.label };
        case "screen":
          return { data: Buffer.from("simulated frame: " + w.label) };
        default:
          throw new Error("unsupported");
      }
    },
    async release(id) {
      workers.delete(id);
      return !workers.has(id);
    },
  };
}
