import { get, icon, readPreference, savePreference } from "./ui.js";
import { liveMode, setupViewer, mountScreen } from "./live.js";
import {
  createDevices,
  deviceShell,
  frameAllowance,
  type Device,
} from "./profiles.js";
import "./picker.js";
import type { DevicePicker } from "./picker.js";
const devices = createDevices(
  liveMode
    ? document
        .querySelector<HTMLMetaElement>('meta[name="slots"]')!
        .content.split(",")
    : null,
  readPreference("platforms"),
);
const defaultSite = "https://huertacoworking.com/";
let site = defaultSite;
let focused: Device | null = null;
let savedPosition = 0;
document.querySelectorAll<HTMLElement>("[data-icon]").forEach((el) => {
  el.insertAdjacentHTML("afterbegin", icon(el.dataset.icon!));
  if (el.title) el.setAttribute("aria-label", el.title);
});
function loadView(device: Device) {
  const view = device.card!.querySelector<HTMLElement>(".view")!;
  if (liveMode) return mountScreen(device, view);
  const frame = document.createElement("iframe");
  frame.title = device.name + " preview";
  frame.width = String(device.width);
  frame.height = String(device.height);
  frame.setAttribute("sandbox", "allow-forms allow-scripts allow-same-origin");
  frame.referrerPolicy = "no-referrer";
  if (site === defaultSite) frame.className = "default-site";
  frame.src = site;
  view.replaceChildren(frame);
}
function makeCard(device: Device) {
  const card = document.createElement("section");
  card.className = "device " + device.type + " " + device.model;
  card.innerHTML = `${deviceShell}
    <div class="device-head"><button title="Focus ${device.name}"><span>${device.name} </span>${icon("focus")}</button>
    ${liveMode ? "<small></small>" : ""}</div>`;
  card.querySelector<HTMLButtonElement>(".device-head button")!.onclick =
    () => {
      if (!focused) savedPosition = position;
      else position = savedPosition;
      focused = focused === device ? null : device;

      layout();
    };
  device.card = card;
  loadView(device);
  // Keep swipe and trackpad gestures on the carousel. Focus to browse Huerta.
  card.querySelector<HTMLElement>(".view")!.onclick = () => {
    if (
      !liveMode &&
      site === defaultSite &&
      items.length > 1 &&
      !card.classList.contains("side")
    ) {
      card.querySelector<HTMLButtonElement>(".device-head button")!.click();
    }
  };
}

const stage = get("stage"),
  viewport = get("scroller");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
let items: Device[] = [],
  cell = 0,
  position = 0;
let drag: { id: number; x: number; start: number } | null = null;
let movement: {
  from: number;
  to: number;
  elapsed: number;
  duration: number;
  manual: boolean;
} | null = null;
let last = 0,
  delay = 2900,
  frameId = 0,
  dragged = false;
