import { beta, betaViewer } from "./sync.js";

const dashboard = "/studio-api/ui/dashboard";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const profiles = {
  "web-chromium": ["Chromium", "Desktop", "desktop"],
  "web-pixel": ["Pixel profile", "Chromium", "mobile"],
  "web-iphone": ["iPhone profile", "WebKit", "mobile"],
  "web-firefox": ["Firefox", "Desktop", "desktop"],
  "web-webkit": ["WebKit", "Desktop", "desktop"],
  "web-compact": ["Compact profile", "Chromium", "mobile"],
};
const labels = {
  simulated: "Linux passed · Native simulated",
  "linux-only": "Linux passed",
  stopped: "Stopped on Linux",
  running: "Running",
  error: "Worker failed",
  interrupted: "Interrupted",
};
const status = (value) => labels[value] ?? "Unavailable";
const time = (value) =>
  new Date(value).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
const unavailable =
  "This run is unavailable, expired, or its access was removed.";

export function viewerSelection() {
  const search = new URLSearchParams(location.search);
  for (const kind of ["run", "task"]) {
    if (search.has(kind)) {
      const id = search.get(kind);
      return { kind, id: uuid.test(id) ? id : null };
    }
  }
  return {};
}

export function safeViewerUrl(value, id) {
  if (!value || !uuid.test(id)) return null;
  const expected = dashboard + "?run=" + id + "#live";
  return value === expected || value === location.origin + expected
    ? expected
    : null;
}

