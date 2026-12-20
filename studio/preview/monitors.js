import { createDevices, deviceShell, frameAllowance } from "./profiles.js";

// Keep the read-only code in memory, scoped to one project and tab.
let viewer;
export function forgetViewer() {
  viewer = undefined;
}

async function watch(connection, slot, signal) {
  const response = await fetch(
    "http://127.0.0.1:" + connection.port + "/watch",
    {
      method: "POST",
      redirect: "error",
      referrerPolicy: "no-referrer",
      credentials: "omit",
      signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
      headers: {
        "Content-Type": "application/json",
        "x-watch-key": connection.key,
      },
      body: JSON.stringify({ slot }),
    },
  );
  if (response.status === 403) return { error: "DENIED" };
  if (!response.ok && response.status !== 409) throw Error();
  return response.json();
}

const issues = {
  DENIED: "Reconnect viewer",
  NOT_LINKED: "Not linked",
  STALE_LEASE: "Session changed",
  LEASE_NOT_READY: "Session inactive",
  WRONG_TARGET: "Target mismatch",
  NO_SCREEN: "No display",
  INVALID_FRAME: "Invalid frame",
  UNAVAILABLE: "Unavailable",
};

function monitor(connection, device, card, signal, update) {
  let timer, expiry, pending;
  const { screen, note } = card;
  function clear(text) {
    clearTimeout(expiry);
    screen.replaceChildren();
    note.textContent = device.name + " · " + text;
    note.removeAttribute("title");
    card.root.classList.remove("streaming");
    update();
  }
  function pause() {
    clearTimeout(timer);
    pending?.abort();
    clear("Paused");
  }
  async function poll() {
    if (signal.aborted || document.hidden) return;
    const request = (pending = new AbortController());
    let retry = true;
    try {
      const result = await watch(connection, device.model, request.signal);
      if (request.signal.aborted) return;
      if (result.error) {
        clear(issues[result.error] || "Unavailable");
        retry = ["UNAVAILABLE", "LEASE_NOT_READY"].includes(result.error);
        return;
      }
      if (
        !Number.isFinite(result.until) ||
        !/^data:image\/(png|jpeg);base64,/.test(result.image)
      )
        throw Error();
      const image = new Image();
      image.alt = result.label;
      image.src = result.image;
      await image.decode();
      if (request.signal.aborted) return;
      const remaining = result.until - Date.now();
      if (remaining <= 0) {
        clear("Expired");
        retry = false;
        return;
      }
      clearTimeout(expiry);
      expiry = setTimeout(
        () => clear("Expired"),
        Math.min(remaining, 2147483647),
      );
      screen.replaceChildren(image);
      note.textContent = device.name + " · Live";
      note.title = result.label;
      card.root.classList.add("streaming");
      update();
    } catch {
      if (!request.signal.aborted) clear("Connection lost");
    } finally {
      if (!request.signal.aborted && retry) timer = setTimeout(poll, 3000);
    }
  }
  document.addEventListener(
    "visibilitychange",
    () => (document.hidden ? pause() : poll()),
    { signal },
  );
  signal.addEventListener("abort", pause, { once: true });
  poll();
}

