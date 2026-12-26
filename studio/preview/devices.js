// The Devices page. One device is on screen at a time: first its picture and
// price, then, in the same place, its live screen.
// Everything about booking and control lives in device-flow.js.
import { deviceFlow, phones, timeLeft } from "./device-flow.js";
import { appNeeds, costFacts, otherFacts } from "./routing-choice.js";
import {
  playRecording,
  savedScreenAction,
  showSavedScreen,
} from "./history.js";

const kinds = {
  android: { word: "Android", name: phones.android },
  ios: { word: "iPhone", name: phones.ios },
  linux: { word: "Linux", name: "Linux machine" },
  mac: { word: "Mac", name: "Mac" },
};
const agentAddress = "https://devices.mcpbox.dev/mcp";
const pictureOf = (d) =>
  ({ android: "android", ios: "ios", macos: "mac" })[d.os] ?? "linux";
// A phone waits with its 5 minutes on the lock screen, in words, so it is not read as a clock. The real screen
// replaces it once the device runs, so a drawing is never taken for one.
const lock = '<div class="paper"><b>5 min</b></div>';
const stills = {
  android: lock,
  ios: lock,
  linux:
    '<div class="terminal"><span>$ uname</span><span>Linux</span><span>$ <i></i></span></div>',
  mac: '<div class="paper"><div class="window"><i></i><i></i><i></i></div></div>',
};
const twoTone = (dark, grey) => `${dark}. <span>${grey}</span>`;

export function bookingStatus(device, disconnected, now = Date.now()) {
  const stopping = device.state === "cleanup";
  return {
    timer: timeLeft(device.until, now) + " left",
    message: disconnected
      ? stopping
        ? "Still stopping. Reconnect to check release."
        : "Reconnecting. Last known time left."
      : stopping
        ? "Still stopping. Shiply retries automatically."
        : "",
    stopping,
  };
}

export function controlRecovery(device, screen) {
  if (!screen?.controllable) return "";
  if (screen.mine) return "Choose Give back control to resume your agent.";
  return device.paused
    ? "To resume your agent, choose Take control, then Give back control."
    : "";
}

