// What was used and what it cost, from data Studio already has.
// One sentence answers it. The lines below show what it is made of.
import { deviceFlow, timeLeft } from "./device-flow.js";
import { when } from "./history.js";
import { costFacts, money } from "./routing-choice.js";
import { beta } from "./sync.js";

export const figure = (value, label) =>
  `<div class="figure"><strong>${value}</strong><p>${label}</p></div>`;
export const spec = (title, figures, note = "") =>
  `<section class="spec"><h2>${title}</h2><div><div class="figures">${figures.join("")}</div>${note ? `<p>${note}</p>` : ""}</div></section>`;

const count = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const line = (name, side, amount) =>
  `<li><span>${name}</span><time>${side}</time><b>${amount}</b></li>`;
const list = (title, lines, note = "") =>
  `<section class="spec"><h2>${title}</h2><div><ul class="rows amounts">${lines.join("")}</ul>${note ? `<p>${note}</p>` : ""}</div></section>`;

export function drawUsage(body, { cloud, previews, reports, esc, toast }) {
  body.innerHTML = `<p class="answer" aria-live="polite"></p><div data-devices></div><div data-tests></div>`;
  const [total, devices, tests] = body.children;
  const say = (dark, grey) => {
    const html = `${dark}. <span>${grey}.</span>`;
    if (total.source !== html) total.innerHTML = total.source = html;
  };
  const drawTests = (linux = []) => {
    tests.innerHTML = list("Tests", [
      ...linux,
      line("Browser previews", count(previews, "opened", "opened"), "Free"),
      line(
        "Imported reports",
        count(reports.runs, "run"),
        reports.cost === undefined ? "No cost" : "$" + reports.cost.toFixed(2),
      ),
    ]);
  };
  drawTests();
  if (!cloud) {
    say(count(previews, "preview"), "Previews are free");
    return () => {};
  }
  total.innerHTML = "<span>Loading…</span>";

  let closed = false;
  const linux = (name, { runs, linuxMs }) =>
    line(
      name,
      `${count(runs, "run")}, ${(linuxMs / 1000).toFixed(1)} s`,
      "$0.00",
    );
  beta("runs").then(
    ({ user, team }) => {
      if (!closed)
        drawTests([
          linux("Linux checks, last 30 days", user),
          linux("Linux checks, your team", team),
        ]);
    },
    (e) => {
      if (!closed) drawTests([line("Linux checks", esc(e.message), "Unknown")]);
    },
  );
  const flow = deviceFlow({
    toast,
    onChange(state) {
      if (state.phase === "error") {
        total.source = "";
        total.innerHTML = "Not connected.";
        devices.innerHTML = `<section class="spec"><h2>Devices</h2><p role="alert">${esc(state.error)}</p></section>`;
        return;
      }
      const running = state.devices;
      const known = running.filter((d) =>
        Number.isFinite(d.decision?.expectedCents),
      );
      const cents = known.reduce((n, d) => n + d.decision.expectedCents, 0);
      say(
        count(state.tasks.length, "device") + " started",
        !running.length
          ? "Nothing running now"
          : known.length
            ? `About ${money(cents)} running now`
            : running.every((d) => d.own)
              ? `${running.length} running now, free`
              : `${running.length} running now, cost unknown`,
      );
      devices.innerHTML = list(
        "Devices",
        [
          ...running.map((d) => {
            const f = d.decision && costFacts(d.decision);
            return line(
              esc(d.name),
              `<span data-until="${Number(d.until)}">${timeLeft(d.until)}</span> left`,
              f
                ? `${esc(f.expected)}<small>${esc(f.most)}</small>`
                : d.own
                  ? "Free"
                  : "Unknown",
            );
          }),
          ...state.frames.map((f) =>
            line(esc(f.name), esc(when(f.created)), "Stopped"),
          ),
        ],
        state.frames.length || running.length
          ? "The last device of each kind. A cost shows while a device runs. Past costs are not added up yet."
          : "Devices you use will show up here, with their cost while they run.",
      );
    },
  });
  const clock = setInterval(() => {
    for (const node of body.querySelectorAll("[data-until]"))
      node.textContent = timeLeft(Number(node.dataset.until));
  }, 1000);
  return () => {
    closed = true;
    clearInterval(clock);
    flow.close();
  };
}
