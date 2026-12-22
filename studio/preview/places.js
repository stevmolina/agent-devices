// The whole Studio in four places. Every page keeps its own address (#usage,
// #qa and so on), so old links and bookmarks still work.
export const places = [
  // Start, watch, control and stop a device.
  { id: "devices", name: "Devices", pages: ["live"] },
  // What already happened: recordings, last screens, tasks.
  { id: "history", name: "History", pages: ["history"] },
  // Check a website or an app.
  {
    id: "tests",
    name: "Tests",
    pages: ["linux", "qa", "sandboxes", "templates"],
  },
  // Set once, then forget.
  {
    id: "settings",
    name: "Settings",
    pages: [
      "general",
      "usage",
      "limits",
      "billing",
      "connections",
      "keys",
      "secrets",
      "hooks",
      "members",
    ],
  },
];
export const placeOf = (page) => places.find((p) => p.pages.includes(page));
