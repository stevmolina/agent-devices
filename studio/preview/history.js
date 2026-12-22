// Past work: one quiet row of devices. Each shows its last screen, and a
// recording plays inside a device too.
import { deviceFlow } from "./device-flow.js";
import { deviceShape, fit } from "./device-shape.js";

export function playRecording(ask, clip, os = "android") {
  ask("Recording", '<div class="player"></div>');
  const sheet = document.querySelector("#sheet");
  const { element, screen } = deviceShape(os);
  const video = document.createElement("video");
  Object.assign(video, {
    controls: true,
    playsInline: true,
    autoplay: true,
    src: clip.url,
  });
  video.onloadedmetadata = () => {
    fit(video, video.videoWidth, video.videoHeight);
    if (video.videoWidth > video.videoHeight)
      element.className = "device laptop";
  };
  screen.append(video);
  sheet.querySelector(".player").append(element);
  sheet.addEventListener("close", () => video.pause(), { once: true });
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
  // A saved screen never changes, so each one is drawn once.
  const drawn = new Map();

  function message(html, alert = false) {
    const { element, screen } = deviceShape("android");
    screen.innerHTML = `<div class="ask note" ${alert ? 'role="alert"' : ""}>${html}</div>`;
    const row = document.createElement("div");
    row.className = "past";
    row.append(element);
    root.replaceChildren(row);
    return screen;
  }
  function saved({ frame, clip }) {
    const os = frame?.os ?? "android";
    const figure = document.createElement("figure");
    figure.className = "saved";
    const { element, screen } = deviceShape(os);
    const caption = document.createElement("figcaption");
    caption.innerHTML = `<b>${esc(frame?.name ?? "Recording")}</b><time>${when((frame ?? clip).created)}</time>`;
    if (clip) {
      const play = document.createElement("button");
      play.className = "link";
      play.textContent = "Play recording";
      play.onclick = () => playRecording(ask, clip, os);
      caption.append(play);
    }
    figure.append(element, caption);
    if (!frame) return figure;
    if (!drawn.has(frame.id)) drawn.set(frame.id, flow.lastScreen(frame));
    drawn.get(frame.id).then(
      (canvas) => {
        fit(canvas, canvas.width, canvas.height);
        screen.append(canvas);
      },
      () => {
        screen.innerHTML =
          '<div class="ask note"><p>This screen could not be loaded.</p></div>';
      },
    );
    return figure;
  }

  const flow = deviceFlow({
    toast,
    onChange({ phase, error, clips, frames, tasks }) {
      if (phase === "error") {
        message(
          `<h2>History did not load</h2><p>${esc(error)}</p><button type="button" class="plain">Try again</button>`,
          true,
        ).querySelector("button").onclick = () => flow.refresh();
        return;
      }
      if (!clips.length && !frames.length && !tasks.length) {
        message(
          '<h2>Nothing yet</h2><p>Devices you use show up here.</p><a class="plain" href="#live">Start a device</a>',
        );
        return;
      }
      const items = frames.map((frame) => ({
        frame,
        clip: clips.find((c) => c.lease === frame.lease),
      }));
      for (const clip of clips)
        if (!items.some((i) => i.clip === clip)) items.push({ clip });
      items.sort(
        (a, b) => (b.frame ?? b.clip).created - (a.frame ?? a.clip).created,
      );
      const row = document.createElement("div");
      row.className = "past";
      row.tabIndex = 0;
      row.setAttribute("role", "group");
      row.setAttribute("aria-label", "Last screens and recordings");
      row.append(...items.map(saved));
      const list = document.createElement("section");
      list.className = "tasks";
      list.innerHTML = `<h2>Tasks</h2>${tasks.map((t) => `<a href="/studio-api/ui/dashboard?task=${encodeURIComponent(t.task)}#live"><span>${esc(t.goal)}</span><span>${t.leases.length ? "Running" : t.next === "done" ? "Done" : "No device"}</span></a>`).join("")}`;
      root.replaceChildren(
        ...(items.length ? [row] : []),
        ...(tasks.length ? [list] : []),
      );
    },
  });
  return () => flow.close();
}
