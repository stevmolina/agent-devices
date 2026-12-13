import { interactiveSlots, remoteScreen } from "./remote.js";
import { get } from "./ui.js";
export const liveMode = location.pathname === "/live";
let viewKey;
export function setupViewer() {
  viewKey = location.hash.slice(1) || sessionStorage.getItem("viewKey");
  if (viewKey) sessionStorage.setItem("viewKey", viewKey);
  history.replaceState(null, "", "/live");
  document.title = "Agent Devices · Sessions";
  document.querySelector("h1").innerHTML = "Device <em>sessions</em>";
  get("intro").textContent = interactiveSlots().length
    ? "Private view · Take control to pause agent input. Recordings stay in this tab."
    : "Private view · Screens refresh every three seconds. Only linked sessions are shown.";
  for (const id of ["mode", "bar", "connect"]) get(id).hidden = true;
  document.querySelector("#actions i").hidden = true;
  get("help")
    .querySelectorAll("p")
    .forEach((p) => p.remove());
  const p = document.createElement("p");
  p.textContent =
    "Frames represent device families. Check the session label for the actual environment. A tap goes to the linked session only when control is enabled. Hiding a device or closing this page does not release it.";
  get("help").append(p);
}
export function mountScreen(device, view) {
  if (interactiveSlots().includes(device.model))
    return remoteScreen(device, view, viewKey);
  device.stopView?.();
  const card = device.card;
  const label = card.querySelector("small");
  const state = document.createElement("div");
  state.className = "screen-state";
  view.replaceChildren(state);
  let busy = false,
    active = true,
    timer,
    expiry,
    shown;
  const messages = {
    NOT_LINKED: "Not linked",
    STALE_LEASE: "Session changed",
    LEASE_NOT_READY: "Session inactive",
    WRONG_TARGET: "Target mismatch",
    NO_SCREEN: "No display",
    INVALID_FRAME: "Invalid frame",
    UNAVAILABLE: "Unavailable",
  };
  function clear(message) {
    clearTimeout(expiry);
    shown = null;
    view.replaceChildren(state);
    state.textContent = message;
    label.textContent = message;
  }
  clear("Connecting…");
  device.stopView = () => {
    active = false;
    clearTimeout(timer);
    clearTimeout(expiry);
    clear("Disconnected");
  };
  async function request(tap) {
    const response = await fetch("/frame", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-view-key": viewKey || "",
      },
      body: JSON.stringify({ slot: device.model, tap }),
      signal: AbortSignal.timeout(12000),
    });
    if (response.status === 403) return { error: "DENIED" };
    return response.json();
  }
  async function refresh(tap) {
    if (!active || busy) return;
    clearTimeout(timer);
    if (!card.isConnected || card.hidden || document.hidden) {
      clear("Paused");
      timer = setTimeout(refresh, 1000);
      return;
    }
    busy = true;
    let retry = true;
    try {
      if (tap && !(await request(tap)).ok) throw Error();
      const data = await request();
      if (!active) return;
      if (data.error) {
        clear(
          data.error === "DENIED"
            ? "Reopen private link"
            : messages[data.error] || "Unavailable",
        );
        retry =
          data.error === "UNAVAILABLE" || data.error === "LEASE_NOT_READY";
        return;
      }
      const img = new Image();
      img.alt = data.label;
      img.src = data.image;
      await img.decode();
      if (!active) return;
      const remaining = data.until - Date.now();
      if (remaining <= 0) {
        clear("Expired");
        retry = false;
        return;
      }
      label.textContent =
        data.label + (data.control ? " · Tap enabled" : " · View only");
      img.className = "screen-image";
      if (data.control) {
        img.style.cursor = "pointer";
        img.onclick = (e) => {
          if (shown !== img || busy) return;
          const rect = img.getBoundingClientRect();
          const scale = Math.min(
            rect.width / img.naturalWidth,
            rect.height / img.naturalHeight,
          );
          const x =
            0.5 +
            (e.clientX - rect.left - rect.width / 2) /
              (img.naturalWidth * scale);
          const y =
            0.5 +
            (e.clientY - rect.top - rect.height / 2) /
              (img.naturalHeight * scale);
          if (x >= 0 && x < 1 && y >= 0 && y < 1) refresh([x, y]);
        };
      }
      clearTimeout(expiry);
      expiry = setTimeout(() => clear("Expired"), remaining);
      view.replaceChildren(img);
      shown = img;
    } catch {
      if (active) clear("Connection lost");
    } finally {
      busy = false;
      if (active && retry) timer = setTimeout(refresh, 3000);
    }
  }
  timer = setTimeout(refresh, 0);
}
