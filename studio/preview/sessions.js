import { liveRequest, saveCapture } from "./sync.js";

const phones = { android: "Android emulator", ios: "iPhone simulator" };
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
  let frameRequest,
    closed = false,
    watching,
    timer,
    refresh,
    previous,
    pendingLease,
    working = false;
  function disconnect() {
    clearTimeout(timer);
    if (watching?.recorder?.state === "recording") watching.recorder.stop();
    watching = undefined;
    root.querySelector(".deviceView")?.replaceChildren();
  }
  async function perform(fn) {
    if (working || closed) return;
    working = true;
    try {
      await frameRequest?.catch(() => {});
      await fn();
    } catch (e) {
      toast(e.message);
    } finally {
      working = false;
      if (!closed) await load();
    }
  }
  function watch(pair, lease) {
    disconnect();
    const pane = root.querySelector(".deviceView");
    const canvas = document.createElement("canvas");
    const session = (watching = { pair, lease, canvas });
    const note = document.createElement("p");
    note.textContent = "Connecting…";
    pane.append(canvas, note);
    const ctx = canvas.getContext("2d");
    let pending = false;
    async function frame() {
      if (watching !== session) return;
      if (Date.now() >= lease.until) {
        disconnect();
        return;
      }
      if (!pending && !working && !document.hidden) {
        pending = true;
        try {
          frameRequest = liveRequest({ ...pair, op: "screen" });
          const image = await createImageBitmap(await frameRequest);
          if (watching === session && Date.now() < lease.until) {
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
          if (watching === session) {
            disconnect();
            toast(e.message);
          }
          return;
        } finally {
          pending = false;
        }
      }
      if (watching === session) timer = setTimeout(frame, 1800);
    }
    if (lease.capabilities.includes("tap"))
      canvas.onclick = (e) => {
        if (watching !== session) return;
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
      if (
        watching &&
        !devices.some(
          (d) =>
            d.lease === watching.pair.lease &&
            d.state === "ready" &&
            d.until > Date.now(),
        )
      )
        disconnect();
      const pane =
        root.querySelector(".deviceView") || document.createElement("div");
      pane.className = "deviceView";
      root.innerHTML = `${data.fixture ? "<p><strong>Local test · No charges</strong> · Sample frames and replay. Taps switch frames. No emulator is running.</p>" : ""}${picker(book && execute)}<h2>My devices · ${devices.length}</h2>
     ${
       devices
         .map((d, i) => {
           const active = ready(d);
           return `<div class="panel row"><div><strong>${esc(d.os === "android" ? "Android" : d.os === "ios" ? "iOS" : d.os)} ${esc(d.kind)}</strong><p>${esc(d.goal)} · ${esc(d.state)} · until ${new Date(d.until).toLocaleTimeString()}</p></div><div class="inline" data-index="${i}">
       ${execute && active && d.capabilities.includes("screen") ? '<button class="outline" data-action="watch">Watch</button>' : ""}
       ${execute && active && d.capabilities.includes("record") ? `<button class="outline" data-action="record">${d.recording ? "Save recording" : "Record"}</button>` : ""}
       ${execute ? '<button class="outline danger" data-action="stop">Stop and release</button>' : ""}</div></div>`;
         })
         .join("") || "<p>Launch a device above to see its screen here.</p>"
     }
     <div class="deviceSlot"></div><h2>Private recordings · ${clips.length}</h2>
     ${clips.map((c, i) => `<div class="row"><span>${esc(tasks.find((t) => t.task === c.task)?.goal || "Recording")} · ${new Date(c.created).toLocaleString()}</span><button class="outline" data-clip="${i}">Replay</button></div>`).join("")}
     <h2>My tasks · ${tasks.length}</h2>
     ${tasks.map((t) => `<div class="row"><span>${esc(t.goal)}</span><span>${t.leases.length ? "Active" : t.next === "done" ? "Complete" : "No active device"} · Revision ${t.revision}</span></div>`).join("") || "<p>Your tasks will appear here.</p>"}`;
      root.querySelector(".deviceSlot").replaceWith(pane);
      const launched = devices.find((d) => d.lease === pendingLease);
      if (
        execute &&
        launched &&
        ready(launched) &&
        launched.capabilities.includes("screen")
      ) {
        pendingLease = undefined;
        watch({ task: launched.task, lease: launched.lease }, launched);
        pane.scrollIntoView({ block: "nearest" });
      }
      root.onclick = (e) => {
        const btn = e.target.closest("button");
        if (!btn || working) return;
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
        if (btn.dataset.action === "watch") return watch(pair, d);
        perform(async () => {
          if (btn.dataset.action === "record")
            return liveRequest({
              ...pair,
              op: d.recording ? "saveRecording" : "startRecording",
            });
          if (watching?.pair.lease === d.lease) disconnect();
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
      disconnect();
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
    disconnect();
  };
}
