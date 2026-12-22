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
export function history(body, { ask, esc, toast }) {
  const root = document.createElement("div");
  root.className = "history";
  root.textContent = "Loading…";
  body.append(root);
  // Drawn once per saved screen, so a poll never makes them flash.
  const screens = new Map();
  let all = false;
  const row = (name, side, end) =>
    `<li><span>${name}</span><time>${side}</time>${end}</li>`;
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
      <section class="spec"><h2>Recordings</h2>${clips.length ? `<ul class="rows">${clips.map((c, i) => row(esc(c.goal), when(c.created), `<button type="button" class="link" data-clip="${i}">Play</button>`)).join("")}</ul>` : "<p>No recordings yet. Press Record on a running device.</p>"}</section>
      <section class="spec"><h2>Tasks</h2><div><ul class="rows">${shown.map((t) => row(`<a href="/studio-api/ui/dashboard?task=${encodeURIComponent(t.task)}#live">${esc(t.goal)}</a>`, t.leases.length ? "Running" : t.next === "done" ? "Done" : "No device", "")).join("")}</ul>${shown.length < tasks.length ? `<button type="button" class="link" data-all>Show all ${tasks.length}</button>` : ""}</div></section>`;
    root.onclick = (e) => {
      const i = e.target.closest("[data-clip]")?.dataset.clip;
      if (i !== undefined) playRecording(ask, clips[i]);
      if (e.target.closest("[data-all]")) {
        all = true;
        draw({ phase, error, clips, frames, tasks });
      }
    };
    const grid = root.querySelector(".lastScreens");
    if (!frames.length) grid.textContent = "No saved screens yet.";
    for (const f of frames) {
      if (!screens.has(f.id)) {
        const figure = document.createElement("figure");
        figure.className = "saved";
        const picture = document.createElement("div");
        const caption = document.createElement("figcaption");
        caption.innerHTML = `${esc(f.name)}<span>${esc(when(f.created))}</span>`;
        figure.append(picture, caption);
        screens.set(f.id, figure);
        const load = () =>
          flow.lastScreen(f).then(
            (canvas) => {
              canvas.setAttribute("role", "img");
              canvas.setAttribute("aria-label", "Last screen of " + f.name);
              picture.replaceChildren(canvas);
            },
            () => {
              picture.innerHTML =
                '<p>Saved screen unavailable.</p><button type="button" class="link">Try again</button>';
              const retry = picture.querySelector("button");
              retry.setAttribute(
                "aria-label",
                "Try again to load the last screen of " + f.name,
              );
              retry.onclick = () => {
                retry.disabled = true;
                load();
              };
            },
          );
        load();
      }
      grid.append(screens.get(f.id));
    }
  }
  const flow = deviceFlow({ toast, onChange: draw });
  return () => flow.close();
}
