import { connections } from "./connections.js";
import { linux } from "./linux.js";
import { viewerSelection, watchLinux } from "./beta-viewer.js";
import { devices } from "./devices.js";
import { deviceFlow } from "./device-flow.js";
import { askBox } from "./box.js";
import { usage as deviceUsage } from "./usage.js";
import { history as pastSessions } from "./history.js";
import { gallery } from "./gallery.js";
import { placeOf, places } from "./places.js";
import {
  connect,
  checkSession,
  importedProject,
  persist,
  upload,
  endSession,
} from "./sync.js";
const cloud =
  ["/dashboard", "/studio-api/ui/dashboard"].includes(location.pathname) &&
  new URLSearchParams(location.search).get("demo") !== "1";
const local = location.pathname === "/local";
import { showMonitors, forgetViewer } from "./monitors.js";
import { activity, elapsed } from "./activity.js";
import { loadReport } from "./report.js";
import { restore, save, signOut, unlock } from "./vault.js";
import { createDevices } from "./profiles.js";
import { icon } from "./ui.js";
const $ = (id) => document.getElementById(id);
const pages = {
  sandboxes: [
    "Browser previews",
    "M12 2 2 7v10l10 5 10-5V7zM2 7l10 5 10-5M12 12v10",
  ],
  live: ["Devices", "M2 4h20v14H2zM8 21h8M12 18v3M5 11h4l2-4 3 8 2-4h3"],
  templates: [
    "Preview templates",
    "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  ],
  history: ["History", "M12 3a9 9 0 1 0 9 9M12 7v5l4 2M21 3v5h-5"],
  linux: ["Linux checks", "M4 3h16v13H4zM8 21h8M12 16v5M8 7l3 3-3 3M13 13h3"],
  qa: ["Test report", "M5 3h14v18H5zM8 9l2 2 5-5M8 16h8"],
  keys: ["API keys", "M9 14a6 6 0 1 1 2 2l-3 3H5v3H2v-4zM16 8h.1"],
  secrets: ["Secrets", "M4 10h16v11H4zM7 10V7a5 5 0 0 1 10 0v3M12 14v3"],
  hooks: [
    "Webhooks",
    "M7 15l4-7a3 3 0 1 1 4 0M14 10l4 6a3 3 0 1 1-4 2M13 18H6a3 3 0 1 1 1-5",
  ],
  general: ["General", "M3 6h4m4 0h10M3 17h11m4 0h3M7 3h4v6H7zM14 14h4v6h-4z"],
  usage: ["Usage", "M4 20v-6M9 20V7m5 13V4m5 16V10"],
  limits: ["Limits", "M3 18a10 10 0 1 1 18 0M12 14l5-6M11 15h2"],
  billing: ["Costs", "M2 5h20v14H2zM2 10h20M6 15h3"],
  members: [
    "Members",
    "M3 21v-2a6 6 0 0 1 12 0v2M9 3a4 4 0 1 0 .1 0M16 4a4 4 0 0 1 0 7m1 3q5 0 5 7",
  ],
  connections: [
    "Connections",
    "M9 2v6M15 2v6M6 8h12v3a6 6 0 0 1-12 0zM12 17v5",
  ],
};
if (cloud)
  for (const key of ["keys", "hooks", "secrets", "members"]) delete pages[key];
if (!cloud) {
  delete pages.linux;
  delete pages.history;
  delete pages.connections;
}
const icons = {
  expand: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  desktop: "M3 4h18v13H3zM8 21h8m-4-4v4",
  phone: "M7 2h10q1 0 1 1v18q0 1-1 1H7q-1 0-1-1V3q0-1 1-1M11 19h2",
  tablet: "M4 2h16v20H4zM11 19h2",
  arrow: "M5 19 19 5M6 5h13v13",
  filter: "M3 6h18M6 12h12m-9 6h6",
  search: "M10 3a7 7 0 1 0 .01 0M15 15l6 6",
  folder: "M2 5h8l2 2h10v13H2z",
  menu: "M3 6h18M3 12h18M3 18h18",
  back: "M20 12H4M10 6l-6 6 6 6",
  plus: "M4 12h16M12 4v16",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.1M3 12h.1M3 18h.1",
};
const glyph = (k) =>
  `<svg class="glyph" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[k] || pages[k][1]}"/></svg>`;
const esc = (v) =>
  String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const profiles = createDevices(null);
const uid = () => crypto.randomUUID();
const date = (time) =>
  new Date(time).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
const project = (name) => ({
  id: uid(),
  name,
  templates: profiles.map((p) => ({
    id: uid(),
    name: p.name + " browser",
    model: p.model,
    builtin: true,
  })),
  builds: [],
  sandboxes: [],
  ...(cloud ? {} : { secrets: [], hooks: [], keys: [], members: [] }),
  max: 6,
  budget: 0,
});
// A demo never opens or saves a vault, even in a tab with an existing ticket.
const demo =
  location.pathname === "/dashboard" &&
  new URLSearchParams(location.search).get("demo") === "1";
function demoAccount() {
  const vista = project("Vista");
  const now = Date.now();
  vista.sandboxes = profiles.slice(0, 6).map((p, i) => ({
    id: uid(),
    name: ["Checkout", "Storefront", "Catalog", "Cart", "Studio", "Sign in"][i],
    model: p.model,
    browser: ["WebKit", "Edge", "Chrome", "WebKit", "WebKit", "Chrome"][i],
    url: "",
    started: now - [56, 48, 36, 17, 25, 9][i] * 60000,
    ...(i === 4 ? { ended: now - 12 * 60000 } : {}),
  }));
  return {
    email: "demo@example.com",
    workspace: "Demo workspace",
    projects: [vista],
    current: 0,
  };
}
const sheet = $("sheet"),
  section = $("section");
let account, active, route, toastTimer, run, loaded;
const requested = () =>
  location.hash.slice(1) ||
  (cloud ? "live" : local || demo ? "sandboxes" : "qa");
const showError = (e) =>
  e.name === "QuotaExceededError"
    ? "Browser storage is full. Export your data and make space."
    : e.message;
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 3600);
}
function ask(title, body, action, callback) {
  sheet.innerHTML = `<form class="stack"><div class="row"><h2 tabindex="-1">${esc(title)}</h2><button type="button" aria-label="Close" id="dismiss"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4 4 8 8M4 12l8-8" /></svg></button></div>${body}<p class="error" role="alert" hidden></p>${action ? `<div class="inline"><button class="primary">${esc(action)}</button></div>` : ""}</form>`;
  $("dismiss").onclick = () => sheet.close();
  sheet.querySelector("form").onsubmit = async (e) => {
    e.preventDefault();
    if (!callback) return;
    const btn = e.target.querySelector(".primary");
    btn.disabled = true;
    try {
      await callback(Object.fromEntries(new FormData(e.target)));
      if (e.target.isConnected) sheet.close();
    } catch (error) {
      const msg = e.target.querySelector(".error");
      msg.hidden = false;
      msg.textContent = showError(error);
    } finally {
      btn.disabled = false;
    }
  };
  if (!sheet.open) sheet.showModal();
  sheet
    .querySelector("form :is(input, select):not([hidden]), h2")
    ?.focus({ preventScroll: true });
}
const field = (label, name, value = "", type = "text", attrs = "") =>
  `<label>${label}<input required name="${name}" type="${type}" value="${esc(value)}" maxlength="120" ${attrs}></label>`;