const wrap = (n: number) => ((n % items.length) + items.length) % items.length;
const widths = new Map<Device, number>();
const shellHeights = new Map<Device, number>();
const centerScale = 1.09;
// Reserve matching side lanes around the actual center device. Fit each
// neighbor inside its own lane after perspective, including the laptop base.
let span = 0;
function pose(center: number, index: number) {
  const n = items.length;
  const delta =
    n === 2 ? index - wrap(center) : wrap(index - center + n / 2) - n / 2;
  const side = Math.sign(delta);
  const active = items[wrap(center)];
  const emphasis = n === 1 ? 1 : centerScale;
  const main = widths.get(active)! * emphasis;
  const width = widths.get(items[index])!;
  const mobile = innerWidth <= 700;
  const lane = (span - main) / 2;
  // Limit the projected height at the near edge of tilted screens, so a
  // tall phone cannot visually overtake the laptop in the middle.
  function sideScale(device: Device) {
    const w = widths.get(device)!;
    const target = shellHeights.get(active)! * emphasis * 0.86;
    const perspective = (w * Math.sin((26 * Math.PI) / 180)) / 2400;
    return Math.min(
      0.74,
      (mobile ? span * 0.51 : lane * 0.77) / w,
      target / (shellHeights.get(device)! + target * perspective),
    );
  }
  const scale = sideScale(items[index]);
  const distance = mobile
    ? (main + width * scale) * 0.5 + span * 0.04
    : (span + main) / 4;
  if (n === 2 && !mobile) {
    const other = widths.get(items[1 - wrap(center)])!;
    const edge = other * sideScale(items[1 - wrap(center)]);
    const gap = span * 0.08;
    if (!side)
      return {
        x: ((wrap(center) ? 1 : -1) * (edge + gap)) / 2,
        scale: emphasis,
      };
    return { x: (side * (main + gap)) / 2, scale };
  }
  if (!side) return { x: 0, scale: emphasis };
  return {
    x: side * (distance + Math.max(0, Math.abs(delta) - 1) * span * 0.27),
    scale,
  };
}
function paint() {
  const n = items.length;
  const base = Math.floor(position),
    t = position - base;
  items.forEach((d, i) => {
    const relative =
      n === 2
        ? i - (wrap(base) * (1 - t) + wrap(base + 1) * t)
        : wrap(i - position + n / 2) - n / 2;
    const depth = Math.abs(relative);
    const card = d.card!;
    const front = depth < 0.5;
    const a = pose(base, i),
      b = pose(base + 1, i);
    const x =
      n === 2
        ? a.x * (1 - t) + b.x * t
        : Math.sign(relative) * (Math.abs(a.x) * (1 - t) + Math.abs(b.x) * t);
    const scale = a.scale * (1 - t) + b.scale * t;
    const angle = -Math.max(-1, Math.min(1, relative)) * 26;
    const z = 1200 * (1 - 1 / scale);
    const fade = n <= 2 ? 1 : Math.max(0, 1 - Math.max(0, depth - 1) * 2);
    // Perspective moves the projected midpoint away from the rotation axis.
    const rad = (angle * Math.PI) / 180;
    const half = (widths.get(d)! * scale) / 2;
    const skew = (half * Math.sin(rad)) / 1200;
    const correction = (half * Math.cos(rad) * skew) / (1 - skew * skew);
    card.style.transform = `translateX(${x + correction}px) perspective(1200px) translateZ(${z}px) rotateY(${angle}deg)`;
    card.style.zIndex = String(Math.round(100 - depth * 20));
    card.style.opacity = String(
      (n === 2 ? 1 : fade) * (1 - Math.min(0.44, depth * 0.16)),
    );
    card.classList.toggle("side", !front);
    card.inert = n > 2 && fade < 0.02;
    card.querySelector<HTMLButtonElement>(".device-head button")!.tabIndex =
      front ? 0 : -1;
    card.querySelector<HTMLElement>(".view")!.inert = !front;
  });
}
viewport.addEventListener(
  "click",
  (event) => {
    const card = (event.target as Element).closest(".device.side");
    if (!card || dragged) return;
    event.stopPropagation();
    const i = items.findIndex((d) => d.card === card);
    go(i + Math.round((position - i) / items.length) * items.length);
  },
  true,
);
function tick(now: number) {
  frameId = 0;
  const dt = Math.max(0, Math.min(50, now - last));
  last = now;
  if (!movement) {
    delay -= dt;
    if (delay <= 0)
      movement = {
        from: position,
        to: position + 1,
        elapsed: 0,
        duration: 850,
        manual: false,
      };
  }
  if (movement) {
    const m = movement;
    m.elapsed += dt;
    const t = Math.min(1, m.elapsed / m.duration);
    position = m.from + (m.to - m.from) * t * t * (3 - 2 * t);
    if (t === 1) {
      position = wrap(m.to);
      movement = null;
      delay = 2900;
    }
    paint();
  }
  schedule();
}
function schedule() {
  const paused =
    hovered ||
    reduced.matches ||
    get("picker").matches(":popover-open") ||
    get<HTMLDialogElement>("help").open ||
    stage.matches(":has(:focus-visible)") ||
    document.activeElement?.tagName === "IFRAME";
  if (
    items.length <= 1 ||
    drag ||
    wheelAxis ||
    document.hidden ||
    (paused && !movement?.manual)
  ) {
    cancelAnimationFrame(frameId);
    frameId = 0;
    return;
  }
  if (!frameId) {
    if (!last) last = performance.now();
    frameId = requestAnimationFrame(tick);
  }
}
let hovered = false;
stage.onpointerenter = (e) => {
  if (e.pointerType === "mouse") {
    hovered = true;
    if (movement && !movement.manual) go(Math.round(position));
    schedule();
  }
};
stage.onpointerleave = (e) => {
  if (e.pointerType === "mouse") {
    hovered = false;
    schedule();
  }
};
for (const event of ["focusin", "focusout", "visibilitychange"])
  document.addEventListener(event, () => queueMicrotask(schedule));
