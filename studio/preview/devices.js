// The Devices page. With nothing running it is the box. With a device running
// the box becomes a line at the top and the screen takes the page.
import { deviceFlow, timeLeft } from "./device-flow.js";
import { costFacts } from "./routing-choice.js";
import { askBox } from "./box.js";
import { playRecording } from "./history.js";

export function whyList(f, esc) {
  return `<p>${[f.why, ...f.failedOver].map(esc).join("<br>")}</p>
  <ul class="facts"><li><span>Expected cost</span><span>${esc(f.expected)}</span></li><li><span>Reserved at most</span><span>${esc(f.most)}</span></li></ul>
  ${f.others.length ? `<h3>Other providers</h3><ul class="facts">${f.others.map((o) => `<li><span>${esc(o.provider)}<small>${esc(o.note)}</small></span><span>${esc(o.expected)}</span></li>`).join("")}</ul>` : ""}`;
}

// share gets { flow, focus, watch } so the box opened from the top line uses
// the same devices. watch(fn) calls fn after every change.
export function devices(body, { ask, esc, toast, task, pages, share }) {
  const root = document.createElement("div");
  root.className = "devices";
  root.innerHTML = `<h1 class="hide">Devices</h1><div data-trouble hidden></div><div class="arrive" hidden><p class="after" hidden></p></div><div class="running"></div><div data-task></div>`;
  body.append(root);
  const find = (s) => root.querySelector(s);
  const arrive = find(".arrive"),
    after = find(".after"),
    trouble = find("[data-trouble]"),
    running = find(".running"),
    extra = find("[data-task]");
  const panes = new Map();
  const watchers = new Set();
  let mode,
    closed = false,
    focusOn,
    slow = false;

  const flow = deviceFlow({
    toast,
    selectedTask: task,
    onChange(state) {
      box.update(state);
      for (const fn of watchers) fn(state);
      settle();
    },
  });
  const show = (lease) => {
    focusOn = lease;
    settle();
  };
  const box = askBox({
    flow,
    pages,
    esc,
    toast,
    started: show,
    opened: show,
    changed: () => settle(),
  });
  arrive.prepend(box.root);

  function wanted({ phase, devices }) {
    if (task) return "watch";
    // Never pull a price or typed words away from someone.
    if (mode === "ask" && box.busy() && phase !== "error") return "ask";
    if (devices.length) return "watch";
    if (phase === "error") return "trouble";
    return phase === "ready" || slow ? "ask" : undefined;
  }
  // The change between box and screen is one short movement.
  function settle() {
    const next = wanted(flow.state);
    if (
      mode &&
      next !== mode &&
      !document.hidden &&
      document.startViewTransition &&
      !matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      const move = document.startViewTransition(draw);
      move.ready.catch(() => {});
      move.finished.catch(() => {});
    } else draw();
  }
  function draw() {
    if (closed) return;
    const { state } = flow;
    const next = wanted(state),
      moved = next !== mode;
    mode = next;
    document.body.classList.toggle("asking", mode === "ask");
    arrive.hidden = mode !== "ask";
    trouble.hidden = state.phase !== "error" || mode === "ask";
    if (state.phase === "error" && !trouble.children.length) {
      trouble.innerHTML = `<div class="trouble" role="alert"><h2>Your devices did not load</h2><p>${esc(state.error)}</p></div><button type="button" class="primary">Try again</button>`;
      trouble.querySelector("button").onclick = () => flow.refresh();
    } else if (state.phase !== "error") trouble.replaceChildren();

    const stopped = [...panes.values()].filter(
      (p) => !state.devices.some((d) => d.lease === p.lease),
    );
    for (const pane of stopped) {
      pane.root.remove();
      panes.delete(pane.lease);
      after.innerHTML = `${esc(pane.name)} stopped. <a href="#history">See its last screen</a>`;
    }
    for (const d of state.devices) {
      const pane = panes.get(d.lease) ?? devicePane(d);
      pane.update(d, state.phase === "error");
    }
    after.hidden = !after.children.length || panes.size > 0;
    running.classList.toggle("several", panes.size > 1);
    running.hidden = mode === "ask";
    if (task) drawTask(state);
    const pane = panes.get(focusOn);
    if (pane && mode === "watch") {
      focusOn = undefined;
      pane.root.focus({ preventScroll: panes.size < 2 });
    } else if (moved && mode === "ask" && idle()) box.focus();
  }
  // A phone would open its keyboard over the rows.
  const idle = () =>
    matchMedia("(hover: hover) and (pointer: fine)").matches &&
    !document.querySelector("dialog[open]") &&
    (document.activeElement === document.body ||
      root.contains(document.activeElement));

  function drawTask({ phase, tasks, clips, devices }) {
    if (phase !== "ready") return;
    extra.innerHTML = `<div class="page"><h2>${esc(tasks[0]?.goal ?? "Task unavailable")}</h2><p>${devices.length ? "" : tasks.length ? "Nothing is running in this task." : "It may be finished or belong to another account."}</p>
      <div class="list">${clips.map((c, i) => `<button type="button" class="row" data-clip="${i}"><span>Play recording</span></button>`).join("")}</div><a href="/studio-api/ui/dashboard#live">All devices</a></div>`;
    extra.onclick = (e) => {
      const i = e.target.closest("[data-clip]")?.dataset.clip;
      if (i !== undefined) playRecording(ask, clips[i]);
    };
  }

  // One pane per device. It is updated, never rebuilt, so typed text stays.
  function devicePane(first) {
    const pane = document.createElement("section");
    pane.className = "device";
    pane.tabIndex = -1;
    pane.setAttribute("aria-label", first.name);
    pane.innerHTML = `<header class="deviceLine"><h2><i class="dot"></i>${esc(first.name)}</h2><span class="left"><span data-left></span></span><span data-cost></span><button type="button" class="stop">Stop</button></header>
    <div class="screen"><p data-note role="status"></p></div>
    <div class="quiet"><button type="button" data-control aria-label="Take control">Take control</button><form hidden><input required maxlength="256" aria-label="Text to type" placeholder="Type on the device" autocomplete="off"><button>Type</button></form><button type="button" data-record></button><button type="button" data-why></button></div>`;
    const get = (s) => pane.querySelector(s);
    const stop = get(".stop"),
      note = get("[data-note]"),
      control = get("[data-control]"),
      record = get("[data-record]"),
      why = get("[data-why]"),
      type = get("form"),
      stage = get(".screen");
    let device = first,
      screen,
      lost = false;
    // The key is shown beside the word, not part of its name.
    const word = (button, text, key) => {
      const html =
        esc(text) + (key ? `<kbd aria-hidden="true">${key}</kbd>` : "");
      if (button.dataset.html === html) return;
      button.dataset.html = html;
      button.innerHTML = html;
      button.setAttribute("aria-label", text);
    };
    function paint() {
      const status = screen?.status;
      const mine = status === "controlling";
      pane.classList.toggle("mine", mine);
      note.textContent = lost
        ? "Lost contact with this device."
        : screen
          ? {
              connecting: "Connecting…",
              watching: device.paused ? "The agent is paused." : "",
              controlling: "You are in control. The agent is paused.",
              paused: "The screen paused. Trying again…",
            }[status]
          : device.ready
            ? "This device has no screen to show."
            : device.state === "cleanup"
              ? "Stopping…"
              : device.state === "Expired"
                ? "Time is up. Stopping…"
                : "Starting…";
      stage.classList.toggle("empty", !screen || status === "connecting");
      control.hidden = !screen?.controllable;
      word(
        control,
        mine ? "Give back control" : "Take control",
        mine ? "" : "T",
      );
      type.hidden = !(mine && screen.canType);
      const saves = device.recording || screen?.capturing;
      record.hidden = lost || !(device.canRecord || screen?.canCapture);
      word(record, saves ? "Save recording" : "Record", mine ? "" : "R");
    }
    control.onclick = () => screen?.toggleControl();
    record.onclick = () =>
      device.canRecord ? flow.toggleRecording(device) : screen?.toggleCapture();
    stop.onclick = async () => {
      stop.disabled = true;
      stop.textContent = "Stopping…";
      await flow.stop(device);
      stop.disabled = false;
      stop.textContent = "Stop";
    };
    why.onclick = () => {
      const f = costFacts(device.decision);
      ask("Why " + f.provider, whyList(f, esc));
    };
    type.onsubmit = async (e) => {
      e.preventDefault();
      if (await screen.type(type.firstChild.value)) type.reset();
    };
    const self = {
      root: pane,
      lease: first.lease,
      name: first.name,
      update(d, error) {
        device = d;
        lost = error;
        get("[data-left]").dataset.until = d.until;
        get("[data-left]").textContent = timeLeft(d.until);
        const f = d.decision && costFacts(d.decision);
        get("[data-cost]").innerHTML = f
          ? `<span>${esc(f.expected)}</span> <span>${esc(f.most)}</span>`
          : "";
        why.hidden = !f;
        if (f) word(why, "Why " + f.provider);
        stop.hidden = !d.canStop;
        const next = error ? undefined : flow.screen(d);
        if (next !== screen) {
          screen = next;
          if (screen) {
            screen.onchange = paint;
            screen.canvas.setAttribute("role", "img");
            screen.canvas.setAttribute("aria-label", d.name + " screen");
            stage.prepend(screen.canvas);
          }
        }
        paint();
      },
      key(k) {
        if (screen?.status === "controlling") return;
        const button = { t: control, r: record }[k];
        if (button && !button.hidden) button.click();
      },
    };
    panes.set(first.lease, self);
    running.append(pane);
    return self;
  }
  // Single keys, only when it is clear which device they mean.
  const keys = (e) => {
    if (
      panes.size !== 1 ||
      mode !== "watch" ||
      e.repeat ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      e.target.closest?.("input, select, textarea, video") ||
      document.querySelector("dialog[open]")
    )
      return;
    [...panes.values()][0].key(e.key.toLowerCase());
  };
  addEventListener("keydown", keys);
  const clock = setInterval(() => {
    for (const node of running.querySelectorAll("[data-until]"))
      node.textContent = timeLeft(Number(node.dataset.until));
  }, 1000);
  const wait = setTimeout(() => {
    slow = true;
    if (!mode) draw();
  }, 700);
  share?.({
    flow,
    asking: () => mode === "ask",
    focus: () => box.focus(),
    show,
    watch(fn) {
      watchers.add(fn);
      return () => watchers.delete(fn);
    },
  });
  return () => {
    closed = true;
    clearInterval(clock);
    clearTimeout(wait);
    removeEventListener("keydown", keys);
    document.body.classList.remove("asking");
    box.close();
    share?.(undefined);
    flow.close();
  };
}
