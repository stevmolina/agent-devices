// What did I use, and what did it cost. Only numbers that exist: device tasks,
// the price of what runs now, Linux check time, previews and imported costs.
import { deviceFlow, timeLeft } from "./device-flow.js";
import { costFacts, money } from "./routing-choice.js";
import { when } from "./history.js";
import { beta } from "./sync.js";

const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const seconds = (ms) => (ms / 1000).toFixed(1) + " s";
const row = (time, what, amount, note = "") =>
  `<li><span>${time}</span><b>${what}</b><div class="end"><span>${note}</span><strong>${amount}</strong></div></li>`;

// The same for a synced workspace and a local one, which has no devices.
export function usage(body, { cloud, active, esc, toast, onExport }) {
  const root = document.createElement("div");
  root.className = "usage";
  root.innerHTML = `<div data-devices aria-live="polite"></div>
  <h2>Tests</h2><ul class="ledger" data-tests></ul>
  <button class="text" id="usageExport">Export preview activity</button>`;
  body.append(root);
  root.querySelector("#usageExport").onclick = onExport;
  const devices = root.querySelector("[data-devices]"),
    tests = root.querySelector("[data-tests]");

  const previews = active.sandboxes;
  const costs = (active.report?.runs ?? [])
    .flatMap((r) => r.targets.map((t) => t.costUSD))
    .filter((x) => Number.isFinite(x) && x >= 0);
  const runs = active.report?.runs.length ?? 0;
  const drawTests = (linux = "") =>
    (tests.innerHTML =
      linux +
      row(
        previews.length ? when(previews[0].started) : "",
        "Browser previews",
        "Free",
        plural(previews.length, "launch", "launches"),
      ) +
      row(
        "",
        "Test reports",
        costs.length
          ? "$" + costs.reduce((a, b) => a + b, 0).toFixed(2)
          : "No cost given",
        plural(runs, "run"),
      ));
  drawTests();
  const big = (number, text, now = "") =>
    (devices.innerHTML = `<p class="huge"><strong>${number}</strong><span>${text}</span><span class="now">${now}</span></p>`);
  if (!cloud) {
    big(previews.length, previews.length === 1 ? "preview" : "previews");
    return () => {};
  }

  const waiting = new AbortController();
  beta("runs", undefined, waiting.signal).then(
    ({ user, team }) =>
      drawTests(
        row(
          "Last 30 days",
          "Linux checks",
          "$0.00",
          `${plural(user.runs, "run")}, ${seconds(user.linuxMs)}`,
        ) +
          row(
            "Last 30 days",
            "Linux checks, whole team",
            "$0.00",
            `${plural(team.runs, "run")}, ${seconds(team.linuxMs)}`,
          ),
      ),
    () => {},
  );
  const flow = deviceFlow({
    toast,
    onChange(state) {
      if (state.phase === "error") {
        devices.innerHTML = `<div class="statement" role="alert"><h2>Could not load your devices.</h2><p>${esc(state.error)}</p><button class="primary">Try again</button></div>`;
        devices.querySelector("button").onclick = () => flow.refresh();
        return;
      }
      const { devices: running, frames, tasks } = state;
      const cents = running.reduce(
        (sum, d) => sum + (d.decision?.expectedCents ?? 0),
        0,
      );
      big(
        tasks.length,
        tasks.length === 1 ? "device started" : "devices started",
        running.length
          ? `${cents ? "About " + money(cents) + " running" : "Running"} now`
          : "Nothing running now",
      );
      const now = running.map((d) => {
        const f = d.decision ? costFacts(d.decision) : undefined;
        return row(
          "Now",
          esc(d.name),
          esc(f?.expected ?? "Unknown"),
          `<span data-until="${d.until}">${timeLeft(d.until)}</span> left`,
        );
      });
      const past = frames.map((f) =>
        row(when(f.created), esc(f.name), "Stopped"),
      );
      devices.insertAdjacentHTML(
        "beforeend",
        `<ul class="ledger">${now.join("") + past.join("") || row("Now", "Nothing running", "$0.00")}</ul>
        <p class="note">The last device of each kind. A cost shows while a device runs. Shiply does not keep a total yet.</p>`,
      );
    },
  });
  const clock = setInterval(() => {
    for (const node of root.querySelectorAll("[data-until]"))
      node.textContent = timeLeft(Number(node.dataset.until));
  }, 1000);
  return () => {
    clearInterval(clock);
    waiting.abort();
    flow.close();
  };
}
