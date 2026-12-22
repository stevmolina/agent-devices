// "What did I use, and what did it cost?" in a few large figures. Only facts
// Studio already has: running devices, Linux checks and this project's previews.
import { deviceFlow } from "./device-flow.js";
import { money } from "./routing-choice.js";
import { beta } from "./sync.js";

const time = (ms) =>
  ms < 60000
    ? Math.round(ms / 1000) + " s"
    : Math.round(ms / 60000).toLocaleString("en-US") + " min";
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

export function usage(root, { esc, toast, cloud, project, profiles, report }) {
  root.className = "usage";
  root.innerHTML = `<dl class="figures">
    ${cloud ? "<div data-devices><dt>&nbsp;</dt><dd>Devices</dd></div><div data-checks><dt>&nbsp;</dt><dd>Linux checks</dd></div>" : ""}
    <div data-previews></div></dl>
    ${cloud ? '<p class="fine">Studio does not keep the cost of a device after it stops.</p>' : ""}
    <details><summary>More detail</summary><div data-team></div><div data-platforms></div><button class="outline" id="usageExport">Export activity</button></details>`;
  const figure = (name, value, text, cost) => {
    root.querySelector(`[data-${name}]`).innerHTML =
      `<dt>${esc(value)}</dt><dd><b>${esc(text)}</b><span>${esc(cost)}</span></dd>`;
  };
  const rows = (list) =>
    `<ul class="lines">${list.map(([a, b]) => `<li><span>${esc(a)}</span><b>${esc(b)}</b></li>`).join("")}</ul>`;

  const previews = project.sandboxes;
  const open = previews.filter((s) => !s.ended).length;
  figure(
    "previews",
    previews.length,
    (previews.length === 1 ? "browser preview" : "browser previews") +
      " in " +
      project.name,
    open ? `Free. ${open} still open.` : "Free",
  );
  const runs = report?.runs ?? [];
  const costs = runs.flatMap((r) => r.targets.map((t) => t.costUSD));
  const known = costs.filter((c) => Number.isFinite(c) && c >= 0);
  root.querySelector("[data-platforms]").innerHTML =
    `<h2>${esc(project.name)}</h2>` +
    rows([
      ...profiles
        .map((p) => [p, previews.filter((s) => s.model === p.model).length])
        .filter(([, n]) => n)
        .map(([p, n]) => [p.name + " previews", String(n)]),
      ["Open previews allowed", `${open} of ${project.max}`],
      ["Imported test reports", String(runs.length)],
      [
        "Cost in imported reports",
        known.length
          ? "$" + known.reduce((a, b) => a + b, 0).toFixed(2)
          : "Not included",
      ],
    ]);
  if (!cloud) return () => {};

  let closed = false;
  const flow = deviceFlow({
    toast,
    onChange({ phase, devices }) {
      if (phase === "error")
        return figure("devices", "–", "devices", "Could not be loaded");
      const costs = devices.map((d) => d.decision?.expectedCents);
      const total = costs.every((c) => Number.isFinite(c))
        ? costs.reduce((a, b) => a + b, 0)
        : null;
      figure(
        "devices",
        devices.length ? money(total) : "$0",
        devices.length
          ? "expected for " + plural(devices.length, "running device")
          : "on devices right now",
        devices.length ? "" : "No device is running",
      );
    },
  });
  beta("runs").then(
    ({ user, team }) => {
      if (closed) return;
      figure(
        "checks",
        time(user.linuxMs),
        `of Linux checks in ${plural(user.runs, "run")}`,
        "Last 30 days. $0.00 spent on outside devices.",
      );
      const lines = (d) => [
        ["Runs", String(d.runs)],
        ["Linux time", time(d.linuxMs)],
        ["Estimated before runs, not billed", d.estimatedMinutes + " min"],
        ["Simulated phones, not billed", d.simulatedMinutes + " min"],
      ];
      root.querySelector("[data-team]").innerHTML =
        `<h2>Linux checks, you</h2>${rows(lines(user))}<h2>Linux checks, team</h2>${rows(lines(team))}<p>Last 30 days. Interrupted runs may lack timing.</p>`;
    },
    () => {
      if (!closed) figure("checks", "–", "Linux checks", "Could not be loaded");
    },
  );
  return () => {
    closed = true;
    flow.close();
  };
}
