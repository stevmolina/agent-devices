// Past work: recordings, the last screen of stopped devices, and tasks.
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
const when = (t) =>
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
  const flow = deviceFlow({
    toast,
    onChange({ phase, error, clips, frames, tasks }) {
      if (phase === "error") {
        root.innerHTML = `<p role="alert">${esc(error)}</p><button class="outline">Try again</button>`;
        root.querySelector("button").onclick = () => flow.refresh();
        return;
      }
      if (!clips.length && !frames.length && !tasks.length) {
        root.innerHTML =
          '<p>Nothing yet. Devices you use will show up here.</p><a href="#live">Start a device</a>';
        return;
      }
      root.innerHTML = `<h2>Recordings</h2>${clips.map((c, i) => `<div class="row"><span>${esc(c.goal)}</span><span>${when(c.created)}</span><button class="outline" data-clip="${i}">Play</button></div>`).join("") || "<p>No recordings yet.</p>"}
      <h2>Last screens</h2><div class="lastScreens"></div>
      <h2>Tasks</h2>${tasks.map((t) => `<div class="row"><a href="/studio-api/ui/dashboard?task=${encodeURIComponent(t.task)}#live">${esc(t.goal)}</a><span>${t.leases.length ? "Running" : t.next === "done" ? "Done" : "No device"}</span></div>`).join("")}`;
      root.onclick = (e) => {
        const i = e.target.closest("[data-clip]")?.dataset.clip;
        if (i !== undefined) playRecording(ask, clips[i]);
      };
      const grid = root.querySelector(".lastScreens");
      if (!frames.length) grid.textContent = "No saved screens yet.";
      for (const f of frames) {
        const figure = document.createElement("figure");
        figure.className = "saved";
        const caption = document.createElement("figcaption");
        caption.textContent = f.name + " · " + when(f.created);
        figure.append(caption);
        grid.append(figure);
        flow.lastScreen(f).then(
          (canvas) => figure.prepend(canvas),
          () => (caption.textContent = "Saved screen unavailable."),
        );
      }
    },
  });
  return () => flow.close();
}
