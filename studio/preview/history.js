// Past work: the last screen of stopped devices, recordings and tasks.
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
export function history(body, { ask, esc, toast }) {
  const root = document.createElement("div");
  root.className = "history";
  body.append(root);
  let drawn;
  const flow = deviceFlow({
    toast,
    onChange({ phase, error, clips, frames, tasks }) {
      if (phase === "error") {
        drawn = undefined;
        root.innerHTML = `<div class="trouble" role="alert"><h2>Your history did not load</h2><p>${esc(error)}</p></div><button type="button" class="primary">Try again</button>`;
        root.querySelector("button").onclick = () => flow.refresh();
        return;
      }
      const done = tasks.map((t) => [
        t.task,
        t.goal,
        t.leases.length
          ? "Running"
          : t.next === "done"
            ? "Done"
            : "Not running",
      ]);
      // Redraw only for something new, so focus and images stay in place.
      const key = JSON.stringify([clips, frames, done]);
      if (key === drawn) return;
      drawn = key;
      if (!clips.length && !frames.length && !tasks.length) {
        root.innerHTML =
          '<p>Nothing yet. Devices you use show up here.</p><a class="primary" href="#live">Start a device</a>';
        return;
      }
      root.innerHTML = `${frames.length ? '<h2>Last screens</h2><div class="lastScreens"></div>' : ""}
      ${clips.length ? `<h2>Recordings</h2><div class="list">${clips.map((c, i) => `<button type="button" class="row" data-clip="${i}" aria-label="Play ${esc(c.goal)}, ${when(c.created)}"><span>${esc(c.goal)}</span><span class="side">${when(c.created)}</span></button>`).join("")}</div>` : ""}
      ${done.length ? `<h2>Tasks</h2><div class="list">${done.map(([id, goal, status]) => `<a class="row" href="/studio-api/ui/dashboard?task=${encodeURIComponent(id)}#live"><span>${esc(goal)}</span><span class="side">${status}</span></a>`).join("")}</div>` : ""}`;
      root.onclick = (e) => {
        const i = e.target.closest("[data-clip]")?.dataset.clip;
        if (i !== undefined) playRecording(ask, clips[i]);
      };
      const grid = root.querySelector(".lastScreens");
      for (const f of frames) {
        const figure = document.createElement("figure");
        figure.className = "saved";
        const caption = document.createElement("figcaption");
        caption.innerHTML = `${esc(f.name)}<small>${when(f.created)}</small>`;
        const place = document.createElement("div");
        figure.append(place, caption);
        grid.append(figure);
        flow.lastScreen(f).then(
          (canvas) => place.append(canvas),
          () => (place.textContent = "Not available"),
        );
      }
    },
  });
  return () => flow.close();
}
