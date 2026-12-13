import { liveRequest, savedFrame, saveCapture } from "./sync.js";

const phones = { android: "Android emulator", ios: "iPhone simulator" };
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
function ready(d) {
  return (
    ((d.os === "android" && d.kind === "emulator") ||
      (d.os === "ios" && d.kind === "simulator")) &&
    d.state === "ready" &&
    d.until > Date.now()
  );
}
export function sessions(body, ask, esc, toast) {
  const root = document.createElement("div");
  root.className = "studioSessions stack";
  body.prepend(root);
  const watching = new Map();
  let closed = false,
    refresh,
    previous,
    pendingLease,
    working = false;
  function disconnect(id) {
    const session = watching.get(id);
    if (!session) return;
    clearTimeout(session.timer);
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
      phones[frame.os] +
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
    let pending = false;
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
            note.textContent = lease.capabilities.includes("tap")
              ? "Click the screen to tap."
              : "Watch only";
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
    if (lease.capabilities.includes("tap"))
      canvas.onclick = (e) => {
        if (watching.get(pair.lease) !== session) return;
        const r = canvas.getBoundingClientRect();
        perform(() =>
          liveRequest({
            ...pair,
            op: "tap",
            x: Math.floor(((e.clientX - r.left) * canvas.width) / r.width),
            y: Math.floor(((e.clientY - r.top) * canvas.height) / r.height),
          }),
        );
      };
    if (lease.capabilities.includes("input")) {
      const form = document.createElement("form");
      form.className = "inline";
      form.innerHTML =
        '<input required maxlength="256" aria-label="Text for focused field" placeholder="Text for focused field" autocomplete="off"><button class="outline">Type</button>';
      form.onsubmit = (e) => {
        e.preventDefault();
        perform(async () => {
          await liveRequest({
            ...pair,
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
    try {
      const data = await liveRequest();
      if (closed || previous === JSON.stringify(data)) return;
      previous = JSON.stringify(data);
      const { tasks, clips, book, execute } = data;
      const devices = tasks.flatMap((t) =>
        t.leases.map((l) => ({ ...l, task: t.task, goal: t.goal })),
      );
      const live = devices.filter(
        (d) => execute && ready(d) && d.capabilities.includes("screen"),
      );
      for (const id of watching.keys())
        if (!live.some((d) => d.lease === id)) disconnect(id);
      root.innerHTML = `${data.fixture ? "<p><strong>Local test · No charges</strong> · Sample frames and replay. Taps switch frames. No emulator is running.</p>" : ""}${live.length ? "" : gallery()}${picker(book && execute)}<h2>My devices · ${devices.length}</h2>
     ${
       devices
         .map((d, i) => {
           const active = ready(d);
           return `<div class="panel row"><div><strong>${esc(d.os === "android" ? "Android" : d.os === "ios" ? "iOS" : d.os)} ${esc(d.kind)}</strong><p>${esc(d.goal)} · ${esc(d.state)} · until ${new Date(d.until).toLocaleTimeString()}</p></div><div class="inline" data-index="${i}">
       ${execute && active && d.capabilities.includes("record") ? `<button class="outline" data-action="record">${d.recording ? "Save recording" : "Record"}</button>` : ""}
       ${execute ? '<button class="outline danger" data-action="stop">Stop and release</button>' : ""}</div></div>`;
         })
         .join("") || "<p>Launch a device above to see its screen here.</p>"
     }
     <div class="deviceSlot"></div>${live.length ? gallery() : ""}<h2>Private recordings · ${clips.length}</h2>
     ${clips.map((c, i) => `<div class="row"><span>${esc(tasks.find((t) => t.task === c.task)?.goal || "Recording")} · ${new Date(c.created).toLocaleString()}</span><button class="outline" data-clip="${i}">Replay</button></div>`).join("")}
     <h2>My tasks · ${tasks.length}</h2>
     ${tasks.map((t) => `<div class="row"><span>${esc(t.goal)}</span><span>${t.leases.length ? "Active" : t.next === "done" ? "Complete" : "No active device"} · Revision ${t.revision}</span></div>`).join("") || "<p>Your tasks will appear here.</p>"}`;
      const slot = root.querySelector(".deviceSlot");
      for (const d of live) {
        let pane = watching.get(d.lease)?.pane;
        if (!pane) {
          pane = document.createElement("section");
          pane.className = "deviceView";
          const title = document.createElement("strong");
          title.textContent = phones[d.os] + " · Live";
          pane.append(title);
          watch({ task: d.task, lease: d.lease }, d, pane);
        }
        slot.append(pane);
        if (d.lease === pendingLease) {
          pendingLease = undefined;
          pane.scrollIntoView({ block: "nearest" });
        }
      }
      for (const frame of data.frames ?? []) {
        const pane = document.createElement("section");
        pane.className = "deviceView saved";
        slot.append(pane);
        showSaved(pane, frame);
      }
      if (!live.length && !data.frames?.length && clips.length) {
        const pane = document.createElement("section");
        pane.className = "deviceView saved";
        const video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;
        video.preload = "metadata";
        video.onloadedmetadata = () => {
          if (Number.isFinite(video.duration))
            video.currentTime = Math.max(0, video.duration - 0.05);
        };
        video.onerror = () => pane.remove();
        video.src = "/studio-api/clips/" + clips[0].id;
        pane.append(
          "Last recording · " + new Date(clips[0].created).toLocaleString(),
          video,
        );
        slot.append(pane);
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
            const quote = await liveRequest({ op: "quote", os });
            const key = crypto.randomUUID();
            ask(
              `Launch ${phones[os]}?`,
              `<p>5 minutes · Up to $${(quote.maxCents / 100).toFixed(2)} USD reserved. Stop and release when finished.</p>`,
              "Confirm launch",
              async () => {
                try {
                  const result = await liveRequest({
                    op: "launch",
                    os,
                    confirmed: true,
                    key,
                    ...quote,
                  });
                  pendingLease = result.lease;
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
              result.state === "released"
                ? "Device released"
                : "Cleanup pending. Check again shortly.",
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
  return () => {
    closed = true;
    clearInterval(refresh);
    disconnectAll();
  };
}
