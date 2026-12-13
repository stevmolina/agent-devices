const get = (id) => document.getElementById(id);
const paths = {
  copy: "M9 9h12v12H9zM15 6V3H3v12h3",
  link: "M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2",
  help: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M9 9a3 3 0 1 1 4 2.83Q12 12.3 12 14M12 17h.01",
  moon: "M21 13A9 9 0 0 1 11 3a9.1 9.1 0 1 0 10 10Z",
  globe:
    "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2Q4 12 12 22Q20 12 12 2",
  devices: "M10 18H3V4h17v4M6 21h4M14 10h8v11h-8z",
  desktop: "M2 4h20v13H2zM12 17v4M7 21h10",
  phone: "M7 2h10q1 0 1 2v16q0 2-1 2H7q-1 0-1-2V4q0-2 1-2M11 19h2",
  tablet: "M5 2h14q1 0 1 2v16q0 2-1 2H5q-1 0-1-2V4q0-2 1-2M11 19h2",
  arrow: "M4 12h16m-7-7 7 7-7 7",
  reload: "M20 10a8.5 8.5 0 1 0 0 5M20 4v6h-6",
  minus: "M5 12h14",
  plus: "M5 12h14M12 5v14",
  expand: "M3 9V3h6M15 3h6v6M21 15v6h-6M9 21H3v-6",
  focus: "M4 20 20 4M11 4h9v9M4 11v9h9",
  close: "M5 5l14 14M5 19 19 5",
  bag: "M4 8h16l1 13H3zM8 10V7a4 4 0 1 1 8 0v3",
  mountains: "M1 19 9 4l8 15zM12 10l3-5 8 14h-3",
};
function icon(name) {
  return (
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    paths[name] +
    '"/></svg>'
  );
}
document.querySelectorAll("[data-icon]").forEach((el) => {
  el.insertAdjacentHTML("afterbegin", icon(el.dataset.icon));
  if (el.title) el.setAttribute("aria-label", el.title);
});
const devices = [
  ["MacBook Air", 1280, 800, "desktop", "mac", "macOS"],
  ["Dell XPS 15", 1536, 960, "desktop", "dell", "Windows 11"],
  ["Lenovo ThinkPad", 1440, 900, "desktop", "thinkpad", "Linux"],
  ["iPhone 15", 393, 852, "phone", "iphone", "iOS"],
  ["iPad Air", 820, 1180, "tablet", "ipad", "iPadOS"],
  ["Samsung Galaxy S23", 360, 780, "phone", "galaxy", "Android"],
  ["Galaxy Tab", 800, 1280, "tablet", "tab", "Android"],
  ["Pixel 8", 412, 915, "phone", "pixel", "Android"],
  ["iPhone SE", 375, 667, "phone", "se", "iOS"],
].map(([name, width, height, type, model, system], index) => ({
  model,
  name,
  width,
  height,
  type,
  system,
  index,
  selected: index < 6,
}));
if (liveMode) {
  const slots = document.querySelector('meta[name="slots"]').content.split(",");
  for (let i = devices.length - 1; i >= 0; i--) {
    if (!slots.includes(devices[i].model)) devices.splice(i, 1);
    else devices[i].selected = true;
  }
}
const prints = [
  ["Dolomites", "lake3.jpg"],
  ["Alaska", "mount.jpg"],
  ["Braies", "lake.jpg"],
];
let current = 0;
let quantities = [0, 0, 0];
let cartOpen = false;
let site = "";
let focused = null;
let zoom = 1;

