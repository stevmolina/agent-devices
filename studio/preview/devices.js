// The Devices page is one price list. A row unfolds in place to show why, the
// price and Start. A running device sits above the list, open, with its screen.
// All booking and control logic lives in device-flow.js.
import { deviceFlow, phones, timeLeft } from "./device-flow.js";
import { appNeeds, costFacts, money, otherFacts } from "./routing-choice.js";
import { playRecording } from "./history.js";

const agentAddress = "https://devices.mcpbox.dev/mcp";
const menu = [
  ...Object.entries(phones),
  ["linux", "Linux machine"],
  ["mac", "Mac"],
];
const about = (decision) => money(decision.expectedCents);

export function devices(body, { ask, esc, toast, task }) {
  const root = document.createElement("div");
  root.className = "devices";
  root.innerHTML = `<h1 class="unseen">Devices</h1>
  <div class="notice" role="status"></div>
  <div class="pinned" role="region" aria-label="Running devices" hidden></div>
  <div data-running></div>
  <div data-message></div>
  <section data-list hidden>
    <div class="caption"><h2>Start a device</h2><p>Approximate price for 5 minutes</p></div>
    <ul class="menu">${menu
      .map(
        ([
          os,
          name,
        ]) => `<li data-os="${os}"><div class="line"><button type="button" aria-expanded="false" aria-controls="fold-${os}" aria-describedby="price-${os}">${name}</button><span class="price" id="price-${os}"></span></div>
    <div class="fold" id="fold-${os}"><div><div class="grid"></div></div></div></li>`,
      )
      .join("")}</ul>
  </section>
  <p class="sample" hidden>Local test. No charges.</p>`;
  body.append(root);
  const find = (s) => root.querySelector(s);
  const running = find("[data-running]"),
    message = find("[data-message]"),
    list = find("[data-list]"),
    notice = find(".notice");
  const rows = new Map(
    menu.map(([os, name]) => {
      const li = find(`[data-os="${os}"]`);
      return [
        os,
        {
          os,
          name,
          li,
          button: li.querySelector("button"),
          price: li.querySelector(".price"),
          panel: li.querySelector(".grid"),
          plan: undefined,
        },
      ];
    }),
  );
  let open,
    asked = 0,
    priced = false;

  // ---- Prices in the list ----
  function setPrice(row, text) {
    if (row.price.textContent === text) return;
    row.price.textContent = text;
    row.price.classList.toggle("words", !/^\$/.test(text));
    if (text)
      row.price.animate?.([{ opacity: 0 }, { opacity: 1 }], {
        duration: 200,
        easing: "ease-out",
      });
  }
  async function loadPrice(row) {
    if (row.os === "mac") return setPrice(row, "On your account");
    try {
      row.plan = await flow.plan(row.os);
      setPrice(row, row.plan.decision ? about(row.plan.decision) : "Not now");
    } catch {
      row.plan = undefined;
      setPrice(row, "No price");
    }
  }
  const loadPrices = () => [...rows.values()].forEach(loadPrice);

  // ---- An open row ----
  // The price stands right beside it, so the reason leaves it out.
  const short = (why) => why.replace(/: about .*?(?=\.(?:\s|$))/, "");
  const whyHtml = (f) =>
    `<p class="why">${esc(short(f.why))}</p>${f.failedOver.map((x) => `<p>${esc(x)}</p>`).join("")}`;
  const moneyHtml = (f) =>
    `<dl class="facts"><div><dt>Expected</dt><dd>${esc(f.expected || "Unknown")}</dd></div><div><dt>Most reserved</dt><dd>${esc(f.most)}</dd></div></dl>`;
  const othersHtml = (others) =>
    `<ul class="others">${others.map((o) => `<li><b>${esc(o.provider)}</b><span>${esc(o.note)}</span><span class="sum">${esc(o.expected)}</span></li>`).join("")}</ul>`;

  // Other providers stay closed until asked for, and stay open while the price
  // changes. No other provider: no button.
  const whyBlock = `<div class="reasons"><div data-why></div>
    <button type="button" class="text" data-more aria-expanded="false" hidden>Other providers</button></div>`;
  const othersBlock = `<div class="wide" data-others hidden></div>`;
  function showOthers(panel, others) {
    const more = panel.querySelector("[data-more]");
    const host = panel.querySelector("[data-others]");
    more.hidden = !others.length;
    host.innerHTML = othersHtml(others);
    const show = (on) => {
      more.setAttribute("aria-expanded", String(on));
      host.hidden = !on || !others.length;
    };
    more.onclick = () => show(host.hidden);
    show(more.getAttribute("aria-expanded") === "true");
  }

  function fillPhone(row) {
    const android = row.os === "android";
    row.panel.innerHTML = `${whyBlock}
    ${
      android
        ? `<fieldset data-app><legend>Installing your own app?</legend>
      <p>Say where it runs. It can cost less.</p>
      <div class="choices">${[
        ["unsure", "Not sure"],
        ["x86", "Any phone"],
        ["arm", "ARM phones only"],
      ]
        .map(
          ([value, text]) =>
            `<label><input type="radio" name="app" value="${value}"${value === "unsure" ? " checked" : ""}><span>${text}</span></label>`,
        )
        .join("")}</div>
      <label class="check" data-play hidden><input type="checkbox" name="play"><span>It needs Google Play</span></label></fieldset>`
        : ""
    }
    <div class="pay"><div data-money aria-live="polite"></div>
      <button type="button" class="primary" data-start disabled>Start ${row.name}</button></div>
    ${othersBlock}`;
    const app = row.panel.querySelector("[data-app]");
    if (app)
      app.onchange = () => {
        row.panel.querySelector("[data-play]").hidden =
          app.querySelector("[name=app]:checked").value === "unsure";
        getQuote(row);
      };
    if (row.plan?.decision) showChoice(row, costFacts(row.plan.decision));
    getQuote(row);
  }
  function showChoice(row, f) {
    const find = (s) => row.panel.querySelector(s);
    const html = { why: whyHtml(f), money: moneyHtml(f) };
    // Unchanged text is left alone, so nothing is announced twice.
    for (const [key, value] of Object.entries(html)) {
      const node = find(`[data-${key}]`);
      if (node.source !== value) node.innerHTML = node.source = value;
    }
    showOthers(row.panel, f.others);
  }
  async function getQuote(row) {
    const mine = ++asked;
    const start = row.panel.querySelector("[data-start]");
    const app = row.panel.querySelector("[data-app]");
    const label = "Start " + row.name;
    start.disabled = true;
    start.onclick = null;
    const android = app
      ? appNeeds(
          app.querySelector("[name=app]:checked").value,
          app.querySelector("[name=play]").checked,
        )
      : undefined;
    try {
      const quote = await flow.quote(row.os, android);
      if (mine !== asked) return;
      const f = costFacts(quote.decision, quote.maxCents);
      showChoice(row, f);
      if (quote.decision) setPrice(row, about(quote.decision));
      start.textContent = label;
      start.disabled = false;
      start.onclick = async () => {
        if (row.starting) return;
        row.starting = true;
        start.disabled = true;
        start.textContent = "Starting…";
        if (app) app.disabled = true;
        try {
          const lease = await flow.launch(quote);
          row.starting = false;
          // Another row may be open by now. Leave it alone.
          if (open !== row) return;
          select();
          arrive(lease);
        } catch (e) {
          row.starting = false;
          if (app) app.disabled = false;
          start.textContent = label;
          // The price may have moved. Ask again before anything is booked.
          toast(e.message);
          if (open === row) getQuote(row);
        }
      };
    } catch (e) {
      if (mine !== asked) return;
      const note = row.panel.querySelector("[data-money]");
      note.innerHTML =
        note.source = `<p class="why" role="alert">${esc(e.message)}</p>`;
      start.textContent = "Try again";
      start.disabled = false;
      start.onclick = () => {
        start.textContent = label;
        getQuote(row);
      };
    }
  }
  function fillLinux(row) {
    const { decision, offers = [] } = row.plan ?? {};
    if (!row.plan) {
      row.panel.innerHTML = `<p class="why">Could not get the price.</p><div class="pay"><button type="button" class="primary">Try again</button></div>`;
      row.panel.querySelector("button").onclick = async () => {
        await loadPrice(row);
        if (open === row) fillLinux(row);
      };
      return;
    }
    const f = costFacts(decision);
    row.panel.innerHTML = decision
      ? `${whyBlock}<div><h3>Your agent starts Linux machines</h3><p>Connect it to this address.</p><code>${agentAddress}</code></div>
      <div class="pay">${moneyHtml(f)}<button type="button" class="primary" data-copy>Copy address</button></div>${othersBlock}`
      : `<p class="why">Nothing can run this right now.</p><div class="wide">${othersHtml(offers.map(otherFacts))}</div>`;
    if (!decision) return;
    row.panel.querySelector("[data-why]").innerHTML = whyHtml(f);
    showOthers(row.panel, f.others);
    row.panel.querySelector("[data-copy]").onclick = async () => {
      try {
        await navigator.clipboard.writeText(agentAddress);
        toast("Address copied");
      } catch {
        toast("Select the address to copy it");
      }
    };
  }
  function fillMac(row) {
    row.panel.innerHTML = `<p class="why">Your agent starts Macs on your own Namespace account.</p>
    <div><h3>Namespace bills you</h3><p>About $0.06 a minute. 15 minutes at most.</p></div>
    <div class="pay"><a class="primary" href="#connections">Connect Namespace</a></div>`;
  }
  function select(os) {
    asked++;
    const before = open;
    open = rows.get(os);
    // A changed app answer does not outlive its open row.
    if (before?.plan?.decision) setPrice(before, about(before.plan.decision));
    list.classList.toggle("choosing", !!open);
    for (const row of rows.values()) {
      row.li.classList.toggle("open", row === open);
      row.button.setAttribute("aria-expanded", String(row === open));
    }
    // A row that is still starting keeps its button as it is.
    if (!open || open.starting) return;
    if (open.os === "linux") fillLinux(open);
    else if (open.os === "mac") fillMac(open);
    else fillPhone(open);
  }
  list.onclick = (e) => {
    const line = e.target.closest(".line");
    if (!line) return;
    const { os } = line.parentElement.dataset;
    notice.textContent = "";
    select(open?.os === os ? undefined : os);
  };
  list.onkeydown = (e) => {
    if (e.key !== "Escape" || !open) return;
    const { button } = open;
    select();
    button.focus();
  };

  // ---- Running devices ----
  const cards = new Map();
  // When a device's Stop is scrolled away, a slim line at the bottom takes over.
  const pinned = find(".pinned");
  const seen = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries)
      target.pin.hidden = isIntersecting;
    pinned.hidden = ![...pinned.children].some((p) => !p.hidden);
  });
  function pinFor(stop) {
    const pin = document.createElement("div");
    pin.hidden = true;
    pin.innerHTML = `<b></b><span data-left></span><span data-cost></span><button type="button" class="stop">Stop</button>`;
    pin.lastChild.onclick = () => stop.click();
    stop.pin = pin;
    pinned.append(pin);
    seen.observe(stop);
    return pin;
  }
  function unpin(card) {
    seen.unobserve(card.stop);
    card.pin.remove();
    pinned.hidden = ![...pinned.children].some((p) => !p.hidden);
  }
  function arrive(lease) {
    const card = cards.get(lease);
    if (!card) return;
    window.scrollTo({ top: 0, behavior: "instant" });
    card.title.focus({ preventScroll: true });
  }
  function createCard(d) {
    const pane = document.createElement("article");
    pane.className = "running";
    pane.setAttribute("aria-label", d.name);
    pane.innerHTML = `<div class="run">
      <h2 tabindex="-1">${esc(d.name)}</h2>
      <p class="clock"><strong role="timer" aria-label="Time left" data-until></strong><span>left</span></p>
      <dl class="facts"></dl>
      <div class="actions"><button type="button" class="stop">Stop</button><p class="state" role="status"></p></div>
      <div class="tools"><button type="button" class="text" data-control hidden></button><button type="button" class="text" data-record hidden></button><button type="button" class="text" data-why aria-expanded="false" hidden></button></div>
      <form class="type" hidden><input required maxlength="256" aria-label="Text to type" placeholder="Type on the device" autocomplete="off"><button class="text">Type</button></form>
      <div class="reason" hidden></div>
    </div><div class="screen"><span></span></div>`;
    const find = (s) => pane.querySelector(s);
    const card = { pane, title: find("h2"), until: d.until };
    const control = find("[data-control]"),
      record = find("[data-record]"),
      why = find("[data-why]"),
      type = find(".type"),
      state = find(".state"),
      stop = find(".stop"),
      stage = find(".screen"),
      reason = find(".reason");
    let device = d,
      screen;
    card.stop = stop;
    card.pin = pinFor(stop);
    card.pin.firstChild.textContent = d.name;
    card.pin.lastChild.setAttribute("aria-label", "Stop " + d.name);
    stop.onclick = async () => {
      stop.disabled = true;
      stop.textContent = "Stopping…";
      const { name, lease } = device;
      await flow.stop(device);
      stop.disabled = false;
      stop.textContent = "Stop";
      if (!cards.has(lease)) stopped(name);
    };
    record.onclick = () =>
      device.canRecord ? flow.toggleRecording(device) : screen?.toggleCapture();
    control.onclick = () => screen?.toggleControl();
    why.onclick = () => {
      reason.hidden = !reason.hidden;
      why.setAttribute("aria-expanded", String(!reason.hidden));
    };
    type.onsubmit = async (e) => {
      e.preventDefault();
      if (await screen?.type(type.firstChild.value)) type.reset();
    };
    function show() {
      const mine = screen?.status === "controlling";
      const text = screen
        ? {
            connecting: "Connecting…",
            watching: device.paused ? "Your agent is paused." : "",
            controlling: "You are in control. Your agent is paused.",
            paused: "Screen paused. Trying again…",
          }[screen.status]
        : device.ready
          ? "This device has no screen to watch."
          : { acquiring: "Starting…", releasing: "Stopping…" }[device.state] ||
            "Status: " + device.state;
      if (state.textContent !== text) state.textContent = text;
      pane.classList.toggle("mine", mine);
      stage.classList.toggle(
        "waiting",
        !screen || screen.status === "connecting",
      );
      stage.firstChild.textContent =
        screen?.status === "connecting" ? "Connecting…" : "";
      control.hidden = !screen?.controllable;
      control.textContent = mine ? "Give back control" : "Take control";
      type.hidden = !(mine && screen.canType);
      record.hidden = !(device.canRecord || screen?.canCapture);
      record.textContent =
        device.recording || screen?.capturing ? "Save recording" : "Record";
    }
    card.update = (next) => {
      device = next;
      card.until = next.until;
      const f = next.decision ? costFacts(next.decision) : undefined;
      const facts = find(".facts");
      const html = f
        ? `<div><dt>Cost</dt><dd>${esc(f.expected)}</dd></div><div><dt>Most reserved</dt><dd>${esc(f.most)}</dd></div>`
        : "";
      if (facts.source !== html) facts.innerHTML = facts.source = html;
      card.pin.querySelector("[data-cost]").textContent = f
        ? `${f.expected}, ${f.most.replace(/^U/, "u")}`
        : "";
      card.stop.hidden = card.pin.lastChild.hidden = !next.canStop;
      why.hidden = !f;
      if (f) {
        why.textContent = "Why " + f.provider;
        const text = whyHtml(f) + (f.others.length ? othersHtml(f.others) : "");
        if (reason.source !== text) reason.innerHTML = reason.source = text;
      }
      screen = flow.screen(next);
      stage.hidden = !screen;
      if (screen) {
        screen.canvas.setAttribute("aria-label", next.name + " screen");
        screen.canvas.setAttribute("role", "img");
        if (screen.canvas.parentElement !== stage) stage.append(screen.canvas);
        screen.onchange = show;
      }
      show();
    };
    return card;
  }
  function stopped(name) {
    notice.innerHTML = task
      ? `${esc(name)} stopped.`
      : `${esc(name)} stopped. <a href="#history">See its last screen</a>`;
    loadPrices();
    const next = cards.size
      ? cards.values().next().value.title
      : rows.get("android").button;
    next.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }
  function tick() {
    for (const { pane, pin, until } of cards.values()) {
      const node = pane.querySelector("[data-until]");
      const text = timeLeft(until);
      if (node.textContent !== text) node.textContent = text;
      pin.querySelector("[data-left]").textContent = text + " left";
    }
  }
  function drawRunning(devices) {
    const sorted = [...devices].sort((a, b) => b.until - a.until);
    for (const [lease, card] of cards)
      if (!sorted.some((d) => d.lease === lease)) {
        unpin(card);
        card.pane.remove();
        cards.delete(lease);
      }
    // Newest first. Elements that are already in place are not moved, so typed
    // text and focus survive a redraw.
    let after = null;
    for (const d of sorted) {
      let card = cards.get(d.lease);
      if (!card) cards.set(d.lease, (card = createCard(d)));
      const place = after ? after.nextSibling : running.firstChild;
      if (card.pane !== place) running.insertBefore(card.pane, place);
      after = card.pane;
      card.update(d);
    }
    running.classList.toggle("several", sorted.length > 1);
    tick();
  }

  const flow = deviceFlow({
    toast,
    selectedTask: task,
    onChange(state) {
      const failed = state.phase === "error";
      root.classList.toggle("busy", state.devices.length > 0 && !failed);
      find(".sample").hidden = !state.sample || failed;
      list.hidden = !!task || failed || !state.canStart;
      if (failed) {
        drawRunning([]);
        message.innerHTML = `<div class="statement" role="alert"><h2>Could not load your devices.</h2><p>${esc(state.error)}</p><button type="button" class="primary">Try again</button></div>`;
        message.querySelector("button").onclick = () => flow.refresh();
        return;
      }
      drawRunning(state.devices);
      message.innerHTML = "";
      if (task) return drawTask(state);
      if (!state.canStart) {
        if (!state.devices.length)
          message.innerHTML = `<div class="statement"><h2>Your account can watch devices, not start them.</h2><p>Running devices show up here.</p></div>`;
        return;
      }
      if (!priced) {
        priced = true;
        loadPrices();
      }
    },
  });
  function drawTask(state) {
    const empty = !state.tasks.length && !state.clips.length;
    const clips = state.clips
      .map(
        (c, i) =>
          `<button type="button" class="text" data-clip="${i}">Play recording</button>`,
      )
      .join("");
    const title = empty
      ? "Task unavailable."
      : state.devices.length
        ? ""
        : (state.tasks[0]?.goal ?? "No device running.");
    message.innerHTML = `<div class="statement">${title ? `<h2>${esc(title)}</h2>` : ""}<div class="tools"><a class="text" href="/studio-api/ui/dashboard#live">All devices</a>${clips}</div></div>`;
    message.onclick = (e) => {
      const i = e.target.closest("[data-clip]")?.dataset.clip;
      if (i !== undefined) playRecording(ask, state.clips[i]);
    };
  }
  const clock = setInterval(tick, 1000);
  return () => {
    clearInterval(clock);
    seen.disconnect();
    flow.close();
  };
}
