// What a person typed, in simple rules. No guessing: a word is in a list below,
// starts one of those words, or is not understood.
const fillers =
  "a an the i me my we need want would like please can could with for to of on in at and or is it that this some any new one cheap cheapest app apps go show start run runs open use get give launch rent book test try own from now just".split(
    " ",
  );
const deviceWords = {
  android:
    "android google play pixel galaxy samsung apk arm arm64 x86 intel phone phones mobile",
  ios: "iphone ios apple simulator phone phones mobile",
  linux: "linux ubuntu server machine computer",
  mac: "mac macos macbook xcode apple machine computer",
};
const pageWords = {
  live: "devices home",
  history: "history recordings videos replays past tasks screens",
  linux: "linux checks website browser tests",
  qa: "report results qa tests",
  sandboxes: "browser previews website sandboxes tests",
  templates: "templates previews tests",
  general: "settings general name project workspace preferences",
  usage: "usage used spent spending cost costs money settings",
  limits: "limits budget warning settings",
  billing: "costs billing bill price plan settings",
  connections: "connections connect connected namespace key account settings",
  account: "account profile sign out logout import settings",
};
const stopWords = "stop end quit kill close cancel".split(" ");
const runningWords = "watch running live see control".split(" ");
const list = (text = "") => text.split(" ");
// A whole word wins. "mac" is a Mac, not the start of "machine".
const everyWord = new Set(
  [...Object.values(deviceWords), ...Object.values(pageWords)].flatMap(list),
);
const hits = (word, vocabulary) =>
  everyWord.has(word)
    ? vocabulary.includes(word)
    : vocabulary.some((v) => v.startsWith(word));

export function understand(text) {
  const words = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  const phrase = words.join(" ");
  const refused = (what) =>
    new RegExp(`\\b(no|not|without) (an? )?(${what})\\b`).test(phrase);
  const time = /\b(\d+) ?(m|mins?|minutes?|h|hrs?|hours?)\b/.exec(phrase);
  const useful = words.filter(
    (w) =>
      !fillers.includes(w) &&
      !["no", "not", "without"].includes(w) &&
      !(time && (/^\d/.test(w) || time[2] === w)),
  );
  const anyPhone =
    /\bany (android )?phone apps?\b/.test(phrase) ||
    /\bapps? (that )?(runs?|works?) on any (android )?phone\b/.test(phrase) ||
    (/\b(x86|intel)\b/.test(phrase) && !refused("x86|intel"));
  const arm = /\barm(64)?\b/.test(phrase) && !refused("arm|arm64");
  // An answer about the app is only taken from words that say it.
  const needs = {
    app: anyPhone ? "x86" : arm ? "arm" : "unsure",
    play: /\bgoogle play\b/.test(phrase) && !refused("google play"),
  };
  const all = [
    ...Object.values(deviceWords).flatMap(list),
    ...Object.values(pageWords).flatMap(list),
    ...stopWords,
    ...runningWords,
    ...fillers,
  ];
  const known = useful.filter((w) => hits(w, all));
  const stop = known.some((w) => stopWords.includes(w));
  const subject = known.filter(
    (w) => !stopWords.includes(w) && !runningWords.includes(w),
  );
  const score = (vocabulary) =>
    subject.filter((w) => hits(w, list(vocabulary))).length;
  const scores = [
    ...Object.entries(deviceWords).map(([id, v]) => ["device", id, score(v)]),
    ...Object.entries(pageWords).map(([id, v]) => ["page", id, score(v)]),
  ];
  const best = Math.max(0, ...scores.map((s) => s[2]));
  const pick = (kind) =>
    best
      ? scores.filter((s) => s[0] === kind && s[2] === best).map((s) => s[1])
      : [];
  return {
    // Nothing typed, or only words like "I need a".
    empty: !useful.length,
    stop,
    running: known.some((w) => runningWords.includes(w)),
    // An app answer only exists for Android.
    devices:
      needs.app !== "unsure" && pick("device").includes("android")
        ? ["android"]
        : pick("device"),
    pages: pick("page"),
    needs,
    unknown: useful.filter((w) => !hits(w, all)),
    otherTime: !!time && !(time[1] === "5" && time[2].startsWith("m")),
  };
}
