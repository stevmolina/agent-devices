const display = {
  "web-iphone": "iPhone · WebKit profile",
  "web-compact": "Compact · Chromium profile",
  "web-pixel": "Pixel · Chromium profile",
  "android-emulator": "Android emulator",
  "ios-simulator": "iOS simulator",
  "web-chromium": "Desktop · Chromium",
  "web-webkit": "Desktop · WebKit",
  "web-firefox": "Desktop · Firefox",
};
// Match Studio’s device-frames.css. The shell illustrates a target, while
// the label identifies the actual QA driver (profile, emulator or simulator).
const desktops = {
  darwin: { name: "Mac", frame: "mac" },
  linux: { name: "Linux", frame: "thinkpad" },
  win32: { name: "Windows", frame: "dell" },
};
const frameClass = {
  "web-iphone": "phone iphone",
  "web-compact": "phone pixel",
  "web-pixel": "phone pixel",
  "android-emulator": "phone pixel native",
  "ios-simulator": "phone iphone native",
};
const deviceClass = (row) =>
  frameClass[row.target] || "desktop " + (desktops[row.desktopOS]?.frame ?? "");
const deviceLabel = (row) =>
  display[row.target].replace(
    /^Desktop/,
    desktops[row.desktopOS]?.name ?? "Desktop",
  );
function frame(media) {
  return `<div class="h-screen"><div class="shell"><div class="view">${media}</div><span aria-hidden="true"></span></div></div>`;
}
const clock = (value) =>
  new Date(value).toLocaleTimeString([], { hour12: false });
const isActive = (row) => row.status === "running" || row.status === "queued";
const stale = (row) =>
  isActive(row) && Date.now() - Date.parse(row.updated) > 120000;
const group = (row) =>
  row.actor ? "race" : row.target.startsWith("web-") ? "web" : "native";

