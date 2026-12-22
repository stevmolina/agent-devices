// What was used and what it cost, from data Studio already has.
import { deviceFlow } from "./device-flow.js";
import { costFacts, money } from "./routing-choice.js";
import { beta } from "./sync.js";

export const figure = (value, label) =>
  `<div class="figure"><strong>${value}</strong><p>${label}</p></div>`;
export const spec = (title, figures, note = "") =>
  `<section class="spec"><h2>${title}</h2><div><div class="figures">${figures.join("")}</div>${note ? `<p>${note}</p>` : ""}</div></section>`;

export function deviceUsage(body, { esc, toast }) {
  const devices = document.createElement("div");
  const checks = document.createElement("div");
  devices.setAttribute("aria-live", "polite");
  body.append(devices, checks);
  let closed = false;
  const wait = (title) => spec(title, [], "Loading");
  devices.innerHTML = wait("Devices");
  checks.innerHTML = wait("Linux checks");
  const flow = deviceFlow({
    toast,
    onChange(state) {
      if (state.phase === "error") {
        devices.innerHTML = spec("Devices", [], esc(state.error));
        return;
      }
      const running = state.devices.map((d) => ({
        name: d.name,
        cents: d.decision?.expectedCents,
        cost: d.decision ? costFacts(d.decision) : undefined,
      }));
      const known = running.filter((r) => Number.isFinite(r.cents));
      const cents = known.reduce((sum, r) => sum + r.cents, 0);
      const spending = !running.length
        ? "$0.00"
        : !known.length
          ? "Unknown"
          : cents
            ? money(cents)
            : "Free";
      devices.innerHTML = spec(
        "Devices",
        [
          figure(state.tasks.length, "Tasks so far"),
          figure(running.length, "Running now"),
          figure(spending, "Expected cost of what is running"),
        ],
        running.length
          ? running
              .map(
                (r) =>
                  `${esc(r.name)}${r.cost ? `: ${esc(r.cost.expected.toLowerCase())} expected, ${esc(r.cost.most.toLowerCase())} reserved.` : ": cost unknown."}`,
              )
              .join(" ")
          : "Each device shows its cost before and while it runs. Past device costs are not added up here yet.",
      );
    },
  });
  beta("runs").then(
    ({ user, team }) => {
      if (closed) return;
      checks.innerHTML = spec(
        "Linux checks",
        [
          figure("$0.00", "Billed"),
          figure(user.runs, user.runs === 1 ? "Your run" : "Your runs"),
          figure((user.linuxMs / 1000).toFixed(1) + " s", "Your machine time"),
        ],
        `Last 30 days. Your team: ${team.runs} ${team.runs === 1 ? "run" : "runs"}, ${(team.linuxMs / 1000).toFixed(1)} s.`,
      );
    },
    (e) => {
      if (!closed) checks.innerHTML = spec("Linux checks", [], esc(e.message));
    },
  );
  return () => {
    closed = true;
    flow.close();
  };
}
