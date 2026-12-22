import { liveRequest, savedFrame, saveCapture } from "./sync.js";
import {
  appNeeds,
  chosenLine,
  compareHtml,
  confirmHtml,
  whyHtml,
} from "./routing-choice.js";

const phones = { android: "Android phone", ios: "iPhone simulator" };
// Saved Hoy screens from huerta-demo/proof. These never request a lease.
const humboldt = [
  ["ios", "iPhone"],
  ["android", "Android"],
  ["web", "Desktop"],
];
function gallery() {
  return `<section class="humboldt" aria-label="Huerta demo">
  <h2>Huerta · Humboldt</h2>
  <p>Saved screens · Tap to enlarge</p>
  <div>${humboldt.map(([key, label]) => `<button type="button" data-humboldt="${key}" aria-label="Enlarge ${label} screenshot"><img src="assets/humboldt-${key}.png" alt="Hoy en Humboldt"><span>${label}</span></button>`).join("")}</div></section>`;
}
function compareForm() {
  return `<form class="routingForm panel" aria-labelledby="compareTitle">
  <h3 id="compareTitle">Compare providers</h3>
  <p>See the cost before you book. Comparing books nothing.</p>
  <div class="routingFields">
  <label>Device<select name="os"><option value="android">Android</option><option value="ios">iPhone</option><option value="linux">Linux</option></select></label>
  <label>Minutes<input name="minutes" type="number" min="1" max="15" step="1" value="5" required></label>
  <label data-android>Your app<select name="app"><option value="unsure">Not sure</option><option value="x86">No native code, or includes x86_64</option><option value="arm">ARM only</option></select></label>
  </div>
  <label class="routingCheck" data-android><input name="play" type="checkbox">Needs Google Play services</label>
  <button class="outline">Compare</button>
  <div class="routingResult" aria-live="polite"></div>
  </form>`;
}
function picker(enabled) {
  return `<div class="phonePicker">${Object.entries(phones)
    .map(
      ([os, name]) => `
 <div class="panel phoneOption">
 <span aria-hidden="true" class="phoneArt ${os}"></span>
 <div><strong>${name}</strong><p>5 minutes · Review cost before launch</p></div>
 <button class="primary" data-launch="${os}" aria-label="Launch ${name}" ${enabled ? "" : "disabled"}>Launch</button>
 </div>`,
    )
    .join(
      "",
    )}</div>${enabled ? "" : "<p>Booking unavailable for this account.</p>"}`;
}
const cloudMac = (d) => d.os === "macos" && d.kind !== "sandbox";
// The server names free devices. A Linux browser is never called a phone.
const ownDevice = (d) => d.own === true;
function deviceName(d) {
  if (ownDevice(d)) return d.name;
  if (d.os === "android" && d.kind === "container") return "Android container";
  return cloudMac(d) ? "Cloud Mac" : (phones[d.os] ?? d.os + " " + d.kind);
}
function ready(d) {
  return d.watchable && d.state === "ready" && d.until > Date.now();
}
export function sessions(body, ask, esc, toast, selectedTask) {
  const root = document.createElement("div");
  root.className = "studioSessions stack";
  body.prepend(root);
  const watching = new Map();
  let closed = false,
    refresh,
    previous,
    pendingLease,
    working = false;
  // Kept across re-renders, so the form, its result and the open state stay.
  const cloud = document.createElement("details");
  cloud.className = "cloudLaunch";
  cloud.innerHTML = `<summary>Launch a cloud device</summary><div class="stack">${compareForm()}<div data-picker></div></div>`;
  const form = cloud.querySelector("form");
  const output = form.querySelector(".routingResult");
  const compareButton = form.querySelector("button");
  const needs = () =>
    appNeeds(form.elements.app.value, form.elements.play.checked);
  let version = 0,
    comparing = false,
    pickerEnabled;
  form.oninput = () => {
    // An answer for other choices would mislead, so drop it.
    version++;
    output.textContent = "";
    const android = form.elements.os.value === "android";
    for (const field of form.querySelectorAll("[data-android]"))
      field.hidden = !android;
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (comparing) return;
    const asked = ++version;
    const os = form.elements.os.value;
    const android = os === "android" ? needs() : undefined;
    comparing = true;
    compareButton.disabled = true;
    output.textContent = "Comparing…";
    try {
      const data = await liveRequest({
        op: "plan",
        os,
        minutes: Number(form.elements.minutes.value),
        ...(android ? { android } : {}),
      });
      if (asked !== version) return;
      output.innerHTML =
        compareHtml(data, esc) +
        (os === "android" && form.elements.app.value === "unsure"
          ? "<p>Tell us what your app needs to include cheaper Android containers.</p>"
          : "");
    } catch (error) {
      if (asked === version) output.textContent = error.message;
    } finally {
      comparing = false;
      compareButton.disabled = false;
      if (asked !== version && output.textContent === "Comparing…")
        output.textContent = "";
    }
  };
  function disconnect(id) {
    const session = watching.get(id);
    if (!session) return;
    clearTimeout(session.timer);
    clearInterval(session.beat);
    if (session.recorder?.state === "recording") session.recorder.stop();
    watching.delete(id);
    session.pane.remove();
  }
  function disconnectAll() {
    for (const id of watching.keys()) disconnect(id);
  }
  async function showSaved(pane, frame) {
    const note = document.createElement("p");
    note.textContent =
      (cloudMac(frame) ? "Cloud Mac" : (phones[frame.os] ?? frame.os)) +
      " · Last screen · " +
      new Date(frame.created).toLocaleString();
    pane.append(note);
    try {
      const image = await savedFrame(frame.id);
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.getContext("2d").drawImage(image, 0, 0);
      image.close();
      pane.append(canvas);
    } catch {
      note.textContent = "Saved screen unavailable.";
    }
  }
  async function perform(fn) {
    if (working || closed) return;
    working = true;
    try {
      await Promise.allSettled(
        [...watching.values()].map((s) => s.frameRequest),
      );
      await fn();
    } catch (e) {
      toast(e.message);
    } finally {
      working = false;
      if (!closed) await load();
    }
  }
  function watch(pair, lease, pane) {
    const canvas = document.createElement("canvas");
    const session = { pair, lease, canvas, pane };
    watching.set(pair.lease, session);
    const note = document.createElement("p");
    note.textContent = "Connecting…";
    pane.append(canvas, note);
    const ctx = canvas.getContext("2d");
    let pending = false,
      mine = false;
    const tab = crypto.randomUUID();
    const button = document.createElement("button");
    button.className = "outline";
    function grant(on) {
      mine = on;
      button.textContent = mine ? "Resume agent" : "Take control";
      note.textContent = mine
        ? "Agent paused · Click the screen to tap."
        : "Periodic snapshots · Watch only";
      const field = pane.querySelector("form");
      if (field) field.hidden = !mine;
    }
    if (lease.controllable) {
      pane.append(button);
      button.textContent = "Take control";
      button.onclick = () =>
        perform(async () => {
          await liveRequest({ ...pair, tab, op: mine ? "resume" : "take" });
          grant(!mine);
        });
      session.beat = setInterval(async () => {
        if (!mine || document.hidden) return;
        try {
          await liveRequest({ ...pair, tab, op: "beat" });
        } catch {
          grant(false);
          toast("Control expired. Take control again to resume the agent.");
        }
      }, 4000);
    }
    async function frame() {
      if (watching.get(pair.lease) !== session) return;
      if (Date.now() >= lease.until) {
        disconnect(pair.lease);
        previous = undefined;
        await load();
        return;
      }
      if (!pending && !working && !document.hidden) {
        pending = true;
        try {
          session.frameRequest = liveRequest({ ...pair, op: "screen" });
          const image = await createImageBitmap(await session.frameRequest);
          if (
            watching.get(pair.lease) === session &&
            Date.now() < lease.until
          ) {
            if (
              canvas.width !== image.width ||
              canvas.height !== image.height
            ) {
              canvas.width = image.width;
              canvas.height = image.height;
            }
            ctx.drawImage(image, 0, 0);
            grant(mine);
          }
          image.close();
        } catch (e) {
          if (watching.get(pair.lease) === session) {
            note.textContent = "Screen paused. Retrying…";
            session.timer = setTimeout(frame, 10000);
          }
          return;
        } finally {
          pending = false;
        }
      }
      if (watching.get(pair.lease) === session)
        session.timer = setTimeout(frame, 3000);
    }
    if (lease.controllable)
      canvas.onclick = (e) => {
        if (watching.get(pair.lease) !== session) return;
        if (!mine) return;
        const r = canvas.getBoundingClientRect();
        perform(() =>
          liveRequest({
            ...pair,
            tab,
            op: "tap",
            x: Math.floor(((e.clientX - r.left) * canvas.width) / r.width),
            y: Math.floor(((e.clientY - r.top) * canvas.height) / r.height),
          }),
        );
      };
    if (lease.controllable && lease.capabilities.includes("input")) {
      const form = document.createElement("form");
      form.className = "inline";
      form.hidden = true;
      form.innerHTML =
        '<input required maxlength="256" aria-label="Text for focused field" placeholder="Text for focused field" autocomplete="off"><button class="outline">Type</button>';
      form.onsubmit = (e) => {
        e.preventDefault();
        perform(async () => {
          await liveRequest({
            ...pair,
            tab,
            op: "type",
            text: form.firstChild.value,
          });
          form.reset();
        });
      };
      pane.append(form);
    }
    // PR 17 canvas capture also works on providers without native recording.
    if (
      !lease.capabilities.includes("record") &&
      window.MediaRecorder &&
      canvas.captureStream
    ) {
      const button = document.createElement("button");
      button.className = "outline";
      button.textContent = "Record screen";
      pane.append(button);
      button.onclick = () => {
        if (session.recorder) {
          session.recorder.stop();
          return;
        }
        const stream = canvas.captureStream(15);
        const recorder = (session.recorder = new MediaRecorder(stream));
        const chunks = [];
        recorder.ondataavailable = (e) => chunks.push(e.data);
        recorder.onstop = async () => {
          stream.getTracks().forEach((t) => t.stop());
          button.disabled = true;
          try {
            await saveCapture(
              pair,
              new Blob(chunks, { type: recorder.mimeType }),
            );
            if (!closed) await load();
          } catch {
            if (!closed) toast("Recording could not be saved.");
          } finally {
            session.recorder = null;
            button.disabled = false;
            button.textContent = "Record screen";
          }
        };
        recorder.start();
        button.textContent = "Save screen recording";
      };
    }
    frame();
  }
  async function load() {
    if (closed || document.hidden) return;
    try {
      const data = await liveRequest();
      if (closed || previous === JSON.stringify(data)) return;
      previous = JSON.stringify(data);
      const { book, execute } = data;
      const tasks = selectedTask
        ? data.tasks.filter((t) => t.task === selectedTask)
        : data.tasks;
      const clips = selectedTask
        ? data.clips.filter((c) => c.task === selectedTask)
        : data.clips;
      if (selectedTask && !tasks.length && !clips.length) {
        disconnectAll();
        root.innerHTML =
          '<h2>Task unavailable</h2><p>Open a task from your signed-in account.</p><a href="/studio-api/ui/dashboard#live">All live devices</a>';
        return;
      }
      const devices = tasks.flatMap((t) =>
        t.leases.map((l) => ({ ...l, task: t.task, goal: t.goal })),
      );
      const live = devices.filter(
        (d) => execute && ready(d) && d.capabilities.includes("screen"),
      );
      for (const id of watching.keys())
        if (!live.some((d) => d.lease === id)) disconnect(id);
      const focused = document.activeElement;
      const focusedWhy = focused?.closest?.("details[data-why]")?.dataset.why;
      const openWhy = new Set(
        [...root.querySelectorAll("details[data-why][open]")].map(
          (node) => node.dataset.why,
        ),
      );
      root.innerHTML = `${selectedTask ? '<a href="/studio-api/ui/dashboard#live">← All live devices</a>' : ""}
      <h2>${selectedTask ? esc(tasks[0]?.goal || "Task recording") : "Native sessions"}</h2>
      ${data.fixture ? "<p><strong>Local test · No charges</strong> · Sample frames and replay. Taps switch frames. No emulator is running.</p>" : ""}${devices.length ? `<h3>My devices · ${devices.length}</h3>` : selectedTask ? "<p>No active native device for this task.</p>" : gallery()}
     ${devices
       .map((d, i) => {
         const active = ready(d);
         return `<div class="panel row"><div class="deviceInfo"><strong>${esc(ownDevice(d) ? d.name : cloudMac(d) ? "Cloud Mac" : (d.os === "android" ? "Android" : d.os === "ios" ? "iOS" : d.os) + " " + d.kind)}</strong><p>${esc(d.goal)} · ${esc(d.state)}${d.paused ? " · Agent paused" : ""}${d.watchable && execute ? "" : " · Screen unavailable"} · until ${new Date(d.until).toLocaleTimeString()}</p>${d.decision ? `<p>${esc(chosenLine(d.decision))}</p><details class="routingWhy" data-why="${esc(d.lease)}"><summary>Why this provider</summary>${whyHtml(d.decision, esc)}</details>` : ""}</div><div class="inline" data-index="${i}">
       ${execute && active && d.capabilities.includes("record") ? `<button class="outline" data-action="record">${d.recording ? "Save recording" : "Record"}</button>` : ""}
       ${execute ? '<button class="outline danger" data-action="stop">Stop and release</button>' : ""}</div></div>`;
       })
       .join("")}
     <div class="deviceSlot"></div>${devices.length && !selectedTask ? gallery() : ""}
     ${selectedTask ? "" : "<div data-cloud></div>"}
     <h2>Private recordings · ${clips.length}</h2>
     ${clips.map((c, i) => `<div class="row"><span>${esc(tasks.find((t) => t.task === c.task)?.goal || "Recording")} · ${new Date(c.created).toLocaleString()}</span><button class="outline" data-clip="${i}">Replay</button></div>`).join("")}
     ${
       selectedTask
         ? ""
         : `<h2>My tasks · ${tasks.length}</h2>
     ${tasks.map((t) => `<div class="row"><a href="/studio-api/ui/dashboard?task=${encodeURIComponent(t.task)}#live">${esc(t.goal)}</a><span>${t.leases.length ? "Active" : t.next === "done" ? "Complete" : "No active device"} · Revision ${t.revision}</span></div>`).join("") || "<p>Your tasks will appear here.</p>"}`
     }`;
      for (const node of root.querySelectorAll("details[data-why]")) {
        node.open = openWhy.has(node.dataset.why);
        if (node.dataset.why === focusedWhy)
          node.querySelector("summary").focus({ preventScroll: true });
      }
      const enabled = !!(book && execute);
      if (pickerEnabled !== enabled) {
        pickerEnabled = enabled;
        cloud.querySelector("[data-picker]").innerHTML = picker(enabled);
        form.hidden = !enabled;
      }
      root.querySelector("[data-cloud]")?.replaceWith(cloud);
      if (cloud.contains(focused)) focused.focus({ preventScroll: true });
      const slot = root.querySelector(".deviceSlot");
      for (const d of live) {
        let pane = watching.get(d.lease)?.pane;
        if (!pane) {
          pane = document.createElement("section");
          pane.className = "deviceView";
          const title = document.createElement("strong");
          title.textContent = deviceName(d) + " · Periodic snapshots";
          pane.append(title);
          watch({ task: d.task, lease: d.lease }, d, pane);
        }
        slot.append(pane);
        if (d.lease === pendingLease) {
          pendingLease = undefined;
          pane.scrollIntoView({ block: "nearest" });
        }
      }
      for (const frame of selectedTask ? [] : (data.frames ?? [])) {
        const pane = document.createElement("section");
        pane.className = "deviceView saved";
        slot.append(pane);
        showSaved(pane, frame);
      }
      root.onclick = (e) => {
        const btn = e.target.closest("button");
        if (!btn || working) return;
        if (btn.dataset.humboldt) {
          const [key, label] = humboldt.find(
            ([id]) => id === btn.dataset.humboldt,
          );
          return ask(
            "Humboldt · " + label,
            `<img class="humboldtZoom" src="assets/humboldt-${key}.png" alt="Hoy en Humboldt">`,
          );
        }
        if (btn.hasAttribute("data-launch"))
          return perform(async () => {
            const os = btn.dataset.launch;
            const android = os === "android" ? needs() : undefined;
            const choice = { os, ...(android ? { android } : {}) };
            const { quoteId, maxCents, decision } = await liveRequest({
              op: "quote",
              ...choice,
            });
            const key = crypto.randomUUID();
            ask(
              `Launch ${phones[os]}?`,
              confirmHtml(decision, maxCents, 5, esc),
              "Confirm launch",
              async () => {
                try {
                  const result = await liveRequest({
                    op: "launch",
                    ...choice,
                    confirmed: true,
                    key,
                    quoteId,
                    maxCents,
                  });
                  pendingLease = result.lease;
                  cloud.open = false;
                  previous = undefined;
                } finally {
                  await load();
                }
              },
            );
          });
        if (btn.dataset.clip !== undefined) {
          ask(
            "Private recording",
            '<video controls playsinline autoplay style="width:100%;max-height:65vh"></video>',
          );
          const video = document.querySelector("#sheet video");
          video.src = "/studio-api/clips/" + clips[btn.dataset.clip].id;
          document
            .querySelector("#sheet")
            .addEventListener("close", () => video.pause(), { once: true });
          return;
        }
        if (!btn.dataset.action) return;
        const d = devices[btn.parentElement.dataset.index],
          pair = { task: d.task, lease: d.lease };

        perform(async () => {
          if (btn.dataset.action === "record")
            return liveRequest({
              ...pair,
              op: d.recording ? "saveRecording" : "startRecording",
            });
          disconnect(d.lease);
          previous = undefined;
          try {
            if (d.recording)
              await liveRequest({ ...pair, op: "saveRecording" });
          } catch {
            toast("Recording could not be saved. Releasing device.");
          } finally {
            const result = await liveRequest({ ...pair, op: "stop" });
            toast(
              result.releaseNote ??
                (result.state === "released"
                  ? "Device released"
                  : "Cleanup pending. Check again shortly."),
            );
          }
        });
      };
    } catch (e) {
      disconnectAll();
      previous = undefined;
      root.textContent = e.message;
    }
  }
  load();
  refresh = setInterval(() => {
    if (!working && !document.hidden) load();
  }, 12000);
  const wake = () => {
    if (!document.hidden && !working) load();
  };
  document.addEventListener("visibilitychange", wake);
  return () => {
    closed = true;
    clearInterval(refresh);
    document.removeEventListener("visibilitychange", wake);
    disconnectAll();
  };
}