export function showHuerta(root, endpoint, binding) {
  const controller = new AbortController();
  const { signal } = controller;
  root.classList.add("huerta");
  root.innerHTML = `<div class="h-title"><div><h1>Huerta</h1><p>Agent Devices QA · Step captures, no live stream</p></div>
  <div class="h-tabs"><button value="overview">Overview</button><button value="race">Patio race</button><button value="native">Native</button><button value="web">Browsers</button></div></div>
  <div class="h-grid"></div><div class="h-title"><p role="status"></p><select aria-label="Replay a previous session"><option value="">Recent replays</option></select></div>
  <dialog aria-label="Session replay"><div class="h-title"><strong></strong><button>Close</button></div>${frame("<video controls playsinline muted></video>")}<p></p></dialog>`;
  const grid = root.querySelector(".h-grid"),
    note = root.querySelector('[role="status"]');
  const dialog = root.querySelector("dialog"),
    video = dialog.querySelector("video");
  let tab = "overview",
    rows = [],
    timer,
    play = 0;
  const cards = new Map();
  const buttons = root.querySelectorAll(".h-tabs button");
  for (const button of buttons)
    button.onclick = () => {
      tab = button.value;
      draw();
    };
  async function get(path = "") {
    const result = await fetch(endpoint + path, {
      signal,
      cache: "no-store",
      redirect: "error",
      headers: { "X-Studio": binding },
    });
    if (!result.ok) throw Error();
    return result;
  }
  async function media(row, key) {
    return URL.createObjectURL(
      await (await get("/" + row.runId + "/" + key)).blob(),
    );
  }
  function clearVideo() {
    play++;
    URL.revokeObjectURL(video.src);
    video.removeAttribute("src");
    video.load();
  }
  dialog.onclose = clearVideo;
  dialog.querySelector("button").onclick = () => dialog.close();
  async function replay(row) {
    const request = ++play;
    dialog.className = deviceClass(row);
    dialog.querySelector("strong").textContent =
      (row.actor || deviceLabel(row)) + " · " + row.session;
    const message = dialog.querySelector("p");
    message.textContent = "Loading recording…";
    dialog.showModal();
    try {
      const url = await media(row, row.replay);
      if (request !== play) return URL.revokeObjectURL(url);
      video.src = url;
      await video.play();
      message.textContent = "";
    } catch {
      if (request === play)
        message.textContent = "Recording unavailable or unsupported.";
    }
  }
  function remove(card) {
    URL.revokeObjectURL(card.querySelector("img").src);
    card.remove();
  }
  function cardFor(row) {
    const card = document.createElement("article");
    card.className = deviceClass(row);
    card.innerHTML = `<div class="h-title"><h2></h2><b></b></div><p></p>
      ${frame('<span class="h-placeholder"></span><img hidden>')}
      <progress></progress><div class="h-title"><strong></strong><time></time></div>
      <code></code><div class="h-title"><small></small><button>Replay</button></div>`;
    const img = card.querySelector("img");
    const status = card.querySelector("b");
    status.textContent = stale(row) ? "No recent update" : row.status;
    status.dataset.state = status.textContent;
    card.querySelector("h2").textContent =
      row.actor ||
      (row.androidBrowser ? "Chrome · Android emulator" : deviceLabel(row));
    card.querySelector("p").textContent = row.actor
      ? display[row.target] + " · Browser"
      : row.desktopOS
        ? "Desktop browser · " + row.caseId
        : row.caseId + " · " + row.target;
    card.querySelector("code").textContent = row.runId;
    card.querySelector("small").textContent =
      row.caseId + " / " + row.target + " / " + row.attempt;
    const progress = card.querySelector("progress");
    progress.max = row.total;
    progress.value = row.done;
    progress.hidden = !isActive(row);
    progress.setAttribute("aria-label", "Steps completed");
    card.querySelector("strong").textContent =
      row.done + " / " + row.total + " · " + (row.title || "Starting");
    const time = card.querySelector("time");
    if (row.at) {
      time.dateTime = row.at;
      time.title = new Date(row.at).toLocaleString();
      time.textContent = clock(row.at);
    }
    const button = card.querySelector("button");
    button.disabled = !row.replay;
    if (!row.replay)
      button.textContent =
        isActive(row) && !stale(row) ? "In progress" : "No replay";
    button.onclick = () => replay(row);
    const label = card.querySelector(".h-placeholder");
    label.textContent = row.frame ? "Loading…" : "No capture yet";
    if (row.frame) {
      img.alt = (row.actor || deviceLabel(row)) + " · " + clock(row.at);
      media(row, row.frame)
        .then(async (url) => {
          if (!card.isConnected) return URL.revokeObjectURL(url);
          img.src = url;
          await img.decode();
          label.hidden = true;
          img.hidden = false;
        })
        .catch(() => {
          label.textContent = "Capture unavailable";
        });
    }
    return card;
  }
  const history = root.querySelector("select");
  history.onchange = () => {
    const row = rows.find((r) => r.session === history.value);
    history.value = "";
    if (row?.replay) replay(row);
  };
  const included = (row, view) =>
    view === "overview"
      ? !!row.actor || !frameClass[row.target] || group(row) === "native"
      : group(row) === view;
  function draw() {
    root.dataset.tab = tab;
    const clips = rows
      .filter((r) => r.replay && included(r, tab))
      .sort((a, b) => b.started.localeCompare(a.started));
    if (history.dataset.list !== clips.map((r) => r.session).join(",")) {
      history.replaceChildren(
        new Option("Recent replays", ""),
        ...clips.map(
          (r) =>
            new Option(
              [r.actor || deviceLabel(r), r.caseId, r.status, r.runId].join(
                " · ",
              ),
              r.session,
            ),
        ),
      );
      history.dataset.list = clips.map((r) => r.session).join(",");
    }
    history.hidden = !clips.length;
    for (const button of buttons) {
      button.setAttribute("aria-pressed", String(tab === button.value));
      const active = rows.filter(
        (r) => included(r, button.value) && isActive(r) && !stale(r),
      ).length;
      button.textContent =
        {
          overview: "Overview",
          race: "Patio race",
          native: "Native",
          web: "Browsers",
        }[button.value] + (active ? " · " + active + " running" : "");
    }
    const latest = new Map();
    for (const row of rows.filter((r) => included(r, tab))) {
      const key = row.actor || [row.desktopOS, row.target].join("/");
      if (!latest.has(key) || latest.get(key).started < row.started)
        latest.set(key, row);
    }
    const newest = [...latest.values()]
      .filter((r) => r.actor)
      .sort((a, b) => b.started.localeCompare(a.started))[0];
    for (const [key, row] of latest) {
      if (
        row.actor &&
        (row.revision !== newest.revision ||
          Date.parse(newest.started) - Date.parse(row.started) > 45000)
      ) {
        latest.delete(key);
        continue;
      }
      const version = JSON.stringify(row) + String(stale(row));
      const old = cards.get(key);
      if (old?.version === version) continue;
      const card = cardFor(row);
      if (old) {
        old.card.replaceWith(card);
        remove(old.card);
      } else grid.append(card);
      cards.set(key, { version, card });
    }
    for (const [key, item] of cards)
      if (!latest.has(key)) {
        remove(item.card);
        cards.delete(key);
      }
    note.textContent =
      (latest.size ? "" : "Waiting for a QA session. ") +
      (tab === "overview"
        ? "Latest desktop browsers, phone profiles and native QA sessions."
        : tab === "race"
          ? "Latest browser profiles · " + (newest?.revision || "")
          : tab === "native"
            ? "Emulator and simulator runs only. No physical devices or native desktop sessions."
            : "Latest QA session per browser target.");
  }
  async function poll() {
    try {
      rows = await (await get()).json();
      if (!signal.aborted) draw();
    } catch {
      if (signal.aborted) return;
      rows = [];
      draw();
      dialog.close();
      note.textContent = "Feed unavailable. Reconnecting…";
    }
    if (!signal.aborted)
      timer = setTimeout(poll, endpoint === "/huerta-api" ? 1200 : 5000);
  }
  poll();
  return () => {
    controller.abort();
    clearTimeout(timer);
    clearVideo();
    for (const { card } of cards.values()) remove(card);
    root.replaceChildren();
  };
}
const local =
  location.pathname !== "/dashboard" &&
  document.querySelector("#huerta[data-binding]");
if (local) showHuerta(local, "/huerta-api", local.dataset.binding);