const choice = (label, name, list, value) =>
  `<label>${label}<select name="${name}">${list.map(([key, title]) => `<option value="${esc(key)}" ${key === value ? "selected" : ""}>${esc(title)}</option>`).join("")}</select></label>`;
function auth(create = false) {
  document.title = (create ? "Create profile" : "Sign in") + " · Shiply";
  document.body.className = "locked";
  $("qa").hidden = true;
  section.hidden = false;
  section.innerHTML = `<form id="auth" class="stack"><a class="brand" href="/"><span class="mark" aria-hidden="true"></span>Shiply</a><h1>${create ? "Create profile" : "Sign in"}</h1><p>Local workspace · This profile and its encrypted data stay in this browser. ${create ? "Use a unique password. There is no recovery if you lose it." : ""}</p>
 ${field("Email", "email", "", "email", 'autocomplete="username"')}
 ${field("Password", "pass", "", "password", `minlength="10" autocomplete="${create ? "new" : "current"}-password" placeholder="At least 10 characters"`)}
 ${create ? field("Confirm password", "confirm", "", "password", 'autocomplete="new-password"') : ""}
 <p role="alert" class="danger"></p><button class="primary">${create ? "Create local profile" : "Sign in"}</button>
 ${create ? "" : '<a class="outline action" id="demo" href="/dashboard?demo=1">Continue as demo</a>'}
 <button type="button" id="switch">${create ? "Already have a profile? Sign in" : "Create a local profile"}</button><a href="/qa">Explore the demo report →</a></form>`;
  $("switch").onclick = () => auth(!create);
  $("auth").onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target,
      btn = form.querySelector(".primary");
    if (btn.disabled) return;
    btn.disabled = true;
    const { email, pass, confirm } = Object.fromEntries(new FormData(form));
    try {
      if (create && pass !== confirm) throw Error("Passwords must match.");
      account = await unlock(
        email,
        pass,
        create
          ? {
              email,
              workspace: "Personal workspace",
              projects: [project("My project")],
              current: 0,
            }
          : null,
      );
      sessionStorage.setItem("studio.signed", "yes");
      document.body.className = "";
      draw();
    } catch (err) {
      form.querySelector('[role="alert"]').textContent = showError(err);
    } finally {
      btn.disabled = false;
    }
  };
}
function logout() {
  forgetViewer();
  stopMonitors?.();
  if (cloud) return endSession().catch((e) => toast(e.message));

  if (demo) return location.replace("/dashboard");
  signOut();
  sessionStorage.removeItem("studio.signed");
  location.replace("/local");
}
// The box, opened over any page. On Devices it shares that page's devices.
let devicesPage;
function jump() {
  const dialog = $("ask");
  if (dialog.open) return;
  if (devicesPage?.asking()) return devicesPage.focus();
  const go = (page) => {
    dialog.close();
    if (route !== page) location.hash = page;
  };
  const own =
    cloud && !devicesPage
      ? deviceFlow({ toast, onChange: (state) => box.update(state) })
      : undefined;
  const box = askBox({
    flow: devicesPage?.flow ?? own,
    esc,
    toast,
    pages: boxPages(go),
    started(lease, name) {
      if (!dialog.open) return toast(name + " is running");
      go("live");
      devicesPage?.show(lease);
    },
    opened(lease) {
      go("live");
      devicesPage?.show(lease);
    },
  });
  const unwatch = devicesPage?.watch((state) => box.update(state));
  dialog.replaceChildren(box.root);
  dialog.onclick = (e) => {
    if (e.target === dialog) dialog.close();
  };
  dialog.onkeydown = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      dialog.close();
    }
  };
  dialog.addEventListener(
    "close",
    () => {
      unwatch?.();
      own?.close();
      box.close();
    },
    { once: true },
  );
  dialog.showModal();
  box.focus();
}
const boxPages = (go) => [
  ...Object.entries(pages).map(([id, [name]]) => ({
    id,
    name,
    place: placeOf(id).name,
    open: () => go(id),
  })),
  ...(account
    ? [
        {
          id: "account",
          name: "Account",
          place: "Sign out",
          open() {
            $("ask").close();
            $("account").click();
          },
        },
      ]
    : []),
];
function shell() {
  $("top").innerHTML =
    `<a href="/" class="brand"><span class="mark" aria-hidden="true"></span><span>Shiply</span></a>
 <button type="button" id="jump"><span>What do you need?</span><kbd aria-hidden="true">${/Mac|iP/.test(navigator.platform) ? "⌘K" : "Ctrl K"}</kbd></button>
 <div class="me">${demo ? '<a href="/dashboard">Exit demo</a>' : ""}${account ? '<button type="button" id="account">Account</button>' : '<a href="/dashboard">Sign in</a>'}</div>`;
  const link = (k, name, on) =>
    `<a href="${account || k === "qa" ? "" : "/dashboard"}#${k}" ${on ? 'aria-current="page"' : ""}>${name}</a>`;
  const here = placeOf(route);
  const shown = (place) => place.pages.filter((k) => Object.hasOwn(pages, k));
  $("rail").innerHTML = places
    .filter((place) => shown(place).length)
    .map((place) => link(shown(place)[0], place.name, place === here))
    .join("");
  const inside = shown(here);
  $("subnav").hidden = inside.length < 2;
  $("subnav").innerHTML =
    `<div>${inside.map((k) => link(k, pages[k][0], k === route)).join("")}</div>${account ? `<select id="projects" aria-label="Project">${account.projects.map((p, i) => `<option value="${i}" ${account.current === i ? "selected" : ""}>${esc(p.name)}</option>`).join("")}<option value="new">New project…</option></select>` : ""}`;
  $("jump").onclick = jump;
  if (!account) return;

  $("account").onclick = () => {
    if (cloud) {
      ask(
        "Personal workspace",
        `<p>${esc(account.email)} · ${esc(account.role)}</p><p>Private to your account. Browser previews use no paid devices.</p><div class="inline"><button type="button" class="outline" id="importLocal">Import local profile</button><button type="button" id="lock" class="outline">Sign out</button></div><a href="/">Preview a website on several screens</a><a href="/local">Open encrypted local profiles</a>`,
      );
      $("importLocal").disabled = account.role === "viewer";
      $("importLocal").onclick = () =>
        ask(
          "Import local profile",
          field("Local profile email", "email", account.email, "email") +
            field(
              "Local password",
              "password",
              "",
              "password",
              'autocomplete="off"',
            ) +
            `<p>Copy all projects, device settings, preview URLs and reports to ${esc(account.email)}. Local originals stay here. Passwords, secrets, keys, members and webhooks stay on this browser.</p>`,
          "Copy to my workspace",
          async ({ email, password }) => {
            const old = await unlock(email, password, null, false);
            await commit(() => {
              account.projects.push(...old.projects.map(importedProject));
              account.current = account.projects.length - old.projects.length;
            }, "Projects imported");
          },
        );
    } else
      ask(
        "Local profile",
        `<p>${esc(account.email)}</p><p>Stored on this browser. Sign out to lock your workspace.</p><button type="button" id="lock" class="outline">Sign out</button>`,
      );
    $("lock").onclick = logout;
  };
  if (cloud && account.role === "viewer")
    $("projects").lastElementChild.disabled = true;
  $("projects").onchange = (e) => {
    if (cloud && account.role === "viewer") {
      account.current = Number(e.target.value);
      draw();
      return;
    }
    if (e.target.value === "new") {
      e.target.value = String(account.current);
      ask(
        "New project",
        field("Project name", "name"),
        "Create project",
        ({ name }) =>
          commit(() => {
            account.projects.push(project(cleanName(name)));
            account.current = account.projects.length - 1;
          }),
      );
    } else
      commit(() => (account.current = Number(e.target.value))).catch((e) =>
        toast(showError(e)),
      );
  };
}
function cleanName(s) {
  if (!s.trim()) throw Error("Enter a name.");
  return s.trim();
}
let busy = false;
async function commit(change, message) {
  if (cloud && account.role === "viewer") throw Error("Read-only access.");
  if (busy) throw Error("Save in progress. Try again.");
  busy = true;
  const backup = structuredClone(account);
  try {
    change();
    if (cloud) await persist(account);
    else if (!demo) await save(account);
  } catch (e) {
    account = backup;
    active = account.projects[account.current];
    throw e;
  } finally {
    busy = false;
  }
  draw();
  if (message) toast(message);
}
let stopMonitors;
function draw() {
  stopMonitors?.();
  stopMonitors = undefined;
  clearInterval(refreshActivity);
  route = Object.hasOwn(pages, requested()) ? requested() : "sandboxes";
  if (!account && (route !== "qa" || cloud || local))
    return local ? auth() : location.replace("/dashboard");
  document.body.classList.remove("locked");
  active = account?.projects[account.current];
  if (loaded !== active?.id) forgetViewer();
  document.title = pages[route][0] + " · Shiply";
  shell();
  if (loaded !== active?.id || !run) {
    loaded = active?.id;
    loadReport(active?.report, cloud ? active?.clips : undefined);
  }
  $("qa").hidden = route !== "qa";
  section.hidden = route === "qa";
  document.body.dataset.place = placeOf(route).id;
  section.dataset.page = route;
  section.innerHTML = "";
  if (route !== "qa") views[route]();
}
function heading(text, action, fn) {
  section.innerHTML = `<div class="row title"><div><h1>${pages[route][0]}</h1><p>${text}</p></div>${action ? `<button class="primary" id="create">${action}</button>` : ""}</div><div id="body"></div>`;
  if (action) $("create").onclick = fn;
}
const badge = (v, on = false) =>
  `<span class="badge ${on ? "live" : ""}">${esc(v)}</span>`;
