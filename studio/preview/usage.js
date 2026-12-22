// What was used and what it cost, from data Studio already has.
import { deviceFlow, timeLeft } from "./device-flow.js";
import { costFacts, money } from "./routing-choice.js";
import { beta } from "./sync.js";

const row = (name, value, note = "") =>
  `<li><span>${name}${note ? `<small>${note}</small>` : ""}</span><span>${value}</span></li>`;
const duration = (ms) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? s + " s" : Math.floor(s / 60) + " min " + (s % 60) + " s";
};
const guess = (minutes) => "$" + (minutes * 0.02).toFixed(2);
const runs = (n) => n + (n === 1 ? " run" : " runs");

export function usage(root, { esc, toast }) {
  const now = document.createElement("section"),
    checks = document.createElement("section");
  now.innerHTML =
    '<p class="total"><strong>&nbsp;</strong><span>&nbsp;</span></p>';
  root.append(now, checks);
  let closed = false;
  const flow = deviceFlow({
    toast,
    onChange({ phase, error, devices, frames, clips }) {
      if (phase === "error") {
        now.innerHTML = `<p class="danger" role="alert">${esc(error)}</p>`;
        return;
      }
      const priced = devices.filter((d) => d.decision);
      const sum = (key) => priced.reduce((n, d) => n + d.decision[key], 0);
      const used = new Map();
      for (const d of [...devices, ...frames])
        used.set(d.name, (used.get(d.name) ?? 0) + 1);
      now.innerHTML = `<p class="total"><strong>${devices.length ? (priced.length ? "About " + money(sum("expectedCents")) : "Cost unknown") : "Nothing running"}</strong><span>${devices.length ? `Running now, ${priced.length ? `up to ${money(sum("reservationCents"))} reserved` : "no price recorded"}` : "No cost is adding up."}</span></p>
      ${devices.length ? `<h2>Running</h2><ul class="facts">${devices.map((d) => row(esc(d.name), d.decision ? esc(costFacts(d.decision).expected) : "Unknown", timeLeft(d.until) + " left")).join("")}</ul>` : ""}
      <h2>Devices</h2><ul class="facts">${[...used].map(([name, n]) => row(esc(name), n)).join("") || row("Devices used", 0)}${row("Recordings saved", clips.length)}</ul>
      <p>The final cost of a stopped device is not shown here yet.</p>`;
    },
  });
  beta("runs").then(
    ({ user, team }) => {
      if (closed) return;
      const line = (name, read) =>
        `<tr><th scope="row">${name}</th><td>${read(user)}</td><td>${read(team)}</td></tr>`;
      checks.innerHTML = `<h2>Linux checks, last 30 days</h2><table class="numbers"><thead><tr><td></td><th scope="col">You</th><th scope="col">Team</th></tr></thead><tbody>${line("Billed", () => "$0.00")}${line("Checks", (d) => runs(d.runs))}${line("Time on Linux", (d) => duration(d.linuxMs))}${line("Estimated before, not billed", (d) => guess(d.estimatedMinutes))}${line("Simulated after, not billed", (d) => guess(d.simulatedMinutes))}</tbody></table>`;
    },
    (e) => {
      if (!closed)
        checks.innerHTML = `<h2>Linux checks, last 30 days</h2><p>${esc(e.message)}</p>`;
    },
  );
  return () => {
    closed = true;
    flow.close();
  };
}