export function watchLinux(body, ask, esc, { kind, id } = {}) {
  const root = document.createElement("section");
  root.className = "linuxViewer";
  root.setAttribute("aria-label", "Private Linux viewer");
  body.prepend(root);
  if (kind === "run" && !id) {
    root.innerHTML =
      '<div class="panel"><h2>Run unavailable</h2><p>Open a run from Linux checks.</p><a href="#linux">Linux checks</a></div>';
    return () => root.remove();
  }
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const tab = crypto.randomUUID();
  const cards = new Map();
  const held = new Set();
  let request, pollTimer, expiryTimer;
  let busy = false,
    focus,
    activeId,
    expiry = 0,
    canControl = false;
  let settled = false;
  root.innerHTML = `
    <header class="viewer-head">
      <div><h2>Linux browser profiles</h2><p class="viewer-description">Watch the Huerta Humboldt QA run as its browser snapshots arrive.</p></div>
      <a class="outline action" href="#linux">Linux checks</a>
    </header>
    <p class="viewer-status" role="status">Looking for runs…</p>
    <div class="viewer-history"></div>
    <div class="viewer-workspace" hidden>
      <div class="viewer-bar"><button type="button" class="outline viewer-back" hidden>← All profiles</button><span class="viewer-mode"></span><button type="button" class="outline viewer-revoke" hidden>Revoke access</button></div>
      <div class="viewer-playback" hidden>
        <button type="button" class="primary">Play all</button>
        <input type="range" min="0" max="0" step="0.05" value="0" aria-label="Seek all recordings by elapsed time" disabled>
        <output>0:00</output>
      </div>
      <div class="viewer-grid"></div>
      <p class="viewer-note">iOS, Android and macOS results in Linux checks are simulations when included in the plan. Native devices are listed separately.</p>
      <p class="viewer-feedback" role="status"></p>
    </div>`;
  const message = root.querySelector(".viewer-status");
  const listing = root.querySelector(".viewer-history");
  const workspace = root.querySelector(".viewer-workspace");
  const grid = root.querySelector(".viewer-grid");
  const mode = root.querySelector(".viewer-mode");
  const back = root.querySelector(".viewer-back");
  const revoke = root.querySelector(".viewer-revoke");
  const feedback = root.querySelector(".viewer-feedback");

  const playback = root.querySelector(".viewer-playback");
  const play = playback.querySelector("button");
  const seek = playback.querySelector("input");
  const elapsed = playback.querySelector("output");
  const recordings = () => [...grid.querySelectorAll("video")];
  const clock = (s) =>
    Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");

  function updatePlayback() {
    const clips = recordings();
    playback.hidden = !!focus || clips.length < 2;
    for (const clip of clips) {
      if (clip.controls !== playback.hidden) clip.controls = playback.hidden;
    }
    play.textContent = clips.some((v) => !v.paused) ? "Pause all" : "Play all";
    const duration = Math.max(
      0,
      ...clips.map((v) => (Number.isFinite(v.duration) ? v.duration : 0)),
    );
    const current = Math.max(0, ...clips.map((v) => v.currentTime));
    seek.disabled =
      !duration || clips.some((v) => !Number.isFinite(v.duration));
    seek.max = duration;
    seek.value = current;
    elapsed.textContent =
      clock(current) + (seek.disabled ? "" : " / " + clock(duration));
  }
  play.onclick = () => {
    const clips = recordings();
    if (clips.some((v) => !v.paused)) {
      clips.forEach((v) => v.pause());
      return;
    }
    feedback.textContent = "";
    const start =
      seek.valueAsNumber >= Number(seek.max) ? 0 : seek.valueAsNumber;
    for (const clip of clips) {
      if (start >= clip.duration) continue;
      clip.currentTime = start;
      clip.play().catch((error) => {
        if (clip.isConnected && error.name !== "AbortError")
          feedback.textContent =
            "Some recordings could not play. Focus a profile to retry.";
      });
    }
  };
  seek.oninput = () => {
    const clips = recordings();
    const playing = clips.some((clip) => !clip.paused);
    const time = seek.valueAsNumber;
    for (const clip of clips) {
      clip.currentTime = Math.min(clip.duration, time);
      if (playing && clip.paused && time < clip.duration)
        clip.play().catch(() => {
          feedback.textContent = "Focus a profile to retry playback.";
        });
    }
  };

  function displayControl(card) {
    const mine = held.has(card.target);
    card.toggle.hidden =
      !canControl || focus !== card.target || card.state !== "active";
    card.toggle.disabled =
      busy || card.control === "other" || !(mine || card.stamp);
    card.toggle.textContent = mine
      ? "Resume agent"
      : card.control === "other"
        ? "Another viewer has control"
        : "Take control";
    card.help.hidden = !mine || card.toggle.hidden;
    card.pane.classList.toggle("can-tap", mine && !card.toggle.hidden);
  }
  function clearFrame(card) {
    if (card.url) URL.revokeObjectURL(card.url);
    card.url = null;
    card.stamp = 0;
    card.image?.remove();
    card.image = null;
  }
  function clearCards() {
    for (const card of cards.values()) {
      clearFrame(card);
      const video = card.pane.querySelector("video");
      if (video) {
        video.pause();
        video.removeAttribute("src");
        video.load();
      }
    }
    cards.clear();
    grid.replaceChildren();
    updatePlayback();
  }
  function control(target, op, extra, signal, keepalive) {
    return betaViewer(activeId + "/control", {
      tab,
      signal,
      keepalive,
      input: { target, op, tab, ...extra },
    });
  }
  function release() {
    for (const target of held)
      void control(target, "resume", {}, undefined, true).catch(() => {});
    held.clear();
  }
  function cancelRequest() {
    request?.abort();
    clearTimeout(pollTimer);
  }
  function close(text) {
    cancelRequest();
    clearTimeout(expiryTimer);
    release();
    clearCards();
    workspace.hidden = true;
    if (text) message.textContent = text;
  }
  function stop(text) {
    settled = true;
    close(text);
  }
  function focusOn(target) {
    if (focus === target) return;
    release();
    focus = target;
    for (const card of cards.values()) {
      card.element.hidden = !!focus && focus !== card.target;
      if (card.element.hidden && !card.pane.querySelector("video"))
        clearFrame(card);
      if (card.element.hidden) card.pane.querySelector("video")?.pause();
      displayControl(card);
    }
    grid.classList.toggle("viewer-focused", !!focus);
    updatePlayback();
    back.hidden = !focus;
    if (focus) back.focus({ preventScroll: true });
    else cards.values().next().value?.expand.focus({ preventScroll: true });
    refresh();
  }
  back.onclick = () => focusOn(null);
  root.addEventListener("keydown", (event) => {
    if (
      event.key === "Escape" &&
      focus &&
      !document.querySelector("dialog[open]")
    )
      focusOn(null);
  });
  revoke.onclick = () => {
    ask(
      "Revoke access to this run?",
      "<p>This removes access to the viewer and private replay. A running QA check will continue.</p>",
      "Revoke access",
      async () => {
        await betaViewer(activeId + "/revoke", { tab, input: {} });
        stop("Viewer and replay access revoked.");
      },
    );
  };
  async function act(card, op, extra) {
    if (!canControl || busy || document.hidden || Date.now() >= expiry) return;
    busy = true;
    cancelRequest();
    displayControl(card);
    feedback.textContent = "";
    try {
      await control(card.target, op, extra, AbortSignal.timeout(6000));
      if (op === "pause") {
        held.add(card.target);
        if (
          signal.aborted ||
          settled ||
          document.hidden ||
          focus !== card.target
        )
          release();
      } else if (op === "resume") held.delete(card.target);
    } catch (error) {
      release();
      if ([401, 403, 404, 410].includes(error.status)) stop(error.message);
      else feedback.textContent = error.message;
    } finally {
      busy = false;
      refresh();
    }
  }
  function profileCard(target) {
    const [name, engine, shape] = profiles[target];
    const element = document.createElement("article");
    element.className = "viewer-card";
    element.dataset.profile = target;
    element.innerHTML = `
      <div class="viewer-card-head"><div><h3>${name}</h3><p>${engine} · Linux web</p></div>
      <button type="button" class="outline viewer-expand" aria-label="Focus ${name}">Focus</button></div>
      <div class="viewer-stage ${shape}"><div class="viewer-screen"><span>Waiting for browser</span></div></div>
      <div class="viewer-card-foot"><span class="viewer-card-state">Waiting</span><button type="button" class="outline viewer-take" hidden>Take control</button></div>
      <p class="viewer-control-note" hidden>Tap a snapshot to interact. The agent resumes after 30 seconds if this tab stops renewing control.</p>`;
    const card = {
      target,
      element,
      name,
      pane: element.querySelector(".viewer-screen"),
      placeholder: element.querySelector(".viewer-screen span"),
      label: element.querySelector(".viewer-card-state"),
      expand: element.querySelector(".viewer-expand"),
      toggle: element.querySelector(".viewer-take"),
      help: element.querySelector(".viewer-control-note"),
    };
    card.expand.onclick = () => focusOn(focus === target ? null : target);
    card.toggle.onclick = () =>
      act(card, held.has(target) ? "resume" : "pause");
    card.pane.onclick = (event) => {
      if (
        !held.has(target) ||
        focus !== target ||
        !card.image ||
        event.target !== card.image
      )
        return;
      const rect = card.image.getBoundingClientRect();
      const scale = Math.min(
        rect.width / card.image.naturalWidth,
        rect.height / card.image.naturalHeight,
      );
      const x =
        0.5 +
        (event.clientX - rect.left - rect.width / 2) /
          (card.image.naturalWidth * scale);
      const y =
        0.5 +
        (event.clientY - rect.top - rect.height / 2) /
          (card.image.naturalHeight * scale);
      if (x >= 0 && x < 1 && y >= 0 && y < 1) void act(card, "tap", { x, y });
    };
    element.hidden = !!focus && focus !== target;
    cards.set(target, card);
    grid.append(element);
    return card;
  }
  async function showFrame(card, stamp, signal) {
    const blob = await betaViewer(
      activeId + "/frame/" + encodeURIComponent(card.target),
      { tab, frame: true, signal },
    ).catch((error) => {
      if (error.status !== 410) throw error;
      if (!signal.aborted) {
        clearFrame(card);
        card.placeholder.hidden = false;
        card.label.textContent = card.placeholder.textContent =
          "Waiting for snapshot";
        displayControl(card);
      }
      return null;
    });
    if (!blob) return;
    const image = new Image();
    image.alt = card.name + " browser snapshot";
    const url = URL.createObjectURL(blob);
    try {
      image.src = url;
      await image.decode();
      if (signal.aborted || Date.now() >= expiry) return;
      clearFrame(card);
      card.url = url;
      card.image = image;
      card.stamp = stamp;
      card.placeholder.hidden = true;
      card.pane.append(image);
      card.label.textContent = "Snapshot · " + time(stamp);
      displayControl(card);
    } finally {
      if (card.url !== url) URL.revokeObjectURL(url);
    }
  }
  function showReplay(card, profile) {
    card.label.textContent = profile
      ? profile.checks +
        "/11 checks · " +
        (profile.passed ? "Passed" : "Incomplete or failed")
      : "Ended";
    card.placeholder.hidden = false;
    card.placeholder.textContent = "Replay unavailable";
    const base = "/studio-api/beta/runs/" + activeId + "/";
    if (profile?.shots?.length && !card.element.querySelector("details")) {
      const shots = document.createElement("details");
      shots.className = "viewer-shots";
      shots.innerHTML = "<summary>Step screenshots</summary>";
      for (const shot of profile.shots) {
        if (!Number.isSafeInteger(shot.item)) continue;
        const link = document.createElement("a");
        link.href = base + shot.item;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = shot.step;
        shots.append(link);
      }
      card.element.append(shots);
    }
    if (!Number.isSafeInteger(profile?.video)) return;
    const video = document.createElement("video");
    video.onclick = () => {
      if (!video.controls) focusOn(card.target);
    };
    video.playsInline = true;
    video.preload = "metadata";
    for (const event of ["play", "pause", "durationchange", "timeupdate"])
      video.addEventListener(event, updatePlayback);
    if (Number.isSafeInteger(profile.shots?.[0]?.item))
      video.poster = base + profile.shots[0].item;
    video.src = base + profile.video;
    card.placeholder.hidden = true;
    card.pane.append(video);
  }
  async function openRun(requestSignal) {
    const data = await betaViewer(activeId + "/view", {
      tab,
      signal: requestSignal,
    });
    if (requestSignal.aborted) return;
    if (
      data.id !== activeId ||
      !Array.isArray(data.profiles) ||
      !Number.isFinite(data.expires) ||
      Date.now() >= data.expires
    ) {
      stop(unavailable);
      return;
    }
    expiry = data.expires;
    clearTimeout(expiryTimer);
    expiryTimer = setTimeout(
      () => stop(unavailable),
      Math.min(expiry - Date.now(), 2147483647),
    );
    const running = data.status === "running";
    canControl = data.canControl && running;
    message.textContent = status(data.status);
    mode.textContent =
      (running ? "Periodic snapshots" : "Private replay") +
      " · Access until " +
      new Date(expiry).toLocaleString();
    revoke.hidden = !data.canRevoke;
    workspace.hidden = false;
    if (!running && live) {
      held.clear();
      clearCards();
    }
    const states = new Map(
      data.profiles.map((profile) => [profile.target, profile]),
    );
    const requests = [];
    for (const target of Object.keys(profiles)) {
      const state = states.get(target);
      if (!state && !data.summary?.profiles.some((p) => p.target === target))
        continue;
      const card = cards.get(target) ?? profileCard(target);
      card.state = state?.state;
      card.control = state?.control;
      if (running) {
        if (canControl && state?.control === "mine" && focus === target)
          held.add(target);
        else held.delete(target);
        if (state?.state !== "active") {
          clearFrame(card);
          card.placeholder.hidden = false;
          card.label.textContent = card.placeholder.textContent =
            state?.state === "ended"
              ? "Finished · Replay pending"
              : "Waiting for browser";
        } else if (!card.stamp) {
          card.placeholder.hidden = false;
          card.label.textContent = card.placeholder.textContent =
            "Waiting for snapshot";
        }
        if (
          !card.element.hidden &&
          state?.state === "active" &&
          state.frame > 0 &&
          state.frame !== card.stamp
        )
          requests.push(showFrame(card, state.frame, requestSignal));
      } else if (!card.pane.querySelector("video")) {
        showReplay(
          card,
          data.summary?.profiles.find((p) => p.target === target),
        );
      }
      displayControl(card);
    }
    root.querySelector(".viewer-head h2").textContent = "Room booking";
    root.querySelector(".viewer-description").textContent =
      "Huerta Humboldt · " +
      cards.size +
      (cards.size === 1 ? " Linux web profile" : " Linux web profiles");
    updatePlayback();
    live = running;
    await Promise.all(requests);
  }
  let live;
  async function listRuns(requestSignal) {
    const data = await beta("runs", undefined, requestSignal);
    if (requestSignal.aborted) return;
    const runs = data.runs.filter((run) =>
      safeViewerUrl(run.viewerUrl, run.id),
    );
    const current = runs.find((run) => run.status === "running");
    if (current) {
      activeId = current.id;
      listing.replaceChildren();
      await openRun(requestSignal);
      return;
    }
    message.textContent = runs.length
      ? "No Linux run is active. Open a private replay below."
      : "No Linux run to watch. Start one from Linux checks.";
    listing.innerHTML = runs
      .slice(0, 3)
      .map(
        (run) =>
          `<a href="${safeViewerUrl(run.viewerUrl, run.id)}"><span>${esc(status(run.status))}</span><small>${esc(new Date(run.created).toLocaleString())}</small></a>`,
      )
      .join("");
  }
  async function refresh() {
    if (document.hidden || signal.aborted || settled || busy) return;
    cancelRequest();
    const controller = (request = new AbortController());
    const requestSignal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(8000),
    ]);
    try {
      if (activeId) await openRun(requestSignal);
      else await listRuns(requestSignal);
    } catch (error) {
      if (controller.signal.aborted) return;
      if ([401, 403, 404, 410].includes(error.status)) {
        stop(error.message);
        return;
      }
      controller.abort();
      release();
      clearCards();
      workspace.hidden = true;
      listing.replaceChildren();
      message.textContent = "Connection lost. Checking again…";
    }
    if (request === controller && !settled && !document.hidden)
      pollTimer = setTimeout(refresh, activeId && live ? 1500 : 8000);
  }
  const heartbeat = setInterval(async () => {
    if (document.hidden || busy || settled || Date.now() >= expiry) return;
    for (const target of held) {
      try {
        await control(target, "heartbeat", {}, AbortSignal.timeout(3000));
      } catch {
        release();
        refresh();
      }
    }
  }, 8000);

  function suspend() {
    close("Viewer paused");
    listing.replaceChildren();
  }
  document.addEventListener(
    "visibilitychange",
    () => {
      if (!settled) document.hidden ? suspend() : refresh();
    },
    { signal },
  );
  window.addEventListener("pagehide", suspend, { signal });
  window.addEventListener(
    "pageshow",
    (event) => {
      if (event.persisted) refresh();
    },
    { signal },
  );
  activeId = kind === "run" ? id : null;
  refresh();
  return () => {
    lifetime.abort();
    clearInterval(heartbeat);
    stop();
    root.remove();
  };
}