const btn = (action, text, danger = false) =>
  `<button class="${danger ? "danger" : "outline"}" data-op="${action}">${text}</button>`;
function table(
  columns,
  rows,
  render,
  onAction,
  empty = "No entries yet",
  filters = [],
) {
  $("body").insertAdjacentHTML(
    "beforeend",
    `<div class="toolbar"><label class="searchbox">${glyph("search")}<input type="search" id="search" placeholder="Search by name or ID…" aria-label="Search"></label>${filters.length ? `<select id="scope" aria-label="Filter"><option value="">All types</option>${filters.map((f) => `<option>${esc(f)}</option>`).join("")}</select>` : ""}<span class="count" id="count"></span></div><div id="rows"></div>`,
  );
  let sortDirection = 0;
  function update() {
    const q = $("search").value.toLowerCase();
    const visible = rows.filter(
      (r) =>
        [r.name, r.id, r.platform, r.browser]
          .join(" ")
          .toLowerCase()
          .includes(q) &&
        (!$("scope")?.value || r.category === $("scope").value),
    );
    if (sortDirection)
      visible.sort(
        (a, b) =>
          sortDirection *
          (a.platform || a.name).localeCompare(b.platform || b.name),
      );
    $("count").textContent = visible.length + " of " + rows.length;
    $("rows").innerHTML = visible.length
      ? `<div class="scroll"><table><thead><tr>${columns.map((c, i) => `<th>${i ? c : `<button id="sort">${c} ${sortDirection === 1 ? "↑" : sortDirection === -1 ? "↓" : "↕"}</button>`}</th>`).join("")}</tr></thead><tbody>${visible
          .map(
            (r) =>
              `<tr data-id="${esc(r.id)}">${render(r)
                .map((v) => `<td>${v}</td>`)
                .join("")}</tr>`,
          )
          .join("")}</tbody></table></div>`
      : `<div class="empty"><p>${rows.length ? "No matches. Try another search." : empty}</p></div>`;
    if ($("sort"))
      $("sort").onclick = () => {
        sortDirection = sortDirection === 1 ? -1 : 1;
        update();
      };
  }
  $("search").oninput = update;
  if ($("scope")) $("scope").onchange = update;
  $("rows").onclick = (e) => {
    const b = e.target.closest("[data-op]");
    if (!b) return;
    const row = rows.find((r) => r.id === b.closest("tr").dataset.id);
    onAction(b.dataset.op, row);
  };
  update();
}
function remove(kind, row, verb = "Delete") {
  ask(
    verb + " " + row.name + "?",
    "<p>This action affects this project only.</p>",
    verb,
    () =>
      commit(
        () => (active[kind] = active[kind].filter((r) => r.id !== row.id)),
      ),
  );
}
function download(name, data) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
  );
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 2000);
}
function validURL(value) {
  if (!value) return "";
  const u = new URL(value);
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.origin === location.origin
  )
    throw Error("Enter an external HTTPS URL without credentials.");
  return u.href;
}
const modelName = (m) => profiles.find((p) => p.model === m)?.name;
const platforms = profiles.map((p) => [p.model, p.name]);
const address = (url = "") =>
  field(
    "Website · leave empty for the sample app",
    "url",
    url,
    "url",
    'placeholder="https://example.com"',
  ).replace("required", "");
