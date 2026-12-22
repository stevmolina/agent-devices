// Illustrative data only. Clips are staged sequences from the local print shop.
function exampleRun(fixed) {
  const targets = [
    "MacBook Air",
    "Dell XPS",
    "ThinkPad",
    "iPhone 15",
    "iPad Air",
    "Galaxy S23",
  ].map((name, i) => ({
    name,
    environment:
      ["WebKit", "Edge", "Chrome", "WebKit", "WebKit", "Chrome"][i] +
      " · " +
      (i % 2 ? "es-AR" : "en-US"),
    type: "Browser profile",
    duration: i === 4 ? "Unavailable" : "2m 14s",
    interventions: i === 4 ? 1 : 0,
    costUSD: null,
    release: i === 4 ? "Unavailable" : "Released",
  }));
  function check(name, expected, steps) {
    return {
      name,
      expected,
      steps,
      results: targets.map((target, i) => {
        if (i === 4)
          return {
            status: "Blocked",
            actual: "Session unavailable. No device was allocated.",
          };
        const replay = i === 3 && name === "Reload cart";
        const failure = replay && !fixed;
        return {
          status: failure ? "Failed" : "Passed",
          actual: failure ? "1 print · $12.50" : expected,
          ...(replay
            ? {
                video: fixed ? "after.mp4" : "before.mp4",
                second: 3,
                log:
                  "Cart after reload · quantity " +
                  (fixed ? 2 : 1) +
                  " · total " +
                  (fixed ? 2500 : 1250) +
                  " cents",
              }
            : {}),
        };
      }),
    };
  }
  return {
    id: fixed ? "Run 042" : "Run 041",
    revision: fixed ? "v1.4.1" : "v1.4.0",
    finishedAt: fixed ? "2026-12-13T17:08:00Z" : "2026-12-13T17:00:00Z",
    duration: "2m 34s",
    targets,
    apps: [
      {
        name: "Vista Store",
        cases: [
          check("Find a print", "Dolomites is visible", [
            "Open the catalog",
            "Find Dolomites",
          ]),
          check("Add two prints", "2 prints · $25.00", [
            "Add Dolomites",
            "Increase quantity to two",
          ]),
          check("Reload cart", "2 prints · $25.00", [
            "Open the catalog",
            "Add one Dolomites print",
            "Increase quantity to two",
            "Reload and check quantity and total",
          ]),
          check("Apply coupon", "$2.50 discount", [
            "Add two prints",
            "Apply SAVE10",
          ]),
          check("Checkout total", "$22.50", [
            "Open a cart with two prints",
            "Apply SAVE10",
            "Verify the order total before payment",
          ]),
        ],
      },
      {
        name: "Vista Studio",
        cases: [
          check("Sign in", "Workspace opens", [
            "Sign in with the test account",
          ]),
          check("Save a draft", "Draft persists", [
            "Create a draft",
            "Save and reload",
          ]),
          check("Export image", "PNG file available", [
            "Open draft",
            "Select Export PNG",
          ]),
        ],
      },
    ],
  };
}
export const example = {
  demo: true,
  runs: [exampleRun(false), exampleRun(true)],
};
