// Past work: the last screen of stopped devices, recordings, and tasks.
import { deviceFlow } from "./device-flow.js";

export function playRecording(ask, clip) {
  ask(
    "Recording",
    '<video controls playsinline autoplay style="width:100%;max-height:65vh"></video>',
  );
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
const detailTime = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});
const screenExpired = (frame) =>
  frame.expires != null && frame.expires <= Date.now();

export function savedScreenAction(frame, esc, label) {
  if (screenExpired(frame)) return "";
  return `<button type="button" class="link" data-saved-screen="${esc(frame.id)}">${esc(label)}</button>`;
}

function loadSavedScreen(picture, load, frame) {
  const expired = () => {
    picture.textContent = "This saved screen expired.";
  };
  if (screenExpired(frame)) return expired();
  picture.textContent = "Loading saved screen…";
  load(frame).then(
    (canvas) => {
      if (screenExpired(frame)) return expired();
      canvas.setAttribute("role", "img");
      canvas.setAttribute("aria-label", "Last screen of " + frame.name);
      picture.replaceChildren(canvas);
    },
    () => {
      if (screenExpired(frame)) return expired();
      picture.innerHTML =
        '<p>Saved screen unavailable.</p><button type="button" class="link">Try again</button>';
      const retry = picture.querySelector("button");
      retry.setAttribute(
        "aria-label",
        "Try again to load the last screen of " + frame.name,
      );
      retry.onclick = () => loadSavedScreen(picture, load, frame);
    },
  );
}

export function showSavedScreen(ask, load, frame) {
  ask(
    "Last screen of " + frame.name,
    '<figure class="saved saved-detail"><div></div><figcaption></figcaption></figure>',
  );
  const figure = document.querySelector("#sheet .saved-detail");
  if (frame.expires != null) {
    figure.querySelector("figcaption").textContent =
      "Available until " + detailTime.format(frame.expires);
  }
  loadSavedScreen(figure.querySelector("div"), load, frame);
}

export function taskOutcome(task) {
  if (
    task.state === "cleanup" ||
    task.leases.some((lease) => lease.state === "cleanup")
  ) {
    return "Still stopping";
  }
  if (task.leases.some((lease) => lease.state === "ready")) return "Running";
  if (task.leases.some((lease) => lease.state === "Expired"))
    return "Booking expired";
  if (task.leases.length) return "Device booked";
  if (task.state === "released") return "Device stopped";
  if (task.state === "conflict") return "Booking conflict";
  if (task.state === "unbooked") return "No booking";
  return task.next === "done" ? "Done" : "No device";
}

function taskTimes(task) {
  const dates = [
    ["Started", task.created],
    ["Stopped", task.releasedAt],
  ].filter(([, value]) => value != null);
  return dates
    .map(([label, value]) => {
      const date = new Date(value);
      return `<time datetime="${date.toISOString()}">${label} ${detailTime.format(date)}</time>`;
    })
    .join("");
}
export function history(body, { ask, esc, toast }) {
  const root = document.createElement("div");
  root.className = "history";
  root.textContent = "Loading…";
  body.append(root);
  // Drawn once per saved screen, so a poll never makes them flash.
  const screens = new Map();
  let all = false;
  const recordingRow = (clip, index) =>
    `<li><span>${esc(clip.goal)}</span><time>${when(clip.created)}</time><button type="button" class="link" data-clip="${index}">Play</button></li>`;
  const taskRow = (t) =>
    `<li><a href="/studio-api/ui/dashboard?task=${encodeURIComponent(t.task)}#live">${esc(t.goal)}</a><div class="task-outcome"><span>${taskOutcome(t)}</span>${taskTimes(t)}</div></li>`;
  function draw({ phase, error, clips, frames, tasks }) {
    if (phase === "error") {
      root.innerHTML = `<div class="blank"><p role="alert">${esc(error)}</p><button class="primary">Try again</button></div>`;
      root.querySelector("button").onclick = () => flow.refresh();
      return;
    }
    if (!clips.length && !frames.length && !tasks.length) {
      root.innerHTML =
        '<div class="blank"><p>Nothing yet. Devices you use will show up here.</p><a class="primary" href="#live">Choose a device</a></div>';
      return;
    }
    const shown = all ? tasks : tasks.slice(0, 5);
    root.innerHTML = `<section class="spec"><h2>Last screens</h2><div class="lastScreens"></div></section>
      <section class="spec"><h2>Recordings</h2>${clips.length ? `<ul class="rows">${clips.map(recordingRow).join("")}</ul>` : "<p>No recordings yet. Press Record on a running device.</p>"}</section>
      <section class="spec"><h2>Tasks</h2><div><ul class="rows task-rows">${shown.map(taskRow).join("")}</ul>${shown.length < tasks.length ? `<button type="button" class="link" data-all>Show all ${tasks.length}</button>` : ""}</div></section>`;
    root.onclick = (e) => {
      const i = e.target.closest("[data-clip]")?.dataset.clip;
      if (i !== undefined) playRecording(ask, clips[i]);
      if (e.target.closest("[data-all]")) {
        all = true;
        draw({ phase, error, clips, frames, tasks });
      }
    };
    const visible = new Set(frames.map((frame) => frame.id));
    for (const id of screens.keys()) {
      if (!visible.has(id)) screens.delete(id);
    }
    const grid = root.querySelector(".lastScreens");
    if (!frames.length) grid.textContent = "No saved screens yet.";
    for (const f of frames) {
      if (!screens.has(f.id)) {
        const figure = document.createElement("figure");
        figure.className = "saved";
        const picture = document.createElement("div");
        const caption = document.createElement("figcaption");
        figure.append(picture, caption);
        screens.set(f.id, figure);
        loadSavedScreen(picture, flow.lastScreen, f);
      }
      const caption = screens.get(f.id).querySelector("figcaption");
      caption.innerHTML = `${esc(f.name)}<span>Saved ${esc(detailTime.format(f.created))}</span>${f.expires != null ? `<span>Available until ${esc(detailTime.format(f.expires))}</span>` : ""}`;
      grid.append(screens.get(f.id));
    }
  }
  const flow = deviceFlow({ toast, onChange: draw });
  return () => flow.close();
}
