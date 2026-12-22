// The Devices page. The device is the interface: one stands in the middle, its
// own screen asks before it runs, and the live picture appears in the same
// frame. The other devices wait to the left and right of it.
import { deviceFlow, phones, timeLeft } from "./device-flow.js";
import { deviceShape, fit } from "./device-shape.js";
import { appNeeds, costFacts, otherFacts } from "./routing-choice.js";
import { playRecording } from "./history.js";

const choices = { ...phones, linux: "Linux machine", mac: "Mac" };
const agentAddress = "https://devices.mcpbox.dev/mcp";
const steps = {
  cleanup: "Stopping…",
  Expired: "Time is up. Stopping…",
  ready: "This device has no screen to show.",
};
const about = (price) => (/^\$/.test(price) ? "About " + price : price);
const back =
  '<button type="button" class="back" data-view="main">Back</button>';
const cost = (f) => `${f.expected}, ${f.most.replace(/^U/, "u")}`;
const arrow = (d) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${d}"/></svg>`;
// The server's reason without the price, which stands right above it.
const reason = (f) =>
  [f.why.split(": about ")[0].replace(/\.?$/, "."), f.saving && f.saving + "."]
    .filter(Boolean)
    .join(" ");

export function devices(body, { ask, esc, toast, task }) {
  const root = document.createElement("div");
  root.className = "devices";
  root.innerHTML = `<nav class="where" aria-label="Devices" hidden></nav>
  <p class="sample" hidden>Local test</p>
  <div class="stage"></div>
  <button type="button" class="edge prev" hidden>${arrow("M14 5l-7 7 7 7")}</button>
  <button type="button" class="edge next" hidden>${arrow("M10 5l7 7-7 7")}</button>
  <p class="after" hidden>Stopped. <a href="#history">See its last screen</a></p>
  <section class="rest" aria-label="Also running" hidden></section>
  <section class="bar" aria-label="Running device" hidden>
    <div class="status"><i class="dot"></i><b data-name></b><button type="button" class="link" data-show></button><span><span data-left></span><span data-cost></span></span></div>
    <div class="tools" id="deviceTools"><span class="note" role="status"></span>
      <form hidden><input required maxlength="256" aria-label="Text to type" placeholder="Type on the device" autocomplete="off"><button class="link">Type</button></form>
      <button type="button" class="link" data-control></button>
      <button type="button" class="link" data-record></button>
      <button type="button" class="link" data-why></button></div>
    <button type="button" class="link more" aria-expanded="false" aria-controls="deviceTools">More</button>
    <button type="button" class="primary" data-stop>Stop</button>
  </section>`;
  body.append(root);
  const find = (s) => root.querySelector(s);
  const stage = find(".stage"),
    nav = find(".where"),
    bar = find(".bar"),
    after = find(".after"),
    also = find(".rest"),
    more = find(".more"),
    small = matchMedia("(max-width: 700px)"),
    typing = find("form");

  // One slot per place in the row. A slot keeps its element when the device in
  // it starts or stops, so the device never moves.
  let slots = [],
    now,
    launching,
    moved = false,
    shown,
    fresh;
  // The answer about the person's own app. Nothing is assumed until they give it.
  const app = { runs: "unsure", play: false };
  const appAnswers = {
    unsure: "Not sure",
    x86: "Any phone",
    arm: "ARM phones only",
  };
  const idleKey = (os) => (os === "macos" ? "mac" : os);
  const nameOf = (slot) => slot.device?.name ?? choices[slot.key] ?? "Devices";
  // With one already running, the choice is for one more.
  const label = (slot) =>
    !slot.device && runs().some((s) => idleKey(s.os) === slot.key)
      ? "Another " + nameOf(slot)
      : nameOf(slot);
  const brief = (slot) =>
    label(slot).startsWith("Another") ? "Another" : nameOf(slot).split(" ")[0];
  const current = () => slots.find((s) => s.key === now);
  const runs = () => slots.filter((s) => s.device);
  // The bottom line belongs to the device in the middle, or else to one that is
  // still running and still costs money.
  const barSlot = () => (current()?.device ? current() : runs()[0]);

  function newSlot(key, os) {
    const { element, screen } = deviceShape(os);
    const el = document.createElement("div");
    el.className = "slot";
    el.append(element);
    stage.append(el);
    const slot = { key, os, el, screen, view: "main", asked: 0 };
    screen.onclick = (e) => {
      const view = e.target.closest("[data-view]")?.dataset.view;
      if (view) open(slot, view);
      else if (e.target.closest(".start")) start(slot);
      else if (e.target.closest("[data-again]")) price(slot);
      else if (e.target.closest("[data-copy]"))
        navigator.clipboard.writeText(agentAddress).then(
          () => toast("Address copied"),
          () => toast("Select the address to copy it"),
        );
    };
    screen.onchange = (e) => {
      if (e.target.name === "app") app.runs = e.target.value;
      if (e.target.name === "play") app.play = e.target.checked;
      const play = screen.querySelector("[name=play]");
      if (play) play.disabled = app.runs === "unsure";
      price(slot);
    };
    return slot;
  }

  // What an idle device says on its own screen.
  function draw(slot) {
    const { key, view, screen } = slot;
    if (key === "notice") return;
    const name = choices[key];
    let html;
    if (view === "loading") html = "";
    else if (view === "starting")
      html = `<div class="ask note" role="status"><p>Starting…</p></div>`;
    else if (view === "app")
      html = `<div class="ask">${back}<fieldset><legend>Your app runs on</legend>${Object.entries(
        appAnswers,
      )
        .map(
          ([value, text]) =>
            `<label><input type="radio" name="app" value="${value}" ${app.runs === value ? "checked" : ""}>${text}</label>`,
        )
        .join(
          "",
        )}</fieldset><label><input type="checkbox" name="play" ${app.play ? "checked" : ""} ${app.runs === "unsure" ? "disabled" : ""}>It needs Google Play</label>
        <div class="price" aria-live="polite" data-price></div><button type="button" class="plain" data-view="main">Done</button></div>`;
    else if (view === "why")
      html = `<div class="ask">${back}<h2>Providers</h2><ul data-others></ul>${key === "android" && app.runs === "unsure" ? '<div class="rows"><button type="button" data-view="app">Installing your own app?</button></div>' : ""}</div>`;
    else if (key === "mac")
      html = `<div class="ask wide"><h2>Mac <span>on your own account</span></h2>
        <div class="price"><strong>About $0.06</strong><span>a minute, billed by Namespace</span></div>
        <div class="agent"><p>Your agent starts Macs on your Namespace account. Connect it once.</p><a class="plain" href="#connections">Connect Namespace</a></div></div>`;
    else if (key === "linux")
      html = `<div class="ask wide"><h2>${name} <span>for 5 minutes</span></h2>
        <div class="price" aria-live="polite" data-price></div>
        <div class="rows"><button type="button" data-view="why" hidden>Other providers</button></div>
        <div class="agent"><p>Your agent starts Linux machines. Give it this address.</p><code>${agentAddress}</code><button type="button" class="plain" data-copy>Copy address</button></div></div>`;
    else
      html = `<div class="ask"><h2>${name} <span>for 5 minutes</span></h2>
        <div class="price" aria-live="polite" data-price></div>
        <div class="rows">${key === "android" ? `<button type="button" data-view="app"><span>${app.runs === "unsure" ? "Installing your own app?" : "Your app: " + appAnswers[app.runs]}</span><small>${app.runs === "unsure" ? "Your answer can lower the price" : app.play ? "Needs Google Play" : "Change"}</small></button>` : ""}
        <button type="button" data-view="why" hidden>Other providers</button></div>
        <button type="button" class="start" aria-label="Start ${name}" disabled>Start</button>
        <p class="fine">Stop any time. It ends by itself.</p></div>`;
    screen.innerHTML = html;
    fill(slot);
  }
  // Puts the latest price into whatever step is open, without redrawing it.
  function fill(slot) {
    const { screen, offer } = slot;
    const box = screen.querySelector("[data-price]"),
      start = screen.querySelector(".start"),
      why = screen.querySelector('[data-view="why"]'),
      others = screen.querySelector("[data-others]");
    const f = offer?.decision
      ? costFacts(offer.decision, offer.maxCents)
      : undefined;
    if (box) {
      if (slot.problem)
        box.innerHTML = `<strong>No price yet</strong><p>${esc(slot.problem)}</p><button type="button" class="link" data-again>Try again</button>`;
      else if (!offer)
        box.innerHTML =
          "<strong>&nbsp;</strong><span>Finding the best price…</span>";
      else if (!offer.decision && !offer.quoteId)
        box.innerHTML =
          "<strong>Not available</strong><p>Nothing can run this right now.</p>";
      else {
        const { expected, most } =
          f ?? costFacts(offer.decision, offer.maxCents);
        box.innerHTML = `<strong>${esc(expected || most)}</strong><span>${esc(most)} reserved</span>${f ? `<p>${esc([reason(f), ...f.failedOver].join(" "))}</p>` : ""}`;
      }
    }
    if (start) start.disabled = !offer?.quoteId;
    const list = f?.others ?? (offer?.offers ?? []).map(otherFacts);
    if (why) why.hidden = !list.length;
    if (others)
      others.innerHTML = [
        ...(f
          ? [{ provider: f.provider, expected: f.expected, note: "Chosen" }]
          : []),
        ...list,
      ]
        .map(
          (o) =>
            `<li><b>${esc(o.provider)}</b><span>${esc(about(o.expected))}</span><p>${esc(o.note)}</p></li>`,
        )
        .join("");
  }
  function open(slot, view) {
    const from = slot.view;
    slot.view = view;
    draw(slot);
    const target =
      view === "main"
        ? slot.screen.querySelector(`[data-view="${from}"]`)
        : slot.screen.querySelector(".back");
    target?.focus({ preventScroll: true });
  }
  // Asks for a price. It books nothing.
  async function price(slot) {
    const { key } = slot;
    if (key === "mac" || !Object.hasOwn(choices, key)) return;
    const mine = ++slot.asked;
    slot.offer = slot.problem = undefined;
    fill(slot);
    let offer, problem;
    try {
      offer =
        key === "linux"
          ? await flow.plan(key)
          : await flow.quote(
              key,
              key === "android" ? appNeeds(app.runs, app.play) : undefined,
            );
    } catch (e) {
      problem = e.message;
    }
    if (mine !== slot.asked || slot.device) return;
    slot.offer = offer;
    slot.problem = problem;
    fill(slot);
  }
  async function start(slot) {
    if (launching || !slot.offer?.quoteId) return;
    const { offer } = slot;
    launching = slot;
    slot.view = "starting";
    draw(slot);
    slot.screen.tabIndex = -1;
    slot.screen.focus({ preventScroll: true });
    try {
      await flow.launch(offer);
    } catch (e) {
      // The price may have moved. Ask again before anything is booked.
      toast(e.message);
    } finally {
      launching = undefined;
      if (!slot.device) {
        slot.view = "main";
        draw(slot);
        price(slot);
      }
    }
  }

  // A running device: the live picture in the same frame.
  function watch(slot, device) {
    const begun = !slot.device;
    slot.device = device;
    if (begun) {
      slot.asked++;
      slot.offer = slot.problem = undefined;
      slot.screen.innerHTML =
        '<div class="ask note" role="status"><p></p></div>';
      slot.el.classList.add("running");
    }
    const live = flow.screen(device);
    if (live && slot.live !== live) {
      slot.sizes?.disconnect();
      const { canvas } = live;
      const size = () => fit(canvas, canvas.width, canvas.height);
      slot.sizes = new MutationObserver(size);
      slot.sizes.observe(canvas, { attributeFilter: ["width", "height"] });
      canvas.tabIndex = -1;
      slot.screen.append(canvas);
    }
    slot.live = live;
    const say = () => {
      const pictured = live && live.status !== "connecting";
      const text = slot.screen.querySelector(".note p");
      if (text)
        text.textContent = pictured
          ? live.status === "paused" &&
            !live.canvas.classList.contains("picture")
            ? "Screen paused. Trying again…"
            : ""
          : live
            ? "Connecting…"
            : (steps[device.state] ?? "Starting…");
      slot.el.classList.toggle("mine", live?.status === "controlling");
      if (barSlot() === slot) line();
    };
    if (live) live.onchange = say;
    say();
  }
  function rest(slot, key) {
    slot.sizes?.disconnect();
    slot.device = slot.live = slot.sizes = undefined;
    slot.el.classList.remove("running", "mine");
    Object.assign(slot, { key, view: "main" });
    draw(slot);
  }

  // Every other running device keeps its time, cost and Stop in sight.
  function drawAlso(list) {
    also.hidden = !list.length;
    root.style.setProperty("--rest", list.length * 48 + "px");
    for (const row of [...also.children])
      if (!list.some((s) => s.key === row.dataset.key)) row.remove();
    for (const { key, device: d } of list) {
      let row = [...also.children].find((r) => r.dataset.key === key);
      if (!row) {
        row = document.createElement("div");
        row.dataset.key = key;
        row.innerHTML = `<i class="dot"></i><button type="button" class="link"></button><span></span><button type="button" class="link">Stop</button>`;
        also.append(row);
      }
      const [, show, facts, stop] = row.children;
      show.textContent = d.name;
      show.setAttribute("aria-label", "Show " + d.name);
      show.onclick = () => go(key);
      row.dataset.until = d.until;
      row.dataset.cost = d.decision ? "  " + cost(costFacts(d.decision)) : "";
      facts.textContent = `${timeLeft(d.until)} left${row.dataset.cost}`;
      stop.hidden = !d.canStop;
      stop.setAttribute("aria-label", "Stop " + d.name);
      stop.onclick = () => {
        stop.disabled = true;
        flow.stop(d).finally(() => (stop.disabled = false));
      };
    }
  }

  // The one line at the bottom. It is updated in place, so typed text stays.
  function line() {
    const slot = barSlot();
    drawAlso(runs().filter((s) => s !== slot));
    bar.hidden = !slot;
    root.classList.toggle("hasBar", !!slot);
    if (!slot) return (shown = undefined);
    const { device: d, live } = slot;
    if (shown !== d.lease) {
      shown = d.lease;
      typing.reset();
      expand(false);
      // Show what is possible for a moment, then get out of the way.
      bar.classList.add("fresh");
      clearTimeout(fresh);
      fresh = setTimeout(() => bar.classList.remove("fresh"), 6000);
    }
    const centred = slot.key === now;
    const f = d.decision ? costFacts(d.decision) : undefined;
    const mine = live?.status === "controlling";
    const set = (s, text, on = true) => {
      const node = bar.querySelector(s);
      if (node.textContent !== text) node.textContent = text;
      node.hidden = !on;
      return node;
    };
    // On a phone the tray is folded away, so the line itself says who has control.
    set(
      "[data-name]",
      mine && small.matches ? "You are in control" : d.name,
      centred,
    );
    set("[data-show]", d.name, !centred).setAttribute(
      "aria-label",
      "Show " + d.name,
    );
    set("[data-left]", timeLeft(d.until) + " left");
    set("[data-cost]", f ? cost(f) : "", !!f);
    const note = mine
      ? small.matches
        ? "You are in control. Your agent is paused."
        : "Your agent is paused."
      : live?.status === "paused"
        ? "Screen paused. Trying again…"
        : d.paused
          ? "Your agent is paused."
          : "";
    set(".note", note, centred && !!note);
    bar.classList.toggle("held", !!note && centred);
    bar.classList.toggle("mine", !!mine && centred);
    typing.hidden = !(centred && mine && live.canType);
    set(
      "[data-control]",
      mine ? "Give back control" : "Take control",
      centred && !!live?.controllable,
    );
    const saving = live?.canCapture ? live.capturing : d.recording;
    set(
      "[data-record]",
      saving ? "Save recording" : "Record",
      centred && !!(d.canRecord || live?.canCapture),
    );
    set("[data-why]", "Why " + (f?.provider ?? ""), centred && !!f && !mine);
    more.hidden = !centred;
    const stop = bar.querySelector("[data-stop]");
    stop.hidden = !d.canStop;
    // Beside another device's Start, Stop says what it stops.
    stop.textContent = centred ? "Stop" : "Stop " + d.name;
  }
  function expand(on) {
    bar.classList.toggle("open", on);
    more.setAttribute("aria-expanded", String(on));
    more.textContent = on ? "Less" : "More";
  }
  more.onclick = () => expand(!bar.classList.contains("open"));
  find("[data-stop]").onclick = () => {
    const slot = barSlot();
    if (!slot) return;
    slot.stopped = true;
    flow.stop(slot.device);
  };
  find("[data-show]").onclick = () => go(barSlot()?.key);
  find("[data-control]").onclick = () => {
    barSlot()?.live?.toggleControl();
    // The tray would cover the part of the phone the person is about to tap.
    if (!small.matches) return;
    expand(false);
    more.focus();
  };
  find("[data-record]").onclick = () => {
    const slot = barSlot();
    if (slot?.live?.canCapture) slot.live.toggleCapture();
    else if (slot) flow.toggleRecording(slot.device);
  };
  find("[data-why]").onclick = () => {
    const f = costFacts(barSlot().device.decision);
    ask(
      "Why " + f.provider,
      `<p>${esc([f.why, ...f.failedOver].join(" "))}</p>${f.others.length ? `<ul class="others">${f.others.map((o) => `<li><b>${esc(o.provider)}</b><span>${esc(about(o.expected))}</span><p>${esc(o.note)}</p></li>`).join("")}</ul>` : ""}`,
    );
  };
  typing.onsubmit = async (e) => {
    e.preventDefault();
    const input = typing.querySelector("input");
    if (await barSlot()?.live?.type(input.value)) typing.reset();
  };

  // Puts the current device in the middle and the next one at the edge.
  let edges = [];
  function place(animate, drag = 0) {
    const at = slots.indexOf(current());
    if (at < 0) return;
    const wide = stage.clientWidth,
      gap = wide < 700 ? 12 : 48;
    const width = slots.map((s) => s.el.offsetWidth);
    const x = slots.map(() => 0);
    const step = (a, b) => Math.max(wide / 2, (width[a] + width[b]) / 2 + gap);
    for (let i = at + 1; i < slots.length; i++)
      x[i] = x[i - 1] + step(i, i - 1);
    for (let i = at - 1; i >= 0; i--) x[i] = x[i + 1] - step(i, i + 1);
    slots.forEach((s, i) => {
      s.el.classList.toggle("still", !animate);
      s.el.classList.toggle("now", i === at);
      s.el.classList.toggle("near", Math.abs(i - at) === 1);
      s.el.style.transform = `translate(-50%, -50%) translateX(${Math.round(x[i] + drag)}px)`;
      s.el.inert = i !== at;
      s.el.toggleAttribute("aria-hidden", false);
      if (i !== at) s.el.setAttribute("aria-hidden", "true");
    });
    edges = [slots[at - 1], slots[at + 1]];
    [find(".prev"), find(".next")].forEach((b, i) => {
      b.hidden = !edges[i];
      if (edges[i])
        b.setAttribute(
          "aria-label",
          (i ? "Next: " : "Previous: ") + label(edges[i]),
        );
    });
  }
  // Full names when they fit beside the menu, short ones when they do not.
  function squeeze() {
    nav.classList.remove("short");
    nav.classList.toggle("short", nav.offsetWidth > stage.clientWidth - 300);
    const here = nav.querySelector("[aria-current]");
    if (here) nav.scrollLeft = here.offsetLeft - 60;
  }
  function go(key) {
    if (!slots.some((s) => s.key === key) || key === now) return;
    const held = stage.contains(document.activeElement);
    now = key;
    moved = true;
    after.hidden = true;
    arrive();
    place(true);
    where();
    line();
    if (held)
      nav
        .querySelector('[aria-current="true"]')
        ?.focus({ preventScroll: true });
  }
  // Prices are asked for only when the person looks at that device.
  function arrive() {
    const slot = current();
    if (slot && !slot.device && !slot.offer && !slot.problem && !slot.asked)
      price(slot);
  }
  function where() {
    nav.hidden = slots.length < 2;
    const html = slots
      .map(
        (s) =>
          `<button type="button" data-key="${esc(s.key)}" ${s.key === now ? 'aria-current="true"' : ""} ${s.device ? `class="on" aria-label="${esc(nameOf(s))}, running"` : ""}><span>${esc(label(s))}</span><span class="brief" aria-hidden="true">${esc(brief(s))}</span></button>`,
      )
      .join("");
    if (nav.dataset.html === html) return;
    const focused =
      document.activeElement?.closest?.(".where [data-key]")?.dataset.key;
    nav.dataset.html = html;
    nav.innerHTML = html;
    squeeze();
    if (focused)
      [...nav.children].find((b) => b.dataset.key === focused)?.focus();
  }
  nav.onclick = (e) => go(e.target.closest("[data-key]")?.dataset.key);
  find(".prev").onclick = () => go(edges[0]?.key);
  find(".next").onclick = () => go(edges[1]?.key);
  function keys(e) {
    if (
      e.defaultPrevented ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      !["ArrowLeft", "ArrowRight"].includes(e.key) ||
      e.target.closest?.("input,select,textarea,dialog,#rail") ||
      document.querySelector("dialog[open]") ||
      document.body.classList.contains("menu")
    )
      return;
    e.preventDefault();
    go(edges[e.key === "ArrowLeft" ? 0 : 1]?.key);
  }
  document.addEventListener("keydown", keys);
  let touch;
  stage.addEventListener(
    "touchstart",
    (e) => {
      const slot = current();
      touch =
        e.touches.length === 1 && slot?.live?.status !== "controlling"
          ? { x: e.touches[0].clientX, y: e.touches[0].clientY }
          : undefined;
    },
    { passive: true },
  );
  stage.addEventListener(
    "touchmove",
    (e) => {
      if (!touch) return;
      const x = e.touches[0].clientX - touch.x,
        y = e.touches[0].clientY - touch.y;
      if (!touch.side && Math.abs(y) > 10 && Math.abs(y) > Math.abs(x))
        return (touch = undefined);
      if (Math.abs(x) < 10 && !touch.side) return;
      touch.side = x;
      place(false, edges[x > 0 ? 0 : 1] ? x : x / 4);
    },
    { passive: true },
  );
  function lift() {
    const side = touch?.side ?? 0;
    touch = undefined;
    if (!side) return;
    const next = edges[side > 0 ? 0 : 1];
    if (Math.abs(side) > 50 && next) go(next.key);
    else place(true);
  }
  stage.addEventListener("touchend", lift);
  stage.addEventListener("touchcancel", lift);
  // A tap on a running device brings up what you can do with it.
  stage.addEventListener("click", (e) => {
    const slot = current();
    if (
      slot?.device &&
      slot.el.contains(e.target) &&
      slot.live?.status !== "controlling" &&
      matchMedia("(hover: none)").matches
    )
      expand(!bar.classList.contains("open"));
  });

  // One device that only says something: an error, or that nothing is here.
  function notice(html, alert) {
    for (const s of slots) s.el.remove();
    const slot = newSlot("notice", "android");
    slot.screen.innerHTML = `<div class="ask note" ${alert ? 'role="alert"' : ""}>${html}</div>`;
    slots = [slot];
    now = "notice";
    where();
    place(false);
    line();
    return slot.screen;
  }
  function sync(state) {
    find(".sample").hidden = !state.sample;
    if (state.phase === "error") {
      after.hidden = true;
      notice(
        `<h2>Devices did not load</h2><p>${esc(state.error)}</p><button type="button" class="plain">Try again</button>`,
        true,
      ).querySelector("button").onclick = () => flow.refresh();
      return;
    }
    const idle = !task && state.canStart ? Object.keys(choices) : [];
    if (!state.devices.length && !idle.length) {
      const screen = notice(
        !task
          ? "<h2>Watch only</h2><p>Your account can watch devices, not start them.</p>"
          : !state.tasks.length && !state.clips.length
            ? '<h2>Task unavailable.</h2><a class="plain" href="/studio-api/ui/dashboard#live">All devices</a>'
            : `<h2>No device running</h2><p>This task has no device right now.</p>${state.clips.map((_, i) => `<button type="button" class="plain" data-clip="${i}">Play recording</button>`).join("")}<a class="plain" href="/studio-api/ui/dashboard#live">All devices</a>`,
      );
      screen.onclick = (e) => {
        const i = e.target.closest("[data-clip]")?.dataset.clip;
        if (i !== undefined) playRecording(ask, state.clips[i]);
      };
      return;
    }
    const leases = new Set(state.devices.map((d) => d.lease));
    const known = new Set(slots.map((s) => s.key));
    // The device just started takes over the slot it was started from.
    if (launching && !launching.device) {
      const device = state.devices.find(
        (d) => !known.has(d.lease) && idleKey(d.os) === launching.key,
      );
      if (device) {
        if (now === launching.key) now = device.lease;
        launching.key = device.lease;
      }
    }
    // A stopped device. Go to one that still runs, or turn back into a choice.
    for (const slot of slots.filter((s) => s.device && !leases.has(s.key))) {
      const key = idleKey(slot.os),
        others = runs().filter((s) => leases.has(s.key));
      if (slot.key === now && !others.length && idle.includes(key)) {
        const spare = slots.find((s) => s.key === key);
        spare?.el.remove();
        slots = slots.filter((s) => s !== spare);
        rest(slot, key);
        slot.asked = 0;
        now = key;
        after.hidden = !slot.stopped;
        slot.stopped = false;
      } else {
        if (slot.key === now) now = others[0]?.key;
        slot.sizes?.disconnect();
        slot.el.remove();
        slots = slots.filter((s) => s !== slot);
      }
    }
    const row = [
      ...state.devices.map((d) => ({ key: d.lease, os: d.os, device: d })),
      ...idle.map((key) => ({ key, os: key })),
    ].map(({ key, os, device }) => {
      let slot = slots.find((s) => s.key === key);
      if (!slot) {
        slot = newSlot(key, os);
        if (!device) draw(slot);
      } else if (slot.view === "loading") {
        slot.view = "main";
        draw(slot);
      }
      return { slot, device };
    });
    for (const s of slots) if (!row.some((r) => r.slot === s)) s.el.remove();
    slots = row.map((r) => r.slot);
    // Arriving while something runs lands on it.
    if (!moved || !current())
      now = (!moved && runningFirst(state)) || current()?.key || slots[0].key;
    moved = true;
    for (const { slot, device } of row) if (device) watch(slot, device);
    arrive();
    place(false);
    where();
    line();
  }
  const runningFirst = (state) => state.devices[0]?.lease;

  // The first paint is already the phone, so nothing jumps when data comes.
  slots = [newSlot(task ? "notice" : "android", "android")];
  slots[0].view = "loading";
  now = slots[0].key;
  const flow = deviceFlow({ toast, selectedTask: task, onChange: sync });
  place(false);

  const size = new ResizeObserver(() => {
    place(false);
    squeeze();
  });
  size.observe(stage);
  const clock = setInterval(() => {
    const d = barSlot()?.device;
    if (d) find("[data-left]").textContent = timeLeft(d.until) + " left";
    for (const row of also.children)
      row.children[2].textContent = `${timeLeft(Number(row.dataset.until))} left${row.dataset.cost}`;
  }, 1000);
  return () => {
    clearInterval(clock);
    clearTimeout(fresh);
    size.disconnect();
    document.removeEventListener("keydown", keys);
    for (const s of slots) s.sizes?.disconnect();
    flow.close();
  };
}