function renderShop() {
  const [title, file] = prints[current];
  const total = quantities.reduce((sum, value) => sum + value, 0);
  const rows = quantities
    .map((qty, index) =>
      qty
        ? '<div class="row"><button data-remove="' +
          index +
          '" title="Remove one ' +
          prints[index][0] +
          ' print">' +
          icon("minus") +
          "</button>" +
          prints[index][0] +
          " × " +
          qty +
          '<button data-add="' +
          index +
          '" title="Add one ' +
          prints[index][0] +
          ' print">' +
          icon("plus") +
          "</button></div>"
        : "",
    )
    .join("");
  for (const shop of document.querySelectorAll(".shop")) {
    shop.style.backgroundImage =
      "linear-gradient(#101b3455,transparent 27%,#061a2544 55%,#060f1b88),url(assets/" +
      file +
      ")";
    shop.innerHTML = `
      <div class="shop-top">
        <b>${icon("mountains")} Vista</b>
        <button class="collection" data-action="next">Collection</button>
        <button class="bag" data-action="cart" title="Shopping bag">${icon("bag")} ${total}</button>
      </div>
      <article>
        <h2>${title}</h2>
        <button class="buy" data-action="buy">Add print · $12.50 ${icon("plus")}</button>
      </article>
      <div class="shop-bottom">
        <span>0${current + 1} / 03</span>
        <button data-action="back" title="Previous print">${icon("arrow")}</button>
        <button data-action="next" title="Next print">${icon("arrow")}</button>
      </div>
      <div class="cart" ${cartOpen ? "" : "hidden"}>
        <div class="row">Shopping bag<button data-action="cart" title="Close bag">${icon("close")}</button></div>
        ${rows || "Your bag is empty."}
        <div class="row">Total <strong>$${(total * 12.5).toFixed(2)}</strong></div>
      </div>`;
  }
}
get("screens").onclick = (event) => {
  const button = event.target.closest(".shop button");
  if (!button) return;
  const { action, add, remove } = button.dataset;
  if (action === "cart") cartOpen = !cartOpen;
  if (action === "buy") {
    quantities[current]++;
    cartOpen = true;
  }
  if (action === "next" || action === "back")
    current =
      (current + (action === "next" ? 1 : -1) + prints.length) % prints.length;
  if (add !== undefined) quantities[add]++;
  if (remove !== undefined) quantities[remove]--;
  renderShop();
};
function loadView(device) {
  const view = device.card.querySelector(".view");
  if (liveMode) return mountScreen(device, view);
  if (!site) {
    view.innerHTML = '<div class="shop"></div>';
    return;
  }
  const frame = document.createElement("iframe");
  frame.title = device.name + " preview";
  frame.width = device.width;
  frame.height = device.height;
  frame.sandbox = "allow-forms allow-scripts allow-same-origin";
  frame.referrerPolicy = "no-referrer";
  frame.src = site;
  view.replaceChildren(frame);
}
function makeCard(device) {
  const card = document.createElement("section");
  card.className = "device " + device.type + " " + device.model;
  card.innerHTML = `<div class="shell"><div class="view"></div><span aria-hidden="true"></span></div>
    <div class="device-head"><button title="Focus ${device.name}"><span>${device.name.replace("Samsung Galaxy", "Samsung")} </span>${icon("focus")}</button>
    <small>${device.system} · ${device.width} × ${device.height}</small></div>`;
  card.querySelector(".device-head button").onclick = () => {
    focused = focused === device ? null : device;
    zoom = 1;
    layout();
  };
  device.card = card;
  loadView(device);
}
let slide;
function mobileDevices() {
  return devices
    .filter((d) => d.selected)
    .sort(
      (a, b) => Number(a.type === "desktop") - Number(b.type === "desktop"),
    );
}
function moveSlide(direction) {
  const items = mobileDevices();
  slide =
    items[(items.indexOf(slide) + direction + items.length) % items.length];
  zoom = 1;
  layout();
}
get("prev").onclick = () => moveSlide(-1);
get("next").onclick = () => moveSlide(1);
let touchStart;
get("scroller").addEventListener(
  "touchstart",
  (e) => {
    touchStart = e.touches.length === 1 ? e.touches[0] : null;
  },
  { passive: true },
);
get("scroller").addEventListener("touchend", (e) => {
  if (!touchStart || get("pager").hidden || zoom > 1) return;
  const dx = e.changedTouches[0].clientX - touchStart.clientX;
  const dy = e.changedTouches[0].clientY - touchStart.clientY;
  if (Math.abs(dx) > Math.max(48, Math.abs(dy) * 1.5))
    moveSlide(dx < 0 ? 1 : -1);
  touchStart = null;
});
function layout() {
  const mobile = innerWidth <= 700;
  const items = mobileDevices();
  if (!items.includes(slide)) slide = items[0];
  get("pager").hidden = !mobile || !!focused || items.length < 2;
  get("position").textContent = items.indexOf(slide) + 1 + " / " + items.length;
  const shown = focused
    ? [focused]
    : mobile
      ? [slide]
      : devices.filter((d) => d.selected);
  const full = get("stage").classList.contains("active");
  const screens = get("screens");
  const space = Math.min(
    document.documentElement.clientWidth * 0.92,
    full || focused ? 1880 : 1560,
  );
  const gap = Math.min(52, innerWidth * 0.032);
  const columns = Math.min(
    shown.length,
    innerWidth < 960 || shown.length === 4 ? 2 : 3,
  );
  const cell = (space - gap * (columns - 1)) / columns;
  const rows = Math.ceil(shown.length / columns);
  const limit = Math.max(
    mobile ? 300 : rows > 1 ? 202 : 350,
    (innerHeight - get("scroller").offsetTop - 118) / rows - 96,
  );
  const footprint = (d) =>
    d.width / d.height + { desktop: 0.34, phone: 0.054, tablet: 0.09 }[d.type];
  const heights = shown.map((d) =>
    Math.floor(
      zoom * Math.min(cell / footprint(d), limit, full || focused ? 950 : 540),
    ),
  );
  const widest = Math.max(...shown.map((d, i) => heights[i] * footprint(d)));
  screens.style.width = Math.max(space, widest) + "px";
  screens.style.columnGap = gap + "px";
  screens.style.gridTemplateColumns =
    "repeat(" +
    Math.min(columns, Math.floor((space + gap + 1) / (widest + gap)) || 1) +
    ",1fr)";
  for (const d of devices) {
    if (!d.card) continue;
    d.card.hidden = !shown.includes(d);
    if (d.card.hidden) continue;
    const h = heights[shown.indexOf(d)];
    const width = Math.round((h * d.width) / d.height);
    d.card.style.width = "100%";
    d.card.querySelector(".shell").style.fontSize = h + "px";
    const button = d.card.querySelector(".device-head button");
    button.title = focused === d ? "Show selected devices" : "Focus " + d.name;
    button.querySelector("svg").outerHTML = icon(
      focused === d ? "close" : "focus",
    );
    const view = d.card.querySelector(".view");
    view.style.width = width + "px";
    view.style.height = h + "px";
    const frame = view.querySelector("iframe");
    if (frame)
      frame.style.transform =
        "scale(" + width / d.width + "," + h / d.height + ")";
  }
  get("zoom").textContent = Math.round(zoom * 100) + "%";
  get("less").disabled = zoom <= 0.5;
  get("more").disabled = zoom >= 2;
}
function updateDevices() {
  focused = null;
  zoom = 1;
  const selected = devices.filter((d) => d.selected).length;
  get("count").textContent = selected;
  get("all").textContent =
    selected === devices.length ? "Reset selection" : "Select all";
  get("all").hidden = liveMode && selected === devices.length;
  for (const d of devices) {
    d.check.checked = d.selected;
    d.check.disabled = d.selected && selected === 1;
    if (!d.selected) {
      d.stopView?.();
      d.card?.remove();
      d.card = null;
    } else if (!d.card) {
      makeCard(d);
      const next = devices.find((other) => other.index > d.index && other.card);
      get("screens").insertBefore(d.card, next?.card ?? null);
    }
  }
  renderShop();
  layout();
}
for (const d of devices) {
  const label = document.createElement("label");
  label.innerHTML = `<input type="checkbox">${icon(d.type)} ${d.name}<small>${d.width} × ${d.height}</small>`;
  d.check = label.querySelector("input");
  d.check.onchange = () => {
    d.selected = d.check.checked;
    updateDevices();
  };
  get("list").append(label);
}
get("all").onclick = () => {
  const reset = devices.every((d) => d.selected);
  devices.forEach((d) => (d.selected = liveMode || !reset || d.index < 6));
  updateDevices();
};
function placePicker() {
  const rect = get("choose").getBoundingClientRect();
  const picker = get("picker");
  picker.style.left = Math.max(8, rect.right - picker.offsetWidth) + "px";
  picker.style.top =
    Math.max(
      8,
      Math.min(rect.bottom + 10, innerHeight - picker.offsetHeight - 8),
    ) + "px";
}
get("picker").ontoggle = placePicker;
function reload() {
  for (const d of devices) if (d.card) loadView(d);
  renderShop();
  layout();
}
const address = get("address");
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
  get("external").href = site;
  get("notice").hidden = false;
  reload();
};
get("reset").onclick = () => {
  site = "";
  address.value = "";
  address.setCustomValidity("");
  get("notice").hidden = true;
  reload();
};
get("reload").onclick = reload;
function scale(factor) {
  zoom = factor;
  layout();
}
get("less").onclick = () => scale(zoom - 0.25);
get("more").onclick = () => scale(zoom + 0.25);
get("zoom").onclick = () => scale(1);
get("guide").onclick = () => get("help").showModal();
get("help").querySelector("button").onclick = () => get("help").close();
get("theme").onclick = () => document.body.classList.toggle("dark");
get("expand").onclick = () => {
  const active = document.body.classList.toggle("focus");
  get("stage").classList.toggle("active", active);
  get("expand").innerHTML = icon(active ? "close" : "expand");
  get("expand").title = active ? "Exit focus mode" : "Focus workspace";
  get("expand").setAttribute("aria-label", get("expand").title);
  scale(1);
};
window.onkeydown = (event) => {
  if (
    event.key !== "Escape" ||
    get("help").open ||
    get("picker").matches(":popover-open")
  )
    return;
  if (focused) {
    focused = null;
    scale(1);
  } else if (document.body.classList.contains("focus")) get("expand").click();
};
window.onresize = () => {
  layout();
  placePicker();
};
if (liveMode) setupViewer();
updateDevices();

const endpoint = get("endpoint");
endpoint.onclick = () => endpoint.select();
let resetCopy;
get("copy").onclick = async () => {
  const label = get("copy").querySelector("span");
  try {
    await navigator.clipboard.writeText(endpoint.value);
    label.textContent = "Copied!";
  } catch {
    endpoint.focus();
    endpoint.select();
    label.textContent = "Copy manually";
  }
  clearTimeout(resetCopy);
  resetCopy = setTimeout(() => (label.textContent = "Copy MCP URL"), 2500);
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
  if (preview) address.focus();
  layout();
};