export function devices(body, { ask, esc, toast, task }) {
  const root = document.createElement("div");
  root.className = "devices";
  root.dataset.phase = "loading";
  root.innerHTML = `<p class="wait" role="status">Loading…</p>
  <div class="others" hidden></div>
  <div class="oneview">
    <div class="lead">
      <div data-for="shop"><h1 class="hush">Choose a device</h1>
        <div class="words" role="group" aria-label="Device">${Object.entries(
          kinds,
        )
          .map(
            ([key, { word, name }]) =>
              `<button type="button" data-os="${key}" aria-label="${name}" aria-describedby="from-${key}" aria-pressed="false">${word}<small id="from-${key}">${key === "mac" ? "Your account" : "&nbsp;"}</small></button>`,
          )
          .join("")}</div></div>
      <div data-for="live"><h1 tabindex="-1" data-name></h1><p class="time" data-time></p><p class="booking-status" data-booking-status role="status" hidden></p></div>
      <div data-for="off"><h1 data-off></h1></div>
      <div class="foot">
        <p data-stopped role="status" hidden></p>
        <div class="another" data-for="live"><button type="button" class="link" data-os="android">Another device</button></div>
        <p data-sample hidden>Local test. No charges.</p>
      </div>
    </div>
    <div class="picture"><div class="device"><div class="glass"></div></div></div>
    <div class="side">
      <div data-for="shop"><fieldset data-app hidden>
        <legend>${twoTone("Your app", "Installing one? Say what it runs on.")}</legend>
        ${[
          ["unsure", "Not sure, or no app"],
          ["x86", "Any phone"],
          ["arm", "ARM phones only"],
        ]
          .map(
            ([value, label]) =>
              `<label class="tile"><input type="radio" name="app" value="${value}" ${value === "unsure" ? "checked" : ""}><span>${label}</span><small data-tile="${value}"></small></label>`,
          )
          .join("")}
        <label class="check" data-play><input type="checkbox" name="play"> It needs Google Play</label>
      </fieldset></div>
      <div class="tools" data-for="live">
        <h2 data-status role="status"></h2>
        <form data-type hidden><input required maxlength="256" aria-label="Text to type" placeholder="Type on the device" autocomplete="off"><button class="link">Type</button></form>
        <button type="button" class="link" data-control hidden></button>
        <p class="recovery" data-recovery role="status" hidden></p>
        <button type="button" class="link" data-record hidden></button>
        <button type="button" class="link" data-why hidden></button>
      </div>
      <div class="buy">
        <h2 data-title></h2>
        <div class="money"><div><p class="bartime" data-bartime aria-hidden="true"></p><p class="bar-status" data-bar-status role="status" hidden></p><div aria-live="polite"><p data-expected></p><p data-most></p></div></div><div data-action></div></div>
        <div class="note" data-note></div>
      </div>
    </div>
  </div>
  <div class="taskline" hidden></div>`;
  body.append(root);
  const find = (s) => root.querySelector(s);
  const app = find("[data-app]"),
    note = find("[data-note]"),
    action = find("[data-action]"),
    others = find(".others"),
    device = find(".device");
  const text = (selector, value) => {
    const node = find(selector);
    if (node.textContent !== value) node.textContent = value;
  };

  let os = "android",
    // The running device on screen. undefined while choosing.
    lease,
    opened = false,
    asked = 0,
    facts,
    current;

  // The picture ------------------------------------------------------------
  const sizes = new MutationObserver(() => fit());
  function fit() {
    const canvas = device.querySelector("canvas");
    if (canvas?.hasAttribute("width"))
      device.style.setProperty("--ratio", canvas.width / canvas.height);
    else device.style.removeProperty("--ratio");
  }
  // mode: "still" (its picture), "live" (its screen) or "dark".
  function picture(kind, mode, canvas) {
    const glass = device.firstElementChild;
    if (device.dataset.kind !== kind) {
      device.dataset.kind = kind;
      glass.innerHTML = `<div class="still" aria-hidden="true">${stills[kind]}</div><p></p>`;
      device.classList.remove("swap");
      void device.offsetWidth;
      device.classList.add("swap");
    }
    device.dataset.mode = mode;
    const old = glass.querySelector("canvas");
    if (old !== (canvas ?? null)) {
      old?.remove();
      sizes.disconnect();
      if (canvas) {
        glass.append(canvas);
        sizes.observe(canvas, { attributeFilter: ["width", "height"] });
      }
    }
    fit();
  }
  const caption = (value) => {
    const p = device.querySelector(".glass > p");
    if (p.textContent !== value) p.textContent = value;
  };

  // Choosing ---------------------------------------------------------------
  function why(f) {
    const rows = [
      { provider: f.provider, note: "Chosen", expected: f.expected },
      ...f.others,
    ];
    ask(
      f.provider ? "Why " + esc(f.provider) : "Other options",
      `<p>${esc(f.why)}</p>${f.saving ? `<p>${esc(f.saving)}.</p>` : ""}${f.failedOver.map((x) => `<p>${esc(x)}.</p>`).join("")}<ul class="offers">${rows
        .filter((o) => o.provider)
        .map(
          (o) =>
            `<li><strong>${esc(o.provider)}</strong><span>${esc(o.note)}</span><b>${esc(o.expected)}</b></li>`,
        )
        .join("")}</ul>`,
    );
  }
  function money(expected, most) {
    text("[data-expected]", expected);
    text("[data-most]", most);
  }
  function button(label, name, onclick) {
    action.innerHTML = '<button type="button" class="primary"></button>';
    const b = action.firstChild;
    b.textContent = label;
    if (name) b.setAttribute("aria-label", name);
    b.onclick = onclick;
    return b;
  }
  // The prices are right above, so the short reason leaves them out.
  const short = (reason) => reason.replace(/: .*?(?=\.(?:\s|$))/, "");
  function explain(f, line = "") {
    note.innerHTML = `${line}<p>${esc(short(f.why))}</p><button type="button" class="link">Other options</button>`;
    note.querySelector("button").onclick = () => why(f);
  }
  const answer = () => ({
    app: app.querySelector("[name=app]:checked").value,
    play: app.querySelector("[name=play]").checked,
  });

  // The price under each name, so all four compare at a glance. Books nothing.
  let listed = false;
  function listPrices() {
    if (listed) return;
    listed = true;
    for (const key of ["android", "ios", "linux"])
      flow.plan(key).then(
        ({ decision }) =>
          text(
            "#from-" + key,
            decision ? costFacts(decision).expected : "Not available now",
          ),
        () => {
          listed = false;
        },
      );
  }

  // The price beside each answer. Books nothing.
  let tilesFor;
  async function priceTiles() {
    const { play } = answer();
    if (tilesFor === play) return;
    tilesFor = play;
    for (const value of ["unsure", "x86", "arm"])
      flow.plan("android", 5, appNeeds(value, play)).then(
        ({ decision }) => {
          if (tilesFor === play)
            find(`[data-tile=${value}]`).textContent = decision
              ? costFacts(decision).expected
              : "Unavailable";
        },
        () => {
          if (tilesFor === play) {
            find(`[data-tile=${value}]`).textContent = "";
            tilesFor = undefined;
          }
        },
      );
  }

  async function showPrice() {
    const mine = ++asked;
    const { name } = kinds[os];
    if (flow.state.canStart) listPrices();
    const android =
      os === "android" ? appNeeds(answer().app, answer().play) : undefined;
    app.hidden = os !== "android";
    find("[data-play]").classList.toggle("unused", answer().app === "unsure");
    app.querySelector("[name=play]").disabled = answer().app === "unsure";
    find("[data-title]").innerHTML = twoTone(name, "5 minutes.");
    if (os === "mac") {
      find("[data-title]").innerHTML = twoTone(name, "On your own account.");
      money("About $0.06 a minute", "Namespace bills you");
      action.innerHTML =
        '<a class="primary" href="#connections">Connect Namespace</a>';
      note.innerHTML = "<p>Then your agent can start one.</p>";
      return;
    }
    if (!flow.state.canStart) {
      // The server gives no prices while booking is off.
      app.hidden = true;
      money("You can't start devices right now", "");
      note.innerHTML = "<p>Devices your agent starts still show up here.</p>";
      if (os === "linux") action.replaceChildren();
      else button("Start", "Start " + name).disabled = true;
      return;
    }
    money("Finding the best price…", "");
    note.replaceChildren();
    if (os === "linux") button("Copy address").disabled = true;
    else button("Start", "Start " + name).disabled = true;
    if (os === "android") priceTiles();
    try {
      if (os === "linux") {
        // Studio can price this one. Only an agent can start it.
        const { decision, offers } = await flow.plan(os);
        if (mine !== asked) return;
        if (!decision) return nothing(offers);
        const f = costFacts(decision);
        money(f.expected + " expected", f.most + " reserved");
        button("Copy address", "", async () => {
          try {
            await navigator.clipboard.writeText(agentAddress);
            toast("Address copied");
          } catch {
            toast("Select the address to copy it");
          }
        });
        explain(
          f,
          `<p>Your agent starts this one, from:</p><code>${agentAddress}</code>`,
        );
        return;
      }
      const quote = await flow.quote(os, android);
      if (mine !== asked) return;
      const f = costFacts(quote.decision, quote.maxCents);
      money(
        f.expected ? f.expected + " expected" : f.most,
        f.most + " reserved",
      );
      explain(f);
      const start = button("Start", "Start " + name, () =>
        confirmStart(quote, mine),
      );
      start.disabled = false;
    } catch (e) {
      if (mine !== asked) return;
      const plan = await flow.plan(os, 5, android).catch(() => undefined);
      if (mine !== asked) return;
      if (plan && !plan.decision) return nothing(plan.offers);
      money("No price right now", "");
      note.innerHTML = `<p role="alert">${esc(e.message)}</p>`;
      button("Try again", "", () => showPrice());
    }
  }
  function nothing(offers) {
    money("Not available right now", "");
    button("Check again", "", () => showPrice());
    explain({
      why: "No provider can run this right now.",
      saving: "",
      failedOver: [],
      others: offers.map(otherFacts),
    });
  }
  // The only place that books. Start opens it. Nothing is paid until this
  // second, separate press, so a late tap on Stop can never buy a device.
  function confirmStart(quote, mine) {
    const f = costFacts(quote.decision, quote.maxCents);
    const sheet = document.getElementById("sheet");
    let busy = false,
      failed = false,
      started = false;
    ask(
      `Start ${kinds[os].name}?`,
      `<p class="cost"><b>${esc(f.expected ? f.expected + " expected" : f.most + " reserved")}</b>${f.expected ? `<br>${esc(f.most)} reserved` : ""}</p><p>5 minutes. Stop it when you finish.</p>`,
      "Confirm and start",
      async () => {
        busy = true;
        try {
          // A retry sends the same key, so the server books at most once.
          const next = await flow.launch(quote);
          started = true;
          if (mine !== asked) return;
          if (flow.state.devices.some((d) => d.lease === next)) show(next);
          else choose(os);
        } catch (e) {
          failed = true;
          if (!sheet.open) {
            toast(e.message);
            if (mine === asked) choose(os);
          }
          throw e;
        } finally {
          busy = false;
        }
      },
    );
    sheet.addEventListener(
      "close",
      () => {
        if (started) find("[data-name]").focus({ preventScroll: true });
        // The price may have moved. Ask again before anything is booked.
        else if (failed && !busy && mine === asked) choose(os);
      },
      { once: true },
    );
  }
  function choose(next) {
    os = next;
    lease = undefined;
    current = undefined;
    for (const b of root.querySelectorAll(".words [data-os]"))
      b.setAttribute("aria-pressed", String(b.dataset.os === os));
    draw();
    if (root.dataset.view === "shop") showPrice();
  }
  function show(next) {
    asked++;
    lease = next;
    find("[data-stopped]").hidden = true;
    draw();
  }
  root.addEventListener("click", (e) => {
    const b = e.target.closest("[data-os]");
    if (!b) return;
    find("[data-stopped]").hidden = true;
    const fromLive = root.dataset.view === "live";
    choose(b.dataset.os);
    if (fromLive) {
      window.scrollTo(0, 0);
      find(`.words [data-os=${os}]`).focus({ preventScroll: true });
    }
  });
  app.onchange = () => showPrice();

  // Running ----------------------------------------------------------------
  function stopped(d, saved) {
    const line = find("[data-stopped]");
    const frame =
      saved ??
      flow.state.frames.find((f) => f.task === d.task && f.lease === d.lease);
    line.innerHTML = esc(d.name) + " stopped.";
    if (frame && frame.task === d.task && frame.lease === d.lease) {
      line.innerHTML +=
        "<br>" + savedScreenAction(frame, esc, "See its last screen");
      const link = line.querySelector("button");
      if (link)
        link.onclick = () =>
          showSavedScreen(ask, flow.lastScreen, { ...frame, name: d.name });
    }
    line.hidden = false;
  }
  async function stop(d, b) {
    b.disabled = true;
    if (b.classList.contains("primary")) b.textContent = "Stopping…";
    const result = await flow.stop(d);
    if (result?.state === "released") stopped(d, result.frame);
    b.disabled = false;
    if (b.classList.contains("primary")) b.textContent = "Stop";
  }
  const words = {
    connecting: ["Connecting", "One moment."],
    watching: ["Live", "Refreshes every 3 seconds."],
    controlling: ["You are in control", "Your agent is paused."],
    paused: ["Screen paused", "Trying again."],
  };
  function drawBookingStatus(d, disconnected) {
    const { timer, message, stopping } = bookingStatus(d, disconnected);
    for (const place of ["[data-time]", "[data-bartime]"]) text(place, timer);
    for (const place of ["[data-booking-status]", "[data-bar-status]"]) {
      text(place, message);
      find(place).hidden = !message;
    }
    return stopping;
  }
  function drawReconnect(d) {
    turnTo("live");
    drawOthers([]);
    text("[data-name]", d.name);
    drawBookingStatus(d, true);
    picture(pictureOf(d), "dark");
    device.classList.remove("mine");
    caption("");
    find("[data-title]").replaceChildren();
    text("[data-status]", "Connection lost");
    delete find("[data-status]").dataset.line;
    money("", "");
    note.replaceChildren();
    for (const selector of [
      "[data-control]",
      "[data-recovery]",
      "[data-type]",
      "[data-record]",
      "[data-why]",
    ])
      find(selector).hidden = true;
    if (!action.querySelector("[data-reconnect]")) {
      button("Reconnect", "", async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        await flow.refresh();
        b.disabled = false;
      }).dataset.reconnect = "";
    }
  }
  function drawLive(d) {
    current = d;
    const screen = flow.screen(d);
    facts = d.decision ? costFacts(d.decision) : undefined;
    text("[data-name]", d.name);
    const stopping = drawBookingStatus(d, false);
    picture(pictureOf(d), stopping ? "dark" : "live", screen?.canvas);
    find("[data-title]").replaceChildren();
    money(
      stopping
        ? ""
        : facts
          ? facts.expected + " expected"
          : d.own
            ? "Free"
            : "",
      stopping || !facts ? "" : facts.most + " reserved",
    );
    note.replaceChildren();
    if (d.canStop && !action.querySelector("[data-stop]")) {
      button("Stop", "", (e) => stop(current, e.currentTarget)).dataset.stop =
        "";
    } else if (!d.canStop) action.replaceChildren();

    const control = find("[data-control]"),
      record = find("[data-record]"),
      reason = find("[data-why]"),
      type = find("[data-type]");
    reason.hidden = !facts;
    reason.textContent = facts ? "Why " + facts.provider : "";
    reason.onclick = () => why(facts);
    function update() {
      if (current?.lease !== d.lease) return;
      const mine = !!screen?.mine;
      let [dark, grey] = screen
        ? words[screen.status]
        : ({
            cleanup: ["Still stopping", "Waiting for release confirmation."],
            acquiring: ["Starting", "One moment."],
            ready: [
              "Running",
              d.ready
                ? "This device has no screen."
                : "Its screen is not shown here.",
            ],
          }[d.state] ?? ["Not ready", "Status: " + d.state + "."]);
      if (current.paused && !mine && screen?.status === "watching")
        grey = "Your agent is paused.";
      const status = find("[data-status]"),
        line = twoTone(esc(dark), esc(grey));
      if (status.dataset.line !== line) {
        status.dataset.line = line;
        status.innerHTML = line;
      }
      caption(
        !screen && !stopping
          ? "No screen"
          : screen?.status === "connecting"
            ? "Connecting…"
            : "",
      );
      device.classList.toggle("mine", mine);
      control.hidden = !screen?.controllable;
      control.textContent = mine ? "Give back control" : "Take control";
      const recovery = controlRecovery(current, screen);
      text("[data-recovery]", recovery);
      find("[data-recovery]").hidden = !recovery;
      type.hidden = !(mine && screen.canType);
      record.hidden = !(current.canRecord || screen?.canCapture);
      record.textContent = screen?.saving
        ? "Saving…"
        : current.recording || screen?.capturing
          ? "Save recording"
          : "Record";
      record.disabled = !!screen?.saving;
    }
    control.onclick = () => screen.toggleControl();
    record.onclick = () =>
      current.canRecord
        ? flow.toggleRecording(current)
        : screen.toggleCapture();
    type.onsubmit = async (e) => {
      e.preventDefault();
      if (await screen.type(type.firstChild.value)) type.reset();
    };
    if (screen) screen.onchange = update;
    update();
  }
  // Every other running device keeps its time, cost and Stop in sight.
  function drawOthers(list) {
    others.hidden = !list.length;
    const keep = new Set(list.map((d) => d.lease));
    for (const row of [...others.children])
      if (!keep.has(row.dataset.lease)) row.remove();
    for (const d of list) {
      let row = others.querySelector(`[data-lease="${CSS.escape(d.lease)}"]`);
      if (!row) {
        row = document.createElement("div");
        row.dataset.lease = d.lease;
        row.innerHTML = `<div class="thumb"></div><strong></strong><span data-until></span><span data-cost></span><button type="button" class="link" data-open>Open</button><button type="button" class="link" data-stop>Stop</button>`;
        others.append(row);
      }
      row.querySelector("strong").textContent = d.name;
      row.querySelector("[data-until]").dataset.until = d.until;
      row.querySelector("[data-until]").textContent =
        timeLeft(d.until) + " left";
      row.querySelector("[data-cost]").textContent = [
        d.decision
          ? `${costFacts(d.decision).expected}, ${costFacts(d.decision).most.replace(/^U/, "u")}`
          : d.own
            ? "Free"
            : "",
        d.state === "cleanup"
          ? bookingStatus(d, false).message
          : d.paused
            ? "agent paused"
            : "",
      ]
        .filter(Boolean)
        .join(", ");
      const open = row.querySelector("[data-open]"),
        end = row.querySelector("[data-stop]");
      open.setAttribute("aria-label", "Open " + d.name);
      open.onclick = () => {
        show(d.lease);
        find("[data-name]").focus({ preventScroll: true });
      };
      end.hidden = !d.canStop;
      end.onclick = () => stop(d, end);
      const screen = flow.screen(d);
      const thumb = row.querySelector(".thumb");
      if (screen && screen.canvas.parentNode !== thumb) {
        screen.onchange = undefined;
        thumb.replaceChildren(screen.canvas);
      }
    }
  }

  // One view at a time: shop, live or off ------------------------------------
  // On a phone the page may be scrolled down when the view changes.
  function turnTo(view) {
    const before = root.dataset.view;
    root.dataset.view = view;
    if (before && before !== view) window.scrollTo(0, 0);
  }
  function draw() {
    const state = flow.state;
    if (state.phase === "loading") return;
    root.dataset.phase = state.phase;
    find("[data-sample]").hidden = !state.sample;
    if (state.phase === "error") {
      if (current && current.lease === lease) return drawReconnect(current);
      root.dataset.view = "off";
      drawOthers([]);
      text("[data-off]", "Not connected");
      picture("android", "dark");
      caption("");
      find("[data-title]").innerHTML = twoTone(
        "No answer",
        "Your devices could not be loaded.",
      );
      money("", "");
      note.innerHTML = `<p role="alert">${esc(state.error === "Failed to fetch" ? "Check your connection." : state.error)}</p>`;
      button("Try again", "", async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        await flow.refresh();
        b.disabled = false;
      });
      return;
    }
    const d = state.devices.find((x) => x.lease === lease);
    if (d) {
      turnTo("live");
      drawOthers(state.devices.filter((x) => x !== d));
      drawLive(d);
      return;
    }
    drawOthers(state.devices);
    device.classList.remove("mine");
    if (!task) {
      turnTo("shop");
      picture(os, "still");
      caption("");
      return;
    }
    root.dataset.view = "off";
    picture("android", "dark");
    caption("");
    money("", "");
    action.replaceChildren();
    text("[data-off]", "Nothing running");
    const known = state.tasks.length || state.clips.length;
    find("[data-title]").innerHTML = known
      ? twoTone("This task", "It has no device right now.")
      : twoTone("Task unavailable", "It ended or is not yours.");
    note.replaceChildren();
  }
  function drawTask(state) {
    const line = find(".taskline");
    line.hidden = false;
    line.innerHTML = `<a class="link" href="/studio-api/ui/dashboard#live">All devices</a>${state.clips.map((_, i) => `<button type="button" class="link" data-clip="${i}">Play recording${state.clips.length > 1 ? " " + (i + 1) : ""}</button>`).join("")}`;
    line.innerHTML += state.frames
      .map((f) => savedScreenAction(f, esc, "See last screen of " + f.name))
      .join("");
    line.onclick = (e) => {
      const frame = state.frames.find(
        (f) =>
          f.id === e.target.closest("[data-saved-screen]")?.dataset.savedScreen,
      );
      if (frame) showSavedScreen(ask, flow.lastScreen, frame);
      const i = e.target.closest("[data-clip]")?.dataset.clip;
      if (i !== undefined) playRecording(ask, state.clips[i]);
    };
  }

  let phase, couldStart;
  const flow = deviceFlow({
    toast,
    selectedTask: task,
    onChange(state) {
      const recovered = phase !== "ready" && state.phase === "ready";
      phase = state.phase;
      if (state.phase === "error") {
        // Keep the selected booking through a connection loss unless access changed.
        if (state.error === "Access changed. Reload to check your account.")
          current = undefined;
        if (!current || current.lease !== lease) opened = false;
        // A price that arrives late must not put Start on this screen.
        asked++;
        draw();
        return;
      }
      if (task) drawTask(state);
      if (!opened) {
        opened = true;
        lease = state.devices[0]?.lease;
      }
      const gone =
        lease !== undefined && !state.devices.some((d) => d.lease === lease);
      if (gone) {
        // It was stopped or its time ran out. Show the next one, or the shop.
        const ended = current;
        lease = state.devices[0]?.lease;
        if (!lease && ended) {
          stopped(ended);
          const kind = pictureOf(ended);
          return choose(kind);
        }
      }
      const switched = couldStart !== state.canStart;
      couldStart = state.canStart;
      if (!lease && (recovered || switched || root.dataset.view === undefined))
        return choose(os);
      draw();
    },
  });
  const clock = setInterval(() => {
    if (current && lease)
      for (const place of ["[data-time]", "[data-bartime]"])
        text(place, timeLeft(current.until) + " left");
    for (const node of others.querySelectorAll("[data-until]"))
      node.textContent = timeLeft(Number(node.dataset.until)) + " left";
  }, 1000);
  return () => {
    clearInterval(clock);
    sizes.disconnect();
    flow.close();
  };
}
