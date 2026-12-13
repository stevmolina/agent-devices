export function get<T extends HTMLElement = HTMLElement>(id: string) {
  const el = document.getElementById(id);
  if (!el) throw new Error("Missing element " + id);
  return el as T;
}
export function readPreference(key: string) {
  try {
    return localStorage.getItem("studio." + key);
  } catch {
    return null;
  }
}
export function savePreference(key: string, value: string) {
  try {
    localStorage.setItem("studio." + key, value);
  } catch {
    /* Storage is optional in private browsing. */
  }
}
const paths: Record<string, string> = {
  mac: "M4 17V5q0-1 1-1h14q1 0 1 1v12M2 17h20l-1 2H3zM11 6h2",
  dell: "M3 5l8-1v7H3zM14 3.6l7-1V11h-7zM3 14h8v6l-8-1zM14 14h7v7.4l-7-1z",
  thinkpad:
    "M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2zM6 9l3 3-3 3m6 0h5",
  iphone: "M8 2h8q2 0 2 2v16q0 2-2 2H8q-2 0-2-2V4q0-2 2-2zM11 4h2",
  galaxy: "M6 8L4 5m14 3 2-3M2 17a10 10 0 0 1 20 0zM8 13h.1M16 13h.1",
  tab: "M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2zM5 12h.1",

  check: "M5 12l4 4L19 6",
  chevron: "M6 9l6 6 6-6",
  copy: "M9 9h12v12H9zM15 6V3H3v12h3",
  link: "M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2",
  help: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M9 9a3 3 0 1 1 4 2.83Q12 12.3 12 14M12 17h.01",
  moon: "M21 13A9 9 0 0 1 11 3a9.1 9.1 0 1 0 10 10Z",
  globe:
    "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2Q4 12 12 22Q20 12 12 2",
  desktop: "M2 4h20v13H2zM12 17v4M7 21h10",
  phone: "M7 2h10q1 0 1 2v16q0 2-1 2H7q-1 0-1-2V4q0-2 1-2M11 19h2",
  tablet: "M5 2h14q1 0 1 2v16q0 2-1 2H5q-1 0-1-2V4q0-2 1-2M11 19h2",
  arrow: "M4 12h16m-7-7 7 7-7 7",
  minus: "M5 12h14",
  plus: "M5 12h14M12 5v14",
  focus: "M4 20 20 4M11 4h9v9M4 11v9h9",
  close: "M5 5l14 14M5 19 19 5",
  bag: "M4 8h16l1 13H3zM8 10V7a4 4 0 1 1 8 0v3",
  mountains: "M1 19 9 4l8 15zM12 10l3-5 8 14h-3",
};
export function icon(name: string, fallback = "desktop") {
  return (
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    (paths[name] ?? paths[fallback]) +
    '"/></svg>'
  );
}
