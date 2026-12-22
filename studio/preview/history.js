// Past work as a ledger: one row per device used, then the tasks behind them.
import { deviceFlow } from "./device-flow.js";

export function playRecording(ask, clip) {
  ask("Recording", "<video controls playsinline autoplay></video>");
  const video = document.querySelector("#sheet video");
  video.src = clip.url;
  document
    .querySelector("#sheet")
    .addEventListener("close", () => video.pause(), { once: true });
}
export const when = (t) =>
  new Date(t).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
const taskState = (t) =>
  t.leases.length ? "Running" : t.next === "done" ? "Done" : "Not running";
const shortList = 8;

export function history(body, { ask, esc, toast }) {
  const root = document.createElement("div");
  root.className = "history";
  body.append(root);
  let all = false;
  const screens = new Map();
  // A recording and a last screen of the same device share one row.
  function entries({ clips, frames }) {
    const byLease = new Map();
    const row = (x) => {
      if (!byLease.has(x.lease))
        byLease.set(x.lease, { created: 0, clips: [] });
      const entry = byLease.get(x.lease);
      entry.created = Math.max(entry.created, x.created);
      return entry;
    };
    for (const c of clips) {
      const entry = row(c);
      entry.clips.push(c);
      entry.name ??= c.goal;
    }
    for (const f of frames) Object.assign(row(f), { frame: f, name: f.name });
    return [...byLease.values()].sort((a, b) => b.created - a.created);
  }
  function deviceRow({ created, name, clips, frame }) {
    const li = document.createElement("li");
    li.innerHTML = `<time>${when(created)}</time><b>${esc(name)}</b><div class="end"></div>`;
    const end = li.lastChild;
    clips.forEach((clip, i) => {
      const play = document.createElement("button");
      play.className = "text";
      play.textContent =
        clips.length > 1 ? "Play recording " + (i + 1) : "Play recording";
      play.onclick = () => playRecording(ask, clip);
      end.append(play);
    });
    if (!frame) return li;
    const saved = document.createElement("button");
    saved.className = "saved";
    saved.setAttribute("aria-label", "Enlarge the last screen of " + name);
    end.append(saved);
    if (!screens.has(frame.id)) screens.set(frame.id, flow.lastScreen(frame));
    screens.get(frame.id).then(
      (canvas) => {
        saved.replaceChildren(canvas);
        saved.onclick = () => {
          ask(name, '<div class="zoom"></div>');
          const large = canvas.cloneNode();
          large.getContext("2d").drawImage(canvas, 0, 0);
          document.querySelector("#sheet .zoom").append(large);
        };
      },
      () => saved.replaceWith("Screen unavailable"),
    );
    return li;
  }
  function draw(state) {
    const { phase, error, tasks } = state;
    if (phase === "error") {
      root.innerHTML = `<div class="statement" role="alert"><h2>Could not load your history.</h2><p>${esc(error)}</p><button class="primary">Try again</button></div>`;
      root.querySelector("button").onclick = () => flow.refresh();
      return;
    }
    const used = entries(state);
    if (!used.length && !tasks.length) {
      root.innerHTML =
        '<div class="statement"><h2>Nothing yet.</h2><p>Devices you use show up here.</p><a class="primary" href="#live">Start a device</a></div>';
      return;
    }
    const shown = all ? tasks : tasks.slice(0, shortList);
    root.innerHTML = `<ul class="ledger devicesUsed"></ul>
    <h2>Tasks</h2><ul class="ledger small">${shown
      .map(
        (t) =>
          `<li><span>${taskState(t)}</span><a href="/studio-api/ui/dashboard?task=${encodeURIComponent(t.task)}#live">${esc(t.goal)}</a></li>`,
      )
      .join(
        "",
      )}</ul>${shown.length < tasks.length ? `<button class="text more">Show all ${tasks.length}</button>` : ""}`;
    const list = root.querySelector(".devicesUsed");
    if (used.length) list.append(...used.map(deviceRow));
    else
      list.innerHTML =
        "<li><span></span><span>No recordings or screens yet.</span></li>";
    const more = root.querySelector(".more");
    if (more)
      more.onclick = () => {
        all = true;
        draw(state);
      };
  }
  const flow = deviceFlow({ toast, onChange: draw });
  return () => flow.close();
}
