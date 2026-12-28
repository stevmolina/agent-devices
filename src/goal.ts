// Reads what a goal needs, without a model call. English and Spanish.
export const platforms = [
  "web",
  "ios",
  "ipados",
  "watchos",
  "android",
  "macos",
  "linux",
] as const;
export type Platform = (typeof platforms)[number];
export type Stage = { platform: Platform; native: boolean; why: string };
export type Reading = {
  needs: { platforms: Platform[]; native: boolean; why: string };
  stages: Stage[];
};

const names: Record<Platform, string> = {
  web: "a web page",
  ios: "an iPhone",
  ipados: "an iPad",
  watchos: "an Apple Watch",
  android: "Android",
  macos: "a Mac",
  linux: "Linux",
};

// A screen size is not a device: "iPhone-sized", "tamaño celular".
const sizes =
  /\b(?:(?:iphone|ipad|android|phone|mobile|tablet)[\s-]*(?:sized?|width|viewport|resolution)|(?:tamano|ancho) (?:de |del )?(?:un )?(?:iphone|ipad|android|celular|telefono|movil|tablet))\b/g;
const word = (pattern: string) => `(?:${pattern})`;
// Cheapest first: an Android minute costs less than an Apple one.
const natives: [Platform, string][] = [
  ["android", word("android|apk|kotlin|emulator|emulador|play store")],
  [
    "ios",
    word("iphones?|ios|swift|swiftui|xcode|testflight|ipa|simulator|simulador"),
  ],
  ["ipados", word("ipads?|ipados")],
  [
    "watchos",
    word(
      "apple watch|watchos|watch app|(?:on|en) (?:the |my |el |mi )?(?:watch|reloj)",
    ),
  ],
  [
    "macos",
    word("macos|mac os|mac ?app|mac desktop|app (?:de |para )?(?:la )?mac"),
  ],
];
const generic = word("native app|app nativa|aplicacion nativa|nativ[oa]s?");
const phoneApp = word(
  "(?:phone|mobile) app|(?:app|aplicacion) (?:movil|(?:de |del )(?:celular|telefono|movil))",
);
const installs = word("install|instalar?|instale");
// Words that ask for a web check even when a native one is asked for too.
const web =
  /(?:https?:\/\/|\bwww\.|\b(?:web|website|webpage|web app|site|page|landing|url|browser|responsive|sitio|pagina|navegador)\b)/;

function mentions(text: string, pattern: string) {
  const all = new RegExp(`\\b${pattern}\\b`, "g");
  // "no iPhone needed" and "sin Android" ask for nothing.
  const negated = new RegExp(
    `\\b(?:no|not|without|sin)(?: need (?:for|of))?(?: (?:an?|the|un|una|el|la))? ${pattern}\\b`,
    "g",
  );
  return all.test(text.replace(negated, " "));
}

export function readGoal(goal: string, platform?: Platform): Reading {
  if (platform) {
    const native = platform !== "web" && platform !== "linux";
    const why = `You asked for ${platform}.`;
    return {
      needs: { platforms: [platform], native, why },
      stages: [{ platform, native, why }],
    };
  }
  const text = goal
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(sizes, " screen size ");
  // "Android emulator" and "iPad simulator" name one platform, not two.
  const plain = text
    .replace(
      /\bandroid (?:emulator|simulator|emulador|simulador)\b/g,
      "android",
    )
    .replace(/\b(ipad|apple watch|watch) (?:simulator|simulador)\b/g, "$1 app");
  // An "emulator" of a named Apple device is that device, not Android.
  const apple = natives.some(
    ([name, pattern]) => name !== "android" && mentions(plain, pattern),
  );
  const found = natives
    .filter(([name, pattern]) =>
      mentions(
        plain,
        name === "android" && apple
          ? word("android|apk|kotlin|play store")
          : pattern,
      ),
    )
    .map(([name]) => name);
  // Any phone answers a generic native goal, so take the cheaper one.
  // A page about a phone app is still a page, unless the goal installs the app.
  if (
    !found.length &&
    (mentions(plain, generic) ||
      (mentions(plain, phoneApp) &&
        (!web.test(text) || mentions(plain, installs))))
  )
    found.push("android");
  if (!found.length) {
    const why = "The goal needs a web page only.";
    return {
      needs: { platforms: ["web"], native: false, why },
      stages: [{ platform: "web", native: false, why }],
    };
  }
  const stages: Stage[] = [
    ...(web.test(text)
      ? [
          {
            platform: "web" as const,
            native: false,
            why: "The goal also names a web page.",
          },
        ]
      : []),
    ...found.map((name) => ({
      platform: name,
      native: true,
      why: `The goal needs ${names[name]}.`,
    })),
  ];
  return {
    needs: {
      platforms: stages.map((s) => s.platform),
      native: true,
      why: `The goal needs ${stages.map((s) => names[s.platform]).join(" and ")}.`,
    },
    stages,
  };
}