function templateForm(row) {
  ask(
    row ? "Edit template" : "New template",
    field("Name", "name", row?.name) +
      choice("Platform", "model", platforms, row?.model) +
      address(row?.url),
    "Save template",
    ({ name, model, url }) =>
      commit(() => {
        const t = {
          id: row?.id || uid(),
          name: cleanName(name),
          model,
          url: validURL(url),
          updated: Date.now(),
        };
        active.templates = active.templates.filter((x) => x.id !== t.id);
        active.templates.unshift(t);
      }),
  );
}
let builds = false;
function templates() {
  heading(
    "Reusable browser configurations for your projects.",
    "New template",
    () => templateForm(),
  );
  $("body").innerHTML =
    `<div class="tabs"><button id="listTab" class="${builds ? "" : "on"}">${glyph("list")}List</button><button id="buildTab" class="${builds ? "on" : ""}">${glyph("sandboxes")}Builds</button></div>`;
  $("listTab").onclick = () => {
    builds = false;
    templates();
  };
  $("buildTab").onclick = () => {
    builds = true;
    templates();
  };
  const kind = builds ? "builds" : "templates";
  if (builds)
    $("body").insertAdjacentHTML(
      "beforeend",
      "<p>Versioned snapshots of browser settings. Launch a build to reuse its saved configuration.</p>",
    );
  const rows = active[kind].map((t) => ({
    ...t,
    category: t.builtin ? "Built-in" : "Project",
  }));
  table(
    ["Name", "ID", "Platform", builds ? "Built" : "Updated", "Source", ""],
    rows,
    (t) => [
      `<div class="inline">${icon(profiles.find((p) => p.model === t.model).type)}${esc(t.name)}</div>`,
      `<code title="${t.id}">${t.id.slice(0, 10)}</code>`,
      modelName(t.model),
      t.updated ? date(t.updated) : "Not known",
      badge(t.category),
      `<div class="inline">${btn("start", "Launch")}${builds ? "" : btn("build", "Build")}${t.builtin || builds ? "" : btn("edit", "Edit")}${t.builtin ? "" : btn("delete", "Delete", true)}</div>`,
    ],
    (op, t) => {
      if (op === "start") launch(t);
      if (op === "edit") templateForm(t);
      if (op === "delete") remove(kind, t);
      if (op === "build")
        commit(() => {
          active.builds.unshift({
            name: t.name,
            id: uid(),
            model: t.model,
            url: t.url,
            updated: Date.now(),
          });
          builds = true;
        }, "Configuration saved").catch((e) => toast(showError(e)));
    },
    "Use Build in the template list to save a version.",
    builds ? [] : ["Built-in", "Project"],
  );
}
function launch(template = active.templates[0]) {
  ask(
    "Launch browser sandbox",
    field("Name", "name", template.name) +
      choice("Platform", "model", platforms, template.model) +
      address(template.url) +
      "<p>Uses this browser. Sites that block embedding may not load.</p>",
    "Launch",
    async ({ name, model, url }) => {
      const sandbox = {
        name: cleanName(name),
        model,
        url: validURL(url),
        id: uid(),
        started: Date.now(),
        browser: localBrowser(),
      };
      await commit(() => {
        if (active.sandboxes.filter((s) => !s.ended).length >= active.max)
          throw Error("Close a sandbox or change the project limit.");
        active.sandboxes.unshift(sandbox);
      });
      if (route === "live") return;
      history.pushState(null, "", "#sandboxes");
      draw();
      preview(sandbox);
    },
  );
}
function previewFrame(s) {
  const frame = document.createElement("iframe");
  frame.title = s.name;
  frame.referrerPolicy = "no-referrer";
  frame.setAttribute("sandbox", "allow-scripts allow-forms");
  frame.src = s.url || "/sample-app.html";
  if (!s.url) frame.removeAttribute("sandbox");
  return frame;
}
function preview(s) {
  const device = profiles.find((p) => p.model === s.model);
  const frame = previewFrame(s);
  ask(
    s.name,
    `<p>${device.name} · ${device.width} × ${device.height} · Browser preview</p><div id="canvas"></div>${s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">Open website ↗</a>` : ""}`,
  );
  const canvas = $("canvas");
  canvas.append(frame);
  function fit() {
    const scale = Math.min(
      canvas.clientWidth / device.width,
      (innerHeight * 0.65) / device.height,
      1,
    );
    canvas.style.height = device.height * scale + "px";
    frame.style.cssText = `width:${device.width}px;height:${device.height}px;transform-origin:top center;transform:translateX(-50%) scale(${scale});position:absolute;left:50%;border:0;background:white`;
  }
  fit();
  window.addEventListener("resize", fit);
  sheet.addEventListener(
    "close",
    () => {
      window.removeEventListener("resize", fit);
      frame.remove();
      canvas.remove();
    },
    { once: true },
  );
}
function localBrowser() {
  const ua = navigator.userAgent;
  if (/Edg(A|iOS)?\//.test(ua)) return "Edge";
  if (/Firefox|FxiOS/.test(ua)) return "Firefox";
  if (/OPR\//.test(ua)) return "Opera";
  if (/Chrome|CriOS/.test(ua)) return "Chrome";
  return ua.includes("Safari") ? "Safari" : "Local";
}

let refreshActivity;
function renderActivity() {
  const now = Date.now();
  const { open, peak, path, minutes } = activity(
    active.sandboxes,
    now,
    active.max,
  );
  const labels = [1, 0.75, 0.5, 0.25, 0].map((fraction) =>
    new Date(now - fraction * minutes * 60000).toLocaleTimeString("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      second: minutes === 1 ? "2-digit" : undefined,
    }),
  );
  $("activity").innerHTML =
    `<div><div class="total"><strong>${open}</strong><span>of ${active.max} open now</span></div></div>
 <div class="plot"><svg viewBox="0 -4 1000 110" preserveAspectRatio="none" role="img" aria-label="Local sandboxes over ${minutes} min, scale 0 to ${peak}, ${open} now">
 <path d="M0 0H1000 M0 50H1000 M0 100H1000" stroke="currentColor" stroke-opacity=".1" />
 <path d="${path}V100H0Z" fill="currentColor" fill-opacity=".06" />
 <path d="${path}" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke" fill="none" />
 </svg><div class="row">${labels.map((l) => `<span>${l}</span>`).join("")}</div></div>`;
  for (const el of section.querySelectorAll("[data-start]"))
    el.textContent = elapsed(Number(el.dataset.start), now);
}
function sandboxes() {
  const rows = active.sandboxes.map((s) => ({
    ...s,
    platform: modelName(s.model),
    category: s.ended ? "Closed" : "Open",
  }));
  const open = rows.filter((s) => !s.ended).length;
  heading(
    `${esc(active.name)} · ${open} open · ${rows.length - open} closed`,
    "New sandbox",
    () => launch(),
  );
  const buttons = document.createElement("div");
  buttons.className = "inline";
  buttons.innerHTML = `<button class="outline action" id="filters" aria-expanded="false" aria-controls="sandboxFilters">${glyph("filter")} Filter</button>`;
  section.querySelector(".title").append(buttons);
  buttons.append($("create"));
  $("body").innerHTML = '<div id="activity"></div>';
  if (!rows.length) {
    $("filters").hidden = true;
    $("body").insertAdjacentHTML(
      "beforeend",
      `<div id="rows"><div class="scroll"><table><thead><tr><th>Device</th><th>Viewport</th><th>Browser</th><th>Local preview</th></tr></thead>
    <tbody>${profiles.map((p) => `<tr><td><div class="device-label">${glyph(p.type)}${esc(p.name)}</div></td><td><code>${p.width} × ${p.height}</code></td><td>${localBrowser()}</td><td><button class="action startPreview" data-model="${p.model}" aria-label="Launch ${p.name} preview">Launch ${glyph("arrow")}</button></td></tr>`).join("")}</tbody></table></div></div>`,
    );
    $("rows").onclick = (e) => {
      const b = e.target.closest("[data-model]");
      if (b)
        launch({
          name: modelName(b.dataset.model) + " browser",
          model: b.dataset.model,
        });
    };
    renderActivity();
    return;
  }
  table(
    ["Device", "Sandbox ID", "Browser", "Status", "Duration", ""],
    rows,
    (s) => {
      const profile = profiles.find((p) => p.model === s.model);
      return [
        `<div class="device-label">${glyph(profile.type)}<span>${esc(profile.name)}<small title="${esc(s.name)}">${esc(s.name)}</small></span></div>`,
        `<code title="${esc(s.id)}">${esc(s.id.slice(0, 8))}</code>`,
        esc(s.browser || "Not known"),
        badge(s.category, !s.ended),
        `<time title="Opened ${date(s.started)} · hours:minutes" ${s.ended ? "" : `data-start="${s.started}"`}>${elapsed(s.started, s.ended || Date.now())}</time>`,
        `<button class="inspectBox" data-op="details" title="Sandbox details" aria-label="Details for ${esc(s.name)}">${glyph("arrow")}</button>`,
      ];
    },
    (_, s) => {
      ask(
        s.name,
        `<p>${esc(s.platform)} · ${esc(s.browser || "Local browser")} · ${s.category}</p><div class="mono">${esc(s.id)}</div><p>Opened ${date(s.started)}${s.ended ? " · Closed " + date(s.ended) : ""}</p><div class="inline">${s.ended ? "" : '<button id="stopBox" type="button" class="outline danger">Close sandbox</button>'}<button type="button" class="primary" id="openBox">${s.ended ? "Relaunch" : "Open"}</button></div>`,
      );
      $("openBox").onclick = () => (s.ended ? launch(s) : preview(s));
      if (!s.ended)
        $("stopBox").onclick = async () => {
          try {
            await commit(
              () =>
                (active.sandboxes.find((x) => x.id === s.id).ended =
                  Date.now()),
            );
            sheet.close();
          } catch (e) {
            toast(showError(e));
          }
        };
    },
    undefined,
    ["Open", "Closed"],
  );
  const toolbar = section.querySelector(".toolbar");
  toolbar.id = "sandboxFilters";
  toolbar.hidden = true;
  $("scope").options[0].text = "All statuses";
  $("filters").onclick = () => {
    toolbar.hidden = !toolbar.hidden;
    $("filters").setAttribute("aria-expanded", String(!toolbar.hidden));
    if (!toolbar.hidden) $("search").focus();
  };
  toolbar.addEventListener("input", () =>
    $("filters").classList.toggle(
      "applied",
      Boolean($("scope").value || $("search").value),
    ),
  );
  renderActivity();
  refreshActivity = setInterval(renderActivity, 5000);
}
function general() {
  heading("Workspace and project preferences.");
  $("body").innerHTML =
    `<form class="panel stack formgrid">${field("Workspace", "workspace", account.workspace)}${field("Project", "name", active.name)}<p>${cloud ? "Private synced workspace · " + esc(account.role) : "Storage · Encrypted local profile on this browser."}</p><div><button class="primary">Save changes</button></div></form>`;
  $("body").querySelector("form").onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    commit(() => {
      account.workspace = cleanName(f.get("workspace"));
      active.name = cleanName(f.get("name"));
    }, "Preferences saved").catch((e) => toast(showError(e)));
  };
}
function limits() {
  heading("Controls for this project’s local previews.");
  $("body").innerHTML =
    `<form class="panel stack formgrid">${field("Maximum open sandboxes", "max", active.max, "number", 'min="1" max="50"')}${field("QA cost warning in USD · 0 disables warnings", "budget", active.budget, "number", 'min="0" max="100000" step=".01"')}<p>Warnings use imported cost data. They do not control provider charges.</p><div><button class="primary">Save limits</button></div></form>`;
  $("body").querySelector("form").onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    commit(() => {
      active.max = Number(f.get("max"));
      active.budget = Number(f.get("budget"));
    }, "Limits saved").catch((e) => toast(showError(e)));
  };
}
function usage() {
  heading("");
  const body = $("body");
  if (cloud) stopMonitors = deviceUsage(body, { esc, toast });
  const logs = active.sandboxes;
  const open = logs.filter((x) => !x.ended).length;
  const costs = (active.report?.runs || [])
    .flatMap((r) => r.targets.map((t) => t.costUSD))
    .filter((x) => Number.isFinite(x) && x >= 0);
  const row = (name, value) =>
    `<li><span>${name}</span><span>${value}</span></li>`;
  body.insertAdjacentHTML(
    "beforeend",
    `<section><h2>Tests in ${esc(active.name)}</h2><ul class="facts">${row("Reported test cost", costs.length ? "$" + costs.reduce((a, b) => a + b, 0).toFixed(2) : "None reported")}${row("Test runs imported", active.report?.runs.length || 0)}${row("Browser previews opened, free", logs.length)}${row("Browser previews open now", `${open} of ${esc(active.max)}`)}</ul><button class="outline" id="usageExport">Export previews</button></section>`,
  );
  $("usageExport").onclick = () =>
    download(
      "usage.json",
      logs.map(({ id, model, started, ended }) => ({
        id,
        model,
        started,
        ended,
      })),
    );
}
function billing() {
  heading("Local previews are unmetered. No payment provider is connected.");
  const runs = active.report?.runs || [];
  const charges = runs.flatMap((r) => r.targets.map((t) => t.costUSD));
  const known = charges.filter((x) => Number.isFinite(x) && x >= 0);
  const total = known.reduce((a, b) => a + b, 0);
  $("body").innerHTML =
    `<div class="panel"><h2>Browser previews</h2><p>No subscription or payment method is required for local previews.</p><h2>Reported QA costs</h2><strong>${known.length ? "$" + total.toFixed(2) : "Unavailable"}</strong><p>${known.length} of ${charges.length} sessions include costs in the imported report. This is not an invoice.</p>${active.budget && total >= active.budget ? '<p class="danger">Project cost warning reached.</p>' : ""}<div class="inline"><a class="outline action" href="#limits">Manage warnings</a><button id="costs" class="outline">Export costs</button></div></div>`;
  $("costs").onclick = () =>
    download(
      "costs.json",
      runs.map((r) => ({
        id: r.id,
        targets: r.targets.map(({ name, costUSD }) => ({
          name,
          costUSD: costUSD ?? null,
        })),
      })),
    );
}
function secrets() {
  heading(
    demo
      ? "Use sample values only. Changes reset on reload."
      : "Values are encrypted in your local profile. They are never injected into preview websites.",
    "Add secret",
    () => {
      ask(
        "Add secret",
        field(
          "Variable name",
          "name",
          "",
          "text",
          'pattern="[A-Za-z_][A-Za-z0-9_]*"',
        ) +
          field(
            "Value",
            "value",
            "",
            "password",
            'autocomplete="new-password"',
          ).replace('maxlength="120"', 'maxlength="4096"'),
        "Save secret",
        ({ name, value }) =>
          commit(() => {
            if (active.secrets.some((x) => x.name === name))
              throw Error("Name already exists.");
            active.secrets.unshift({
              id: uid(),
              name,
              value,
              created: Date.now(),
            });
          }),
      );
    },
  );
  table(
    ["Variable", "Value", "Created", ""],
    active.secrets,
    (r) => [
      esc(r.name),
      "••••••••",
      date(r.created),
      btn("copy", "Copy") + btn("delete", "Delete", true),
    ],
    async (op, r) => {
      if (op === "delete") return remove("secrets", r);
      try {
        await navigator.clipboard.writeText(r.value);
        toast("Copied to clipboard");
      } catch {
        toast("Clipboard permission denied");
      }
    },
    "No secrets stored.",
  );
}
function members() {
  heading(
    "Local project directory. Roles are for planning only. Adding a contact does not send an invitation or grant access.",
    "Add contact",
    () => {
      ask(
        "Add contact",
        field("Email", "name", "", "email") +
          choice("Project role", "role", [
            ["Editor", "Editor"],
            ["Viewer", "Viewer"],
          ]),
        "Add contact",
        ({ name, role }) =>
          commit(() => {
            if (
              [account.email, ...active.members.map((m) => m.name)].some(
                (x) => x.toLowerCase() === name.toLowerCase(),
              )
            )
              throw Error("Already listed.");
            active.members.push({ id: uid(), name, role });
          }),
      );
    },
  );
  table(
    ["Email", "Role", "Access", ""],
    [{ id: "owner", name: account.email, role: "Owner" }, ...active.members],
    (r) => [
      esc(r.name),
      esc(r.role),
      r.id === "owner" ? badge("Local owner", true) : badge("Directory only"),
      r.id === "owner"
        ? ""
        : btn("edit", "Change role") + btn("delete", "Remove", true),
    ],
    (op, r) => {
      if (op === "delete") return remove("members", r, "Remove");
      ask(
        "Change role",
        choice(
          "Role",
          "role",
          [
            ["Editor", "Editor"],
            ["Viewer", "Viewer"],
          ],
          r.role,
        ),
        "Save",
        ({ role }) => commit(() => (r.role = role)),
      );
    },
  );
}
async function hash(value) {
  const buf = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(buf), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}
function keys() {
  heading(
    "Read-only keys for the local workspace API in this signed-in tab. These keys cannot access the cloud MCP service.",
    "Create key",
    () => {
      ask(
        "Create local API key",
        field("Key name", "name"),
        "Create key",
        async ({ name }) => {
          const token = "ad_local_" + uid().replaceAll("-", "");
          const digest = await hash(token);
          await commit(() =>
            active.keys.unshift({
              id: uid(),
              name: cleanName(name),
              digest,
              tail: token.slice(-5),
              created: Date.now(),
            }),
          );
          ask(
            "Save your API key",
            '<p>This is the only time the full key is shown.</p><code class="mono">' +
              token +
              '</code><button id="copyKey" class="outline" type="button">Copy key</button>',
          );
          $("copyKey").onclick = async () => {
            try {
              await navigator.clipboard.writeText(token);
              $("copyKey").textContent = "Copied";
            } catch {
              $("copyKey").textContent = "Select the key to copy";
            }
          };
        },
      );
    },
  );
  $("body").innerHTML =
    '<div class="panel"><h2>Browser API</h2><p>Read project totals in this tab from a same-origin integration. The API only returns counts.</p><code>await window.shiply.usage(key)</code></div>';
  table(
    ["Name", "Key", "Created", ""],
    active.keys,
    (r) => [
      esc(r.name),
      "ad_local_•••" + esc(r.tail),
      date(r.created),
      btn("verify", "Test") + btn("delete", "Revoke", true),
    ],
    (op, r) => {
      if (op === "delete") return remove("keys", r, "Revoke");
      ask(
        "Test API key",
        field("Key", "key", "", "password"),
        "Read usage",
        async ({ key }) => {
          if ((await hash(key)) !== r.digest)
            throw Error("Key does not match.");
          const data = await window.shiply.usage(key);
          ask(
            "Usage response",
            '<code class="mono">' +
              esc(JSON.stringify(data, null, 2)) +
              "</code>",
          );
        },
      );
    },
    "No local API keys created.",
  );
}
window.shiply = Object.freeze({
  async usage(key) {
    const digest = await hash(key);
    if (!account || !active?.keys.some((k) => k.digest === digest))
      throw Error("Invalid local key.");
    return {
      launches: active.sandboxes.length,
      open: active.sandboxes.filter((x) => !x.ended).length,
      runs: active.report?.runs.length || 0,
    };
  },
});
// Preserve the existing API for integrations created before the rename.
window.agentDevices = window.shiply;
function hooks() {
  heading(
    "Send a test or a QA summary manually. The receiving HTTPS endpoint must allow browser requests from this origin.",
    "New webhook",
    () => {
      ask(
        "New webhook",
        field("Name", "name") + field("Endpoint", "url", "", "url"),
        "Save endpoint",
        ({ name, url }) =>
          commit(() =>
            active.hooks.push({
              name: cleanName(name),
              url: validURL(url),
              id: uid(),
            }),
          ),
      );
    },
  );
  table(
    ["Name", "Destination", "Last delivery", ""],
    active.hooks,
    (r) => [
      esc(r.name),
      esc(new URL(r.url).host),
      esc(r.last || "Not sent"),
      btn("test", "Test") +
        btn("send", "Send QA") +
        btn("delete", "Delete", true),
    ],
    (op, r) => {
      if (op === "delete") return remove("hooks", r);
      const payload =
        op === "test"
          ? { event: "webhook.test" }
          : {
              event: "qa.summary",
              demo: !active.report || !!active.report.demo,
              run: run.id,
              targets: run.targets.length,
              applications: run.apps.length,
            };
      ask(
        "Send webhook?",
        `<p>${esc(new URL(r.url).origin)}</p><code class="mono">${esc(JSON.stringify(payload, null, 2))}</code>`,
        "Send",
        async () => {
          let status;
          try {
            const res = await fetch(r.url, {
              method: "POST",
              body: JSON.stringify(payload),
              headers: { "Content-Type": "application/json" },
              credentials: "omit",
              redirect: "error",
              referrerPolicy: "no-referrer",
              signal: AbortSignal.timeout(8000),
            });
            status = "HTTP " + res.status;
          } catch {
            status = "Unconfirmed · network or CORS";
          }
          await commit(
            () => (r.last = status + " · " + date(Date.now())),
            status,
          );
        },
      );
    },
    "No webhook endpoints configured.",
  );
}
let huerta;
const views = {
  connections() {
    heading("Accounts you own that your agents can use.");
    stopMonitors = connections($("body"), ask, toast);
  },
  linux() {
    heading("Run your website in six Linux browsers.");
    const body = $("body");
    const stop = linux(body, esc);
    const viewer = document.createElement("div");
    body.append(viewer);
    const stopViewer = watchLinux(viewer, ask, esc, {});
    const stopFeed = huerta?.(viewer);
    const samples = gallery(ask);
    body.append(samples);
    stopMonitors = () => {
      stop();
      stopViewer?.();
      stopFeed?.();
    };
  },
  history() {
    heading("");
    stopMonitors = pastSessions($("body"), { ask, esc, toast });
  },
  live() {
    if (cloud) {
      const selection = viewerSelection();
      section.innerHTML = '<div id="body"></div>';
      const body = $("body");
      if (selection.kind === "run")
        stopMonitors = watchLinux(body, ask, esc, selection);
      else if (selection.kind === "task" && !selection.id)
        body.textContent = "Task unavailable. Open a valid task link.";
      else
        stopMonitors = devices(body, {
          ask,
          esc,
          toast,
          task: selection.id,
          pages: boxPages((page) => (location.hash = page)),
          share: (page) => (devicesPage = page),
        });
      return;
    }
    heading("", "New sandbox", () => launch());
    const stop = showMonitors({
      cloud,
      project: active,
      body: $("body"),
      ask,
      glyph,
      previewFrame,
    });
    stopMonitors = stop;
  },
  templates,
  sandboxes() {
    sandboxes();
    if (!cloud) return;
    // Screens linked from the command line on this computer.
    const linked = document.createElement("details");
    linked.className = "studioLocalFallback";
    linked.innerHTML =
      "<summary>Devices linked from this computer</summary><div></div>";
    section.append(linked);
    let stop;
    linked.ontoggle = () => {
      stop?.();
      stop = undefined;
      const content = linked.lastElementChild;
      content.replaceChildren();
      if (linked.open)
        stop = showMonitors({
          cloud,
          project: active,
          body: content,
          ask,
          glyph,
          previewFrame,
          fallback: true,
        });
    };
    stopMonitors = () => {
      linked.ontoggle = null;
      stop?.();
    };
  },
  keys,
  secrets,
  hooks,
  general,
  usage,
  limits,
  billing,
  members,
};
document.addEventListener("run-selected", (e) => (run = e.detail));
document.addEventListener("qa-import", async (e) => {
  if (!account) return;
  const { report, videos } = e.detail;
  const target = active;
  try {
    if (cloud && account.role === "viewer") throw Error("Read-only access.");
    const clips = cloud ? await upload(videos) : [];
    if (target !== active)
      throw Error("Project changed. Select the files again.");
    await commit(
      () => {
        if (cloud && active.report) {
          account.projects.push({
            ...project("QA · " + report.runs[0].id.slice(0, 80)),
            report,
            clips,
          });
          account.current = account.projects.length - 1;
        } else {
          active.report = report;
          if (cloud) active.clips = clips;
        }
      },
      cloud
        ? "Report saved to your workspace"
        : "Report saved locally. Videos last until you leave this project.",
    );
  } catch (e) {
    loadReport(active.report, active.clips);
    toast(showError(e));
  }
});
window.addEventListener("hashchange", () => {
  sheet.close();
  $("ask").close();
  $("detail").close();
  draw();
  window.scrollTo(0, 0);
});
window.addEventListener("keydown", (e) => {
  if (
    document.body.classList.contains("locked") ||
    document.querySelector("dialog[open]")
  )
    return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    jump();
  }
  if (
    e.key === "/" &&
    !e.target.matches("input,select,textarea") &&
    $("search")
  ) {
    e.preventDefault();
    if ($("sandboxFilters")?.hidden) $("filters").click();
    $("search").focus();
  }
});
async function boot() {
  if (demo) account = demoAccount();
  if (local) {
    try {
      account = await restore();
    } catch {
      signOut();
    }
  }
  if (cloud) {
    try {
      const result = await connect();
      if (!result) {
        const selection = viewerSelection();
        const params = new URLSearchParams();
        if (
          requested() === "live" ||
          location.pathname === "/studio-api/ui/dashboard"
        )
          params.set("view", "live");
        if (selection.id) params.set(selection.kind, selection.id);
        return location.replace(
          "/studio-api/login" + (params.size ? "?" + params : ""),
        );
      }
      if (result.huerta) {
        const { showHuerta } = await import("./huerta.js");
        const style = document.createElement("link");
        style.rel = "stylesheet";
        style.href = "/huerta.css";
        document.head.append(style);
        huerta = (anchor) => {
          const panel = document.createElement("div");
          anchor.before(panel);
          return showHuerta(panel, "/studio-api/huerta", result.binding);
        };
      }
      account = {
        ...(result.state ?? {
          workspace: "Personal workspace",
          current: 0,
          projects: [project("My project")],
        }),
        email: result.email,
        role: result.role,
      };
      const check = async () => {
        if (document.hidden || busy) return;
        try {
          if (
            (await checkSession()) &&
            !busy &&
            !document.querySelector(
              "dialog[open], input:focus, select:focus",
            ) &&
            // A pasted key that is not sent yet must survive the reload.
            !document.querySelector("#connectForm input")?.value
          )
            location.reload();
        } catch {
          location.replace("/");
        }
      };
      setInterval(check, 60000);
      document.addEventListener("visibilitychange", check);
    } catch (e) {
      document.body.className = "locked";
      section.hidden = false;
      section.innerHTML =
        '<div class="stack" id="auth"><h1>Workspace unavailable</h1><p>' +
        esc(e.message) +
        '</p><a href="/dashboard">Retry hosted sign-in</a><a href="/local">Open local profiles</a><a href="/dashboard?demo=1">Continue as demo</a><a href="/qa">Explore the demo report</a></div>';
      return;
    }
  }
  draw();
}
await boot();
setInterval(() => {
  if (
    local &&
    account &&
    JSON.parse(sessionStorage.getItem("studio.ticket") || "null")?.expires <=
      Date.now()
  )
    logout();
}, 30000);
window.addEventListener("pageshow", (e) => {
  if (e.persisted) location.reload();
});
