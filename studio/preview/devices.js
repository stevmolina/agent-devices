// The Devices page: choose, see the price, confirm, watch, stop.
// A plain reference on top of device-flow.js.
import { deviceFlow, phones, timeLeft } from "./device-flow.js";
import { appNeeds, costFacts, otherFacts } from "./routing-choice.js";
import { playRecording } from "./history.js";

export function devices(body, { ask, esc, toast, task }) {
  const root = document.createElement("div");
  root.className = "devices";
  root.innerHTML = `<div data-running></div><div data-recordings></div><section data-choose hidden>
  <h2>What do you need?</h2>
  <div class="inline">${[...Object.entries(phones), ["linux", "Linux machine"], ["mac", "Mac"]].map(([os, name]) => `<button type="button" class="outline" data-os="${os}" aria-pressed="false">${name}</button>`).join("")}</div>
  <details data-app hidden><summary>Installing your own app?</summary>
  <label>Your app runs on<select name="app"><option value="unsure">Not sure</option><option value="x86">Any phone</option><option value="arm">ARM phones only</option></select></label>
  <label><input name="play" type="checkbox"> It needs Google Play</label></details>
  <div data-price aria-live="polite"></div></section>`;
  body.append(root);
  const find = (s) => root.querySelector(s);
  const running = find("[data-running]"),
    price = find("[data-price]"),
    choose = find("[data-choose]"),
    app = find("[data-app]");
  let os,
    asked = 0;
  const facts = (f) =>
    `<p>${esc(f.why)}</p><details><summary>Compare</summary><ul>${f.others.map((o) => `<li>${esc(o.provider)} · ${esc(o.expected)} · ${esc(o.note)}</li>`).join("") || "<li>No other options</li>"}</ul></details>`;

  async function showPrice() {
    const mine = ++asked;
    const phone = Object.hasOwn(phones, os);
    app.hidden = os !== "android";
    price.textContent = "";
    if (os === "mac") {
      price.innerHTML =
        '<p>Your agent starts Macs on your own Namespace account.</p><a href="#connections">Connect Namespace</a>';
      return;
    }
    const android =
      os === "android"
        ? appNeeds(find("[name=app]").value, find("[name=play]").checked)
        : undefined;
    price.textContent = "Finding the best price…";
    try {
      if (!phone) {
        // Linux can be priced here. Only an agent can start it.
        const { decision, offers } = await flow.plan(os);
        if (mine !== asked) return;
        price.innerHTML = decision
          ? `<p>${esc(costFacts(decision).expected)} for 5 minutes with ${esc(costFacts(decision).provider)}</p>${facts(costFacts(decision))}<p>Your agent starts Linux machines. Connect it with this address:</p><code>https://devices.mcpbox.dev/mcp</code>`
          : `<p>Nothing can run this right now.</p><ul>${offers
              .map(otherFacts)
              .map((o) => `<li>${esc(o.provider)} · ${esc(o.note)}</li>`)
              .join("")}</ul>`;
        return;
      }
      const quote = await flow.quote(os, android);
      if (mine !== asked) return;
      const f = costFacts(quote.decision, quote.maxCents);
      price.innerHTML = `<h3>${phones[os]} · 5 minutes</h3><p><strong>${esc(f.expected || f.most)}</strong> expected · ${esc(f.most)} reserved</p>${facts(f)}<button class="primary">Start ${phones[os]}</button>`;
      const start = price.querySelector(".primary");
      start.onclick = async () => {
        start.disabled = true;
        start.textContent = "Starting…";
        try {
          await flow.launch(quote);
          select();
        } catch (e) {
          // The price may have moved. Ask again before anything is booked.
          toast(e.message);
          if (mine === asked) showPrice();
        }
      };
    } catch (e) {
      if (mine === asked) price.textContent = e.message;
    }
  }
  function select(next) {
    os = next;
    for (const b of root.querySelectorAll("[data-os]"))
      b.setAttribute("aria-pressed", String(b.dataset.os === os));
    if (os) showPrice();
    else {
      asked++;
      price.textContent = "";
      app.hidden = true;
    }
  }
  choose.onclick = (e) => {
    const b = e.target.closest("[data-os]");
    if (b) select(b.dataset.os);
  };
  app.onchange = () => showPrice();

  function card(d) {
    const pane = document.createElement("section");
    pane.className = "deviceView";
    const f = d.decision ? costFacts(d.decision) : undefined;
    pane.innerHTML = `<h2>${esc(d.name)}</h2><p><span data-until="${d.until}">${timeLeft(d.until)}</span> left${f ? ` · ${esc(f.expected)}` : ""}${d.paused ? " · Agent paused" : ""}</p>
    <button class="primary" data-stop>Stop</button>
    ${d.canRecord ? `<button class="outline" data-record>${d.recording ? "Save recording" : "Record"}</button>` : ""}
    ${f ? `<details><summary>Why ${esc(f.provider)}</summary>${facts(f)}</details>` : ""}`;
    pane.querySelector("[data-stop]").onclick = () => flow.stop(d);
    const record = pane.querySelector("[data-record]");
    if (record) record.onclick = () => flow.toggleRecording(d);
    const screen = flow.screen(d);
    if (!screen) {
      pane.append(
        d.ready ? "This device has no screen." : `Status: ${d.state}`,
      );
      return pane;
    }
    const note = document.createElement("p");
    const control = document.createElement("button");
    control.className = "outline";
    control.onclick = () => screen.toggleControl();
    const capture = document.createElement("button");
    capture.className = "outline";
    capture.onclick = () => screen.toggleCapture();
    const type = document.createElement("form");
    type.innerHTML =
      '<input required maxlength="256" aria-label="Text to type" placeholder="Type on the device" autocomplete="off"><button class="outline">Type</button>';
    type.onsubmit = async (e) => {
      e.preventDefault();
      if (await screen.type(type.firstChild.value)) type.reset();
    };
    screen.onchange = () => {
      const mine = screen.status === "controlling";
      note.textContent = {
        connecting: "Connecting…",
        watching: "Watching. The screen refreshes every 3 seconds.",
        controlling: "You are in control. Your agent is paused.",
        paused: "Screen paused. Trying again…",
      }[screen.status];
      control.textContent = mine ? "Give back control" : "Take control";
      control.hidden = !screen.controllable;
      type.hidden = !(mine && screen.canType);
      capture.hidden = !screen.canCapture;
      capture.textContent = screen.capturing ? "Save recording" : "Record";
    };
    screen.onchange();
    pane.append(screen.canvas, note, control, capture, type);
    return pane;
  }
  const flow = deviceFlow({
    toast,
    selectedTask: task,
    onChange(state) {
      choose.hidden = !!task || state.phase === "error" || !state.canStart;
      if (state.phase === "error") {
        running.innerHTML = `<p role="alert">${esc(state.error)}</p><button class="outline">Try again</button>`;
        running.querySelector("button").onclick = () => flow.refresh();
        return;
      }
      running.replaceChildren(...state.devices.map(card));
      if (!state.devices.length && !state.canStart)
        running.textContent = "Your account can watch devices, not start them.";
      if (!task) return;
      if (!state.tasks.length && !state.clips.length)
        running.textContent = "Task unavailable.";
      const list = find("[data-recordings]");
      list.innerHTML = `<a href="/studio-api/ui/dashboard#live">All devices</a>${state.clips.map((c, i) => `<button class="outline" data-clip="${i}">Play recording</button>`).join("")}`;
      list.onclick = (e) => {
        const i = e.target.closest("[data-clip]")?.dataset.clip;
        if (i !== undefined) playRecording(ask, state.clips[i]);
      };
    },
  });
  const clock = setInterval(() => {
    for (const node of root.querySelectorAll("[data-until]"))
      node.textContent = timeLeft(Number(node.dataset.until));
  }, 1000);
  return () => {
    clearInterval(clock);
    flow.close();
  };
}
