import { readFileSync } from "node:fs";
import { requireThat } from "./provider.js";

// Only the seed varies. Neither caller paths nor caller Swift enter the compiler.
export const studioId = "dev.agentdevices.Offset";
export const studioFiles = ["Offset.swift", "Seed.swift"];
const template = new URL("../studio/Offset.swift", import.meta.url);

export function seed(word: string) {
  requireThat(/^[A-Za-z]{1,24}$/.test(word), "INVALID_WORD");
  return Buffer.from(`let initialWord = "${word}"\n`);
}
export function studio(word: string) {
  return new Map([
    ["Offset.swift", readFileSync(template)],
    ["Seed.swift", seed(word)],
  ]);
}
export function readStudio(files: Map<string, Buffer>) {
  const word = /^let initialWord = "([A-Za-z]{1,24})"/.exec(
    files.get("Seed.swift")?.toString() ?? "",
  )?.[1];
  requireThat(
    word &&
      files.size === studioFiles.length &&
      [...studio(word)].every(([name, data]) => files.get(name)?.equals(data)),
    "INVALID_SOURCE",
  );
  return word;
}