for (const el of [get("picker"), get("help")])
  el.addEventListener("toggle", schedule);
reduced.onchange = schedule;
function go(to: number, duration = 390) {
  stopWheel();
  if (items.length <= 1) return;
  movement = {
    from: position,
    to,
    elapsed: 0,
    duration: reduced.matches ? 1 : duration,
    manual: true,
  };
  schedule();
}
function step(by: number) {
  const origin = movement?.manual ? movement.to : position;
  go(by > 0 ? Math.floor(origin + 0.001) + 1 : Math.ceil(origin - 0.001) - 1);
}
// Trackpads send a stream of pixel deltas, including momentum after release.
// Follow the gesture directly and center only after the stream goes quiet.
let wheelTimer: number | undefined;
let wheelStart = 0;
let wheelAxis: "x" | "y" | null = null;
function stopWheel() {
  window.clearTimeout(wheelTimer);
  wheelTimer = undefined;
  wheelAxis = null;
}
stage.addEventListener(
  "wheel",
  (e) => {
    if (
      items.length <= 1 ||
      drag ||
      e.ctrlKey ||
      e.metaKey ||
      (!e.deltaX && !e.deltaY)
    )
      return;
    const horizontal = Math.abs(e.deltaX) >= Math.abs(e.deltaY);
    if (!wheelAxis) {
      // Let the page scroll the carousel into view before taking vertical input.
      const bounds = viewport.getBoundingClientRect();
      if (
        !horizontal &&
        !e.shiftKey &&
        ((e.deltaY > 0 &&
          bounds.bottom > innerHeight + 2 &&
          scrollY + innerHeight < document.documentElement.scrollHeight - 1) ||
          (e.deltaY < 0 && bounds.top < 0))
      )
        return;
      wheelAxis = horizontal ? "x" : "y";
      wheelStart = position;
      movement = null;
      delay = 2900;
    }
    e.preventDefault();
    const delta = wheelAxis === "x" ? e.deltaX : e.deltaY;
    const stride = Math.min(300, cell);
    const unit =
      e.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? 36
        : e.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? stride
          : 1;
    position += (delta * unit) / stride;
    window.clearTimeout(wheelTimer);
    wheelTimer = window.setTimeout(() => {
      const travel = position - wheelStart;
      const target = Math.round(position);
      // A short deliberate swipe still advances one device.
      const start = Math.round(wheelStart);
      stopWheel();
      go(
        target === start && Math.abs(travel) >= 0.22
          ? start + Math.sign(travel)
          : target,
        230,
      );
    }, 110);
    schedule();
    paint();
  },
  { passive: false },
);
stage.onkeydown = (e) => {
  if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
    e.preventDefault();
    step(e.key === "ArrowRight" ? 1 : -1);
  }
};
viewport.onpointerdown = (e) => {
  dragged = false;
  if (items.length <= 1 || e.button !== 0 || !e.isPrimary) return;
  if (wheelAxis) go(Math.round(position), 230);
  drag = { id: e.pointerId, x: e.clientX, start: position };
  schedule();
};
viewport.onpointermove = (e) => {
  if (!drag || drag.id !== e.pointerId) return;
  const dx = e.clientX - drag.x;
  if (!dragged && Math.abs(dx) < 6) return;
  dragged = true;
  movement = null;
  viewport.setPointerCapture(e.pointerId);
  viewport.classList.add("dragging");
  position = drag.start - dx / cell;
  paint();
};
function release(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId) return;
  const start = drag.start;
  drag = null;
  viewport.classList.remove("dragging");
  if (dragged) {
    const delta = position - start;
    go(
      Math.round(
        position + Math.sign(delta) * Math.min(0.35, Math.abs(delta) * 2),
      ),
    );
  } else schedule();
}
window.addEventListener("pointerup", release);
window.addEventListener("pointercancel", release);
viewport.addEventListener(
  "click",
  (e) => {
    if (dragged && e.detail) {
      e.preventDefault();
      e.stopPropagation();
    }
  },
  true,
);
function layout() {
  stopWheel();
  const mobile = innerWidth <= 700;
  const selected = devices.filter((d) => d.selected);
  const desktops = selected.filter((d) => d.type === "desktop");
  const portable = selected.filter((d) => d.type !== "desktop");
  const ordered = desktops
    .flatMap((d, i) => [d, ...portable.slice(i, i + 1)])
    .concat(portable.slice(desktops.length));
  if (mobile && desktops.length && portable.length)
    ordered.push(ordered.shift()!);
  items = focused ? [focused] : ordered;
  if (!items.length) return;
  position = items.length <= 1 ? 0 : wrap(Math.round(position));
  movement = null;
  drag = null;
  delay = 2900;
  viewport.classList.remove("dragging");
  viewport.classList.toggle("moving", items.length > 1);

  const pageWidth = document.documentElement.clientWidth;
  cell = Math.min(400, pageWidth * 0.62);
  span = Math.min(pageWidth * 0.94, 1580);
  widths.clear();
  shellHeights.clear();
  const limit = Math.max(
    mobile ? 300 : 255,
    innerHeight - viewport.offsetTop - 126,
  );
  for (const d of devices) {
    if (!d.card) continue;
    d.card.hidden = !items.includes(d);
    if (d.card.hidden) continue;
    const ratio = d.width / d.height + frameAllowance[d.type];
    const h = Math.floor(
      Math.min(
        (pageWidth * (items.length === 1 ? 0.9 : mobile ? 0.68 : 0.375)) /
          ratio,
        limit,
        items.length === 1
          ? 950
          : Math.min(435, Math.max(310, pageWidth * 0.27)),
      ),
    );
    const width = Math.round((h * d.width) / d.height);
    widths.set(d, h * ratio);
    d.card.style.width = h * ratio + "px";
    d.card.querySelector<HTMLElement>(".shell")!.style.fontSize = h + "px";
    const button = d.card.querySelector<HTMLButtonElement>(
      ".device-head button",
    )!;
    button.title = focused === d ? "Show selected devices" : "Focus " + d.name;
    button.querySelector("svg")!.outerHTML = icon(
      focused === d ? "close" : "focus",
    );
    const view = d.card.querySelector<HTMLElement>(".view")!;
    view.style.width = width + "px";
    view.style.height = h + "px";
    const frame = view.querySelector("iframe");
    if (frame)
      frame.style.transform =
        "scale(" + width / d.width + "," + h / d.height + ")";
  }
  for (const d of items)
    shellHeights.set(
      d,
      d.card!.querySelector<HTMLElement>(".shell")!.offsetHeight,
    );
  paint();
  schedule();
}
let linked:
  { binding: string; role: string; models: string[] | null } | undefined;
