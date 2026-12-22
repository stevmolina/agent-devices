// The one box. Every start, every running device and every page goes through it.
// It opens a price first. Only the Start button under that price books.
import { phones, timeLeft } from "./device-flow.js";
import { appNeeds, costFacts, otherFacts } from "./routing-choice.js";
import { understand } from "./words.js";

const starts = { ...phones, linux: "Linux machine", mac: "Mac" };
// Shown first to someone who may watch but not start.
const firstPages = ["history", "linux", "qa", "usage"];
const agentAddress = "https://devices.mcpbox.dev/mcp";
// A second press right after the first one is still the first one.
const settle = 700;
const prices = new Map();
let count = 0;

// flow may be undefined where devices do not exist (demo and local profiles).
// pages: [{ id, name, place, open }]. started and opened get a device id.
export function askBox({ flow, pages, esc, toast, started, opened, changed }) {
  const id = "ask" + ++count;
  const root = document.createElement("div");
  root.className = "box";
  // A click on empty space inside keeps the keyboard in the box.
  root.tabIndex = -1;
  root.innerHTML = `<div data-list><label class="hide" for="${id}">What do you need?</label>
    <input id="${id}" class="askInput" placeholder="What do you need?" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go" maxlength="120">
    <p class="note" role="status" hidden></p><div class="rows"></div></div>
    <div data-price hidden></div><p class="hide" aria-live="polite" data-said></p>`;
  const find = (s) => root.querySelector(s);
  const input = find("input"),
    note = find(".note"),
    rows = find(".rows"),
    listView = find("[data-list]"),
    price = find("[data-price]"),
    said = find("[data-said]");
  let state = flow?.state ?? { phase: "ready", canStart: false, devices: [] };
  let items = [],
    active = 0,
    drawn = "",
    device,
    starting = false,
    asked = 0,
    enterDown = false,
    arm = () => {};

  // What a row costs. Books nothing.
  function rowPrice(os, needs) {
    const android = needs && appNeeds(needs.app, needs.play);
    const key = os + JSON.stringify(android ?? "");
    const known = prices.get(key);
    if (known && Date.now() - known.at < 60000) return known.text;
    if (!state.canStart) return "";
    const entry = { at: Date.now(), text: known?.text ?? "" };
    prices.set(key, entry);
    flow.plan(os, 5, android).then(
      ({ decision }) => {
        entry.text = decision
          ? costFacts(decision).expected
          : "Not available right now";
        drawList();
      },
      () => prices.delete(key),
    );
    return entry.text;
  }
  const startRow = (os, needs) => ({
    id: os,
    name: starts[os],
    side:
      os === "mac"
        ? "On your own account"
        : rowPrice(os, os === "android" ? needs : undefined),
    run: () => openPrice(os, needs),
  });
  const runningRow = (d) => ({
    id: "open-" + d.lease,
    name: d.name,
    label: `Open ${d.name}, running`,
    until: d.until,
    dot: true,
    run: () => opened(d.lease),
  });
  const stopRow = (d) => ({
    id: "stop-" + d.lease,
    name: "Stop " + d.name,
    until: d.until,
    run() {
      flow.stop(d);
      input.value = "";
      drawList();
      opened();
    },
  });
  const pageRow = (p) => ({
    id: "page-" + p.id,
    name: p.name,
    side: p.place === p.name ? "" : p.place,
    run: p.open,
  });

  function choose() {
    const said = understand(input.value);
    const canStart = !!flow && (state.canStart || state.phase === "loading");
    const four = canStart
      ? Object.keys(starts).map((os) => startRow(os))
      : pages.filter((p) => firstPages.includes(p.id)).map(pageRow);
    const running = state.devices;
    const watchOnly =
      flow && !state.canStart && state.phase === "ready"
        ? "Your account can watch devices, not start them."
        : "";
    if (said.empty)
      return [
        [...running.map(runningRow), ...four],
        said.otherTime ? "Devices always run for 5 minutes." : watchOnly,
      ];
    const ofKind = (d) => !said.devices.length || said.devices.includes(d.os);
    if (said.stop) {
      const stoppable = running.filter((d) => d.canStop && ofKind(d));
      return stoppable.length
        ? [stoppable.map(stopRow), ""]
        : [four, "Nothing to stop."];
    }
    const found = [
      ...running
        .filter(
          (d) =>
            said.devices.includes(d.os === "macos" ? "mac" : d.os) ||
            (said.running && ofKind(d)),
        )
        .map(runningRow),
      ...(canStart ? said.devices.map((os) => startRow(os, said.needs)) : []),
      ...pages.filter((p) => said.pages.includes(p.id)).map(pageRow),
    ];
    if (!found.length)
      return [
        [...running.map(runningRow), ...four],
        said.running && !said.unknown.length
          ? "Nothing is running."
          : said.devices.length && watchOnly
            ? watchOnly
            : `No match for “${input.value.trim()}”.${canStart ? " You can start one of these." : ""}`,
      ];
    return [
      found,
      said.unknown.length
        ? `Did not understand “${said.unknown.join(" ")}”.`
        : said.otherTime
          ? "Devices always run for 5 minutes."
          : said.devices.length
            ? watchOnly
            : "",
    ];
  }
  function drawList() {
    const [next, text] = choose();
    if (note.textContent !== text) note.textContent = text;
    note.hidden = !text;
    items = next;
    active = Math.min(active, Math.max(0, items.length - 1));
    const html = items
      .map(
        (r) =>
          `<button type="button" class="row" data-id="${esc(r.id)}" aria-label="${esc(r.label ?? r.name)}" ${r.side ? `aria-description="${esc(r.side)}"` : ""}><span>${r.dot ? '<i class="dot"></i>' : ""}${esc(r.name)}</span><span class="side">${r.until ? `<span data-until="${Number(r.until)}">${timeLeft(r.until)}</span> left` : esc(r.side ?? "")}</span></button>`,
      )
      .join("");
    // The clock text changes by itself, so it does not count as a change.
    const key = html.replace(/>\d+:\d\d</g, "><");
    if (key !== drawn) {
      const focused = rows.contains(document.activeElement)
        ? document.activeElement.dataset.id
        : undefined;
      drawn = key;
      rows.innerHTML = html;
      if (focused)
        (
          [...rows.children].find((b) => b.dataset.id === focused) ?? input
        ).focus();
    }
    mark();
  }
  function mark(speak) {
    for (const [i, b] of [...rows.children].entries())
      b.classList.toggle("active", i === active);
    const row = items[active];
    if (speak && row) {
      said.textContent = [row.label ?? row.name, row.side]
        .filter(Boolean)
        .join(", ");
      rows.children[active].scrollIntoView({ block: "nearest" });
    }
  }
  input.oninput = () => {
    active = 0;
    drawList();
  };
  const indexOf = (target) =>
    [...rows.children].indexOf(target.closest?.(".row"));
  const point = (e) => {
    const i = indexOf(e.target);
    if (i < 0 || i === active) return;
    active = i;
    mark();
  };
  rows.addEventListener("pointermove", point);
  rows.addEventListener("focusin", point);
  rows.onclick = (e) => {
    const i = indexOf(e.target);
    if (i >= 0) items[i].run();
  };

  const facts = (list) =>
    list
      .map(
        (o) =>
          `<li><span>${esc(o.provider)}<small>${esc(o.note)}</small></span><span>${esc(o.expected)}</span></li>`,
      )
      .join("");
  // The price replaces the list inside the same box.
  function openPrice(os, needs = { app: "unsure", play: false }) {
    device = os;
    const name = starts[os];
    price.innerHTML = `<div class="boxHead"><button type="button" class="back" aria-label="Back"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M10 3 5 8l5 5"/></svg></button><h2 tabindex="-1">${name}</h2><span class="side">${os === "mac" ? "" : "5 minutes"}</span></div>
      <div class="cost" aria-live="polite"></div>
      ${
        os === "android"
          ? `<div class="answers"><label class="line"><span>Installing your own app?<small>Answering can cost less.</small></span><select name="app">${[
              ["unsure", "Not sure"],
              ["x86", "Any phone"],
              ["arm", "ARM phones only"],
            ]
              .map(
                ([v, t]) =>
                  `<option value="${v}" ${v === needs.app ? "selected" : ""}>${t}</option>`,
              )
              .join(
                "",
              )}</select></label><label class="line" data-play><span>It needs Google Play</span><input name="play" type="checkbox" ${needs.play ? "checked" : ""}></label></div>`
          : ""
      }
      <details class="others" hidden><summary>Other providers</summary><ul></ul></details>
      <div class="foot"></div>`;
    listView.hidden = true;
    price.hidden = false;
    price.querySelector(".back").onclick = back;
    const answers = price.querySelector(".answers");
    if (answers)
      answers.onchange = () => {
        showPlay();
        quote();
      };
    showPlay();
    price.querySelector("h2").focus({ preventScroll: true });
    changed?.();
    if (os === "mac") return showMac();
    quote();
  }
  const answer = (name) => price.querySelector(`[name=${name}]`);
  function showPlay() {
    const row = price.querySelector("[data-play]");
    if (row)
      row.hidden = answer("app").value === "unsure" && !answer("play").checked;
  }
  function showMac() {
    price.querySelector(".cost").innerHTML =
      "<p>Your agent starts Macs on your own Namespace account.</p>";
    price.querySelector(".foot").innerHTML =
      '<a class="primary" href="#connections">Open Connections</a>';
  }
  function showCost(f) {
    price.querySelector(".cost").innerHTML =
      `<p class="amount"><strong>${esc(f.expected || f.most)}</strong><span>${f.most === "Nothing" ? "Nothing reserved" : esc(f.most) + " reserved"}</span></p><p>${[f.why, ...f.failedOver].map(esc).join("<br>")}</p>`;
    showOthers(f.others);
  }
  function showOthers(others) {
    const details = price.querySelector(".others");
    details.hidden = !others.length;
    details.lastElementChild.innerHTML = facts(others);
  }
  function button(text) {
    const foot = price.querySelector(".foot");
    foot.innerHTML = `<button type="button" class="primary"></button>`;
    foot.firstChild.textContent = text;
    return foot.firstChild;
  }
  async function quote() {
    const mine = ++asked,
      os = device,
      name = starts[os],
      cost = price.querySelector(".cost");
    arm = () => {};
    const phone = Object.hasOwn(phones, os);
    cost.classList.add("waiting");
    if (!cost.children.length)
      cost.innerHTML =
        '<p class="amount"><strong>&nbsp;</strong></p><p>Checking the price…</p>';
    let start;
    if (phone) {
      start = price.querySelector(".foot .primary") ?? button("Start " + name);
      start.textContent = "Start " + name;
      start.disabled = true;
      start.onclick = null;
    }
    try {
      if (!phone) {
        const { decision, offers } = await flow.plan(os);
        if (mine !== asked) return;
        cost.classList.remove("waiting");
        if (!decision) {
          cost.innerHTML = "<p>Nothing can run this right now.</p>";
          showOthers(offers.map(otherFacts));
          return;
        }
        showCost(costFacts(decision));
        const copy = button("Copy address");
        copy.insertAdjacentHTML(
          "beforebegin",
          `<p>Your agent starts this one. Connect it to<br><code>${agentAddress}</code></p>`,
        );
        copy.onclick = async () => {
          try {
            await navigator.clipboard.writeText(agentAddress);
            toast("Address copied");
          } catch {
            toast("Select the address to copy it.");
          }
        };
        return;
      }
      const offer = await flow.quote(
        os,
        os === "android"
          ? appNeeds(answer("app").value, answer("play").checked)
          : undefined,
      );
      if (mine !== asked) return;
      cost.classList.remove("waiting");
      showCost(costFacts(offer.decision, offer.maxCents));
      const shownAt = performance.now();
      // Start wakes up once the price was readable and every Enter is released.
      arm = () => {
        if (mine !== asked || !start.isConnected || enterDown) return;
        const left = settle - (performance.now() - shownAt);
        if (left > 0) return setTimeout(arm, left);
        start.disabled = false;
        if ([root, price.querySelector("h2")].includes(document.activeElement))
          start.focus({ preventScroll: true });
      };
      arm();
      start.onclick = async (e) => {
        if (start.disabled || starting || e.detail > 1) return;
        starting = true;
        start.disabled = true;
        start.textContent = "Starting…";
        said.textContent = "Starting " + name;
        for (const el of price.querySelectorAll(".back, select, input"))
          el.disabled = true;
        try {
          const lease = await flow.launch(offer);
          starting = false;
          reset();
          started(lease, name);
        } catch (error) {
          starting = false;
          // The price may have moved. Ask again before anything is booked.
          toast(error.message);
          if (mine !== asked) return;
          for (const el of price.querySelectorAll(".back, select, input"))
            el.disabled = false;
          price.querySelector("h2").focus({ preventScroll: true });
          quote();
        }
      };
    } catch (error) {
      if (mine !== asked) return;
      cost.classList.remove("waiting");
      cost.innerHTML = `<p role="alert">${esc(error.message)}</p>`;
      showOthers([]);
      button("Try again").onclick = () => {
        price.querySelector(".foot").replaceChildren();
        cost.replaceChildren();
        quote();
      };
    }
  }
  function reset() {
    asked++;
    arm = () => {};
    device = undefined;
    price.hidden = true;
    price.replaceChildren();
    listView.hidden = false;
    input.value = "";
    active = 0;
    drawList();
  }
  // One step back. False when there is nothing left to go back from.
  function back() {
    if (starting) return true;
    if (device) {
      const os = device;
      asked++;
      device = undefined;
      price.hidden = true;
      price.replaceChildren();
      listView.hidden = false;
      drawList();
      active = Math.max(
        0,
        items.findIndex((r) => r.id === os),
      );
      mark();
      if (matchMedia("(pointer: coarse)").matches)
        rows.children[active]?.focus();
      else input.focus();
      changed?.();
      return true;
    }
    if (!input.value) return false;
    input.value = "";
    input.oninput();
    changed?.();
    return true;
  }
  root.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Enter") {
        // A held key repeats. It must never reach a button.
        if (e.repeat || e.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        enterDown = true;
        if (e.target === input) {
          e.preventDefault();
          items[active]?.run();
        }
      } else if (e.key === "Escape") {
        if (back()) {
          e.preventDefault();
          e.stopPropagation();
        }
      } else if (
        ["ArrowDown", "ArrowUp"].includes(e.key) &&
        !device &&
        items.length
      ) {
        e.preventDefault();
        active =
          (active + (e.key === "ArrowDown" ? 1 : -1) + items.length) %
          items.length;
        if (rows.contains(document.activeElement)) input.focus();
        mark(true);
      }
    },
    true,
  );
  const released = (e) => {
    if (e.type === "keyup" && e.key !== "Enter") return;
    enterDown = false;
    arm();
  };
  addEventListener("keyup", released);
  addEventListener("blur", released);
  const clock = setInterval(() => {
    for (const el of rows.querySelectorAll("[data-until]"))
      el.textContent = timeLeft(Number(el.dataset.until));
  }, 1000);
  drawList();

  return {
    root,
    back,
    // Someone is in the middle of something here.
    busy: () => !!device || !!input.value || starting,
    starting: () => starting,
    update(next) {
      state = next;
      if (device && !starting && state.phase === "ready" && !state.canStart)
        back();
      if (!device) drawList();
    },
    focus: () =>
      (device ? price.querySelector("h2") : input).focus({
        preventScroll: true,
      }),
    close() {
      clearInterval(clock);
      removeEventListener("keyup", released);
      removeEventListener("blur", released);
      root.remove();
    },
  };
}