export function showMonitors({
  cloud,
  project,
  body,
  ask,
  glyph,
  previewFrame,
  fallback = false,
}) {
  const controller = new AbortController();
  const { signal } = controller;
  const local = project.sandboxes.filter((s) => !s.ended);
  const profiles = createDevices(null);
  const count = fallback
    ? document.createElement("p")
    : body.previousElementSibling.querySelector("p");
  const buttons = document.createElement("div");
  buttons.className = "inline";
  const connect = document.createElement("button");
  connect.className = "action outline";
  connect.textContent = viewer ? "Disconnect viewer" : "Connect local viewer";
  buttons.append(connect);
  if (fallback) body.append(count, buttons);
  else {
    const create = document.getElementById("create");
    create.before(buttons);
    buttons.append(create);
  }

  let expanded, streams;
  function resizeCard(card) {
    if (expanded) {
      expanded.root.classList.remove("expanded");
      expanded.expand.setAttribute("aria-expanded", "false");
      expanded.expand.title = "Expand";
    }
    if (expanded === card) expanded = null;
    else {
      expanded = card;
      card.root.classList.add("expanded");
      card.expand.setAttribute("aria-expanded", "true");
      card.expand.title = "Collapse";
    }
    card.root.scrollIntoView({ block: "nearest" });
  }
  document.addEventListener(
    "keydown",
    (e) => {
      if (
        e.key === "Escape" &&
        expanded &&
        !document.querySelector("dialog[open]")
      )
        resizeCard(expanded);
    },
    { signal },
  );
  function group(name) {
    const region = document.createElement("section");
    region.className = "monitor-group";
    const heading = document.createElement("h2");
    heading.textContent = name;
    const grid = document.createElement("div");
    grid.className = "monitor-grid";
    region.append(heading, grid);
    body.append(region);
    return grid;
  }
  function tile(grid, device, info, lifecycle = signal) {
    const root = document.createElement("article");
    root.className = "monitor " + device.type + " " + device.model;
    root.setAttribute("aria-label", device.name);
    root.innerHTML = `<div class="monitor-screen">${deviceShell}</div><div class="monitor-tools"><small></small><button type="button" class="expand" aria-expanded="false" title="Expand">${glyph("expand")}</button></div>`;
    const note = root.querySelector("small");
    note.textContent = device.name + " · " + info;
    const stage = root.querySelector(".monitor-screen");
    const shell = stage.querySelector(".shell");
    const screen = shell.querySelector(".view");
    const size = new ResizeObserver(() => {
      const ratio = device.width / device.height + frameAllowance[device.type];
      const h = Math.floor(
        Math.min(
          (stage.clientWidth - 10) / ratio,
          stage.clientHeight / (device.model === "se" ? 1.22 : 1.15),
        ),
      );
      const w = Math.round((h * device.width) / device.height);
      shell.style.fontSize = h + "px";
      screen.style.width = w + "px";
      screen.style.height = h + "px";
      const frame = screen.querySelector("iframe");
      if (frame)
        frame.style.transform =
          "scale(" + w / device.width + "," + h / device.height + ")";
    });
    size.observe(stage);
    lifecycle.addEventListener("abort", () => size.disconnect(), {
      once: true,
    });
    const expand = root.querySelector("button");
    expand.setAttribute("aria-label", "Toggle size for " + device.name);
    const card = { root, expand, note, screen };
    expand.onclick = () => resizeCard(card);
    grid.append(root);
    return card;
  }
  function update() {
    const n = body.querySelectorAll(".streaming").length;
    count.textContent = viewer
      ? n +
        " of " +
        viewer.slots.length +
        " live · Read only · Updates every 3s"
      : cloud
        ? "Local browser previews"
        : "No remote viewer connected";
  }
  function remote() {
    streams = new AbortController();
    const grid = group("Remote devices");
    body.prepend(grid.parentElement);
    for (const device of createDevices(viewer.slots)) {
      const card = tile(grid, device, "Connecting…", streams.signal);
      card.screen.onclick = () => resizeCard(card);
      monitor(viewer, device, card, streams.signal, update);
    }
  }
  connect.onclick = () => {
    if (viewer) {
      streams.abort();
      forgetViewer();
      body.querySelector(".monitor-group").remove();
      if (!expanded?.root.isConnected) expanded = null;
      connect.className = "action outline";
      connect.textContent = "Connect local viewer";
      update();
      empty();
      return;
    }
    ask(
      "Connect local viewer",
      '<p>Start the CLI on this computer with your existing device sessions.</p><code class="mono">DEVICES_URL=https://devices.mcpbox.dev pnpm devices view "$DEVICES_VIEW_LINKS"</code><label>Read-only dashboard code<input type="password" name="code" required autocomplete="off" placeholder="Paste the code from your terminal"></label><p>Allow local network access if prompted. Screens refresh every three seconds while this view is visible. No new reservations.</p>',
      "Connect",
      async ({ code }) => {
        document.querySelector("#sheet [name=code]").value = "";
        const match = /^([0-9]{1,5})[.]([a-f0-9]{64})$/.exec(code.trim());
        if (!match || +match[1] < 1024 || +match[1] > 65535)
          throw Error("Use the dashboard code, not the private viewer URL.");
        const connection = { port: Number(match[1]), key: match[2] };
        const sheet = document.getElementById("sheet");
        const closed = new AbortController();
        sheet.addEventListener("close", () => closed.abort(), { once: true });
        const result = await watch(
          connection,
          undefined,
          AbortSignal.any([signal, closed.signal]),
        ).catch(() => null);
        if (signal.aborted || closed.signal.aborted || !sheet.open) return;
        if (!result)
          throw Error(
            "Check that the latest CLI is running on this computer and local network access is allowed.",
          );
        if (
          !Array.isArray(result.slots) ||
          !result.slots.length ||
          createDevices(result.slots).length !== result.slots.length
        )
          throw Error("Check your code and linked devices.");
        viewer = { ...connection, slots: result.slots };
        connect.className = "action outline";
        connect.textContent = "Disconnect viewer";
        body.querySelector(".empty")?.remove();
        remote();
        update();
      },
    );
  };
  function empty() {
    if (!cloud && !local.length && !viewer)
      body.innerHTML =
        '<div class="empty monitor-empty">' +
        glyph("live") +
        "<h2>No devices connected</h2><p>Connect a private viewer or launch a browser sandbox.</p></div>";
  }
  function browser(s) {
    const device = profiles.find((d) => d.model === s.model);
    const { screen } = tile(localGrid, device, s.name);
    const frame = previewFrame(s);
    frame.loading = "lazy";
    screen.append(frame);
    frame.width = device.width;
    frame.height = device.height;
  }
  const localGrid = local.length ? group("Browser previews") : null;
  local.forEach(browser);
  if (viewer) remote();
  empty();
  update();
  return () => {
    controller.abort();
    streams?.abort();
  };
}