let touched = false,
  initializing = true;
let queue = Promise.resolve();
function updateDevices() {
  position = 0;
  focused = null;

  if (!liveMode && !initializing) {
    touched = true;
    const models = devices.filter((d) => d.selected).map((d) => d.model);
    if (!linked) savePreference("platforms", models.join(","));
    else if (linked.role !== "viewer") {
      const binding = linked.binding;
      queue = queue
        .then(async () => {
          const res = await fetch("/studio-api/devices", {
            method: "PUT",
            headers: {
              "X-Studio": binding,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ models }),
          });
          if (!res.ok) throw Error();
        })
        .catch(() => {
          get("intro").textContent =
            "Device selection was not saved. Reload and try again.";
        });
    }
  }
  for (const d of devices) {
    if (!d.selected) {
      d.stopView?.();
      d.card?.remove();
      delete d.card;
    } else if (!d.card) {
      makeCard(d);
      const next = devices.find((other) => other.index > d.index && other.card);
      get("screens").insertBefore(d.card!, next?.card ?? null);
    }
  }
  layout();
}
function reload() {
  for (const d of devices) if (d.card) loadView(d);
  layout();
}
const address = get<HTMLInputElement>("address");
if (!liveMode) address.value = defaultSite;
address.oninput = () => address.setCustomValidity("");
get("bar").onsubmit = (event) => {
  event.preventDefault();
  const value = address.value.trim();
  if (!value) {
    address.focus();
    return;
  }
  try {
    const url = new URL(value.includes("://") ? value : "https://" + value);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.href.split("#")[0] === location.href.split("#")[0]
    )
      throw Error();
    site = url.href;
  } catch {
    address.setCustomValidity("Enter a valid HTTP or HTTPS website address.");
    address.reportValidity();
    return;
  }
  get<HTMLAnchorElement>("external").href = site;
  get("notice").hidden = site === defaultSite;
  reload();
};
get("reset").onclick = () => {
  site = defaultSite;
  address.value = defaultSite;
  address.setCustomValidity("");
  get("notice").hidden = true;
  reload();
};
get("guide").onclick = () => get<HTMLDialogElement>("help").showModal();
get<HTMLDialogElement>("help").querySelector("button")!.onclick = () =>
  get<HTMLDialogElement>("help").close();
document.body.classList.toggle("dark", readPreference("theme") === "dark");
get("theme").onclick = () =>
  savePreference(
    "theme",
    document.body.classList.toggle("dark") ? "dark" : "light",
  );
window.onkeydown = (event) => {
  if (
    event.key !== "Escape" ||
    get<HTMLDialogElement>("help").open ||
    get("picker").matches(":popover-open")
  )
    return;
  if (focused) {
    position = savedPosition;
    focused = null;
    layout();
  }
};
window.onresize = () => {
  layout();
};
if (liveMode) setupViewer();
get<DevicePicker>("picker").bind(devices, liveMode, updateDevices);
initializing = false;

const endpoint = get<HTMLInputElement>("endpoint");
endpoint.onclick = () => endpoint.select();
let resetCopy: number | undefined;
get("copy").onclick = async () => {
  const label = get("copy").querySelector("span")!;
  try {
    await navigator.clipboard.writeText(endpoint.value);
    label.textContent = "Copied!";
  } catch {
    endpoint.focus();
    endpoint.select();
    label.textContent = "Copy manually";
  }
  clearTimeout(resetCopy);
  resetCopy = window.setTimeout(() => (label.textContent = "Copy URL"), 2500);
};
const instruction = get("intro").textContent;
get("mode").onclick = () => {
  const preview = get("bar").hidden;
  get("bar").hidden = !preview;
  get("connect").hidden = preview;
  get("mode").innerHTML = preview
    ? icon("link") + "Connect your agent"
    : icon("globe") + "Preview a website";
  get("intro").textContent = preview
    ? "Enter your site’s URL to compare browser sizes."
    : instruction;
  if (preview) address.select();
  layout();
};

const loginLink = document.querySelector<HTMLAnchorElement>("a.login")!;
if (liveMode) {
  loginLink.hidden = true;
  document.querySelector<HTMLAnchorElement>('a[href="/qa"]')!.href =
    "report.html";
} else {
  loginLink.href = "/studio-api/login";
  void fetch("/studio-api/devices", { cache: "no-store" })
    .then(async (response) => {
      if (!response.ok) return;
      linked = await response.json();
      if (!linked) return;
      loginLink.textContent = "Dashboard";
      loginLink.href = "/dashboard";
      if (!touched) {
        const selected = createDevices(null, linked.models?.join(",") ?? null);
        devices.forEach((d, i) => (d.selected = selected[i].selected));
        initializing = true;
        get<DevicePicker>("picker").bind(devices, false, updateDevices);
        initializing = false;
      }
    })
    .catch(() => {});
}
