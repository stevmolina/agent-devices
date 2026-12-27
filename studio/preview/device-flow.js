// Everything a Studio screen needs to start, watch, control and stop a device.
// It draws nothing except the live canvas, so any layout can sit on top of it.
// Prices, confirmation and access are decided by the server. Views only show them.
import { liveRequest, savedFrame, saveCapture } from "./sync.js";

export const phones = { android: "Android phone", ios: "iPhone simulator" };
const cloudMac = (d) => d.os === "macos" && d.kind !== "sandbox";

export function deviceName(d) {
  // The server names free devices. A Linux browser is never called a phone.
  if (d.own === true) return d.name;
  if (d.os === "android" && d.kind === "container") return "Android container";
  if (cloudMac(d)) return "Cloud Mac";
  return (
    phones[d.os] ??
    { linux: "Linux machine", windows: "Windows machine" }[d.os] ??
    d.os
  );
}
const isReady = (d) =>
  d.watchable && d.state === "ready" && d.until > Date.now();

// "4:07". Counts down to the moment the booking ends by itself.
export function timeLeft(until, now = Date.now()) {
  const seconds = Math.max(0, Math.ceil((until - now) / 1000));
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

// state.phase: "loading", "ready" or "error" (see state.error).
// onChange runs after every change of state, never on an unchanged poll.
export function deviceFlow({ toast, selectedTask, onChange }) {
  let state = {
    phase: "loading",
    canStart: false,
    sample: false,
    devices: [],
    tasks: [],
    clips: [],
    frames: [],
  };
  const screens = new Map();
  let closed = false,
    working = false,
    reading = false,
    latestRead = 0,
    poll,
    previous;

  function set(next) {
    state = next;
    onChange?.(state);
  }
  function disconnect(lease) {
    const screen = screens.get(lease);
    if (!screen) return;
    screens.delete(lease);
    screen.end();
  }
  // One request at a time. A frame in flight finishes before anything else runs.
  async function perform(fn) {
    if (working || closed) return;
    working = true;
    try {
      await Promise.allSettled([...screens.values()].map((s) => s.request()));
      return await fn();
    } catch (e) {
      toast(e.message);
    } finally {
      working = false;
      if (!closed) await refresh();
    }
  }
  async function refresh() {
    if (closed || document.hidden) return;
    clearTimeout(poll);
    const read = ++latestRead;
    reading = true;
    try {
      const data = await liveRequest();
      const text = JSON.stringify(data);
      if (closed || read !== latestRead || previous === text) return;
      previous = text;
      const own = (list) =>
        selectedTask ? list.filter((x) => x.task === selectedTask) : list;
      const tasks = own(data.tasks);
      const devices = tasks.flatMap((t) =>
        t.leases.map((l) => ({
          ...l,
          task: t.task,
          goal: t.goal,
          name: deviceName(l),
          ready: isReady(l),
          canStop: data.execute,
          canWatch:
            data.execute && isReady(l) && l.capabilities.includes("screen"),
          canRecord:
            data.execute && isReady(l) && l.capabilities.includes("record"),
        })),
      );
      for (const lease of screens.keys())
        if (!devices.some((d) => d.lease === lease && d.canWatch))
          disconnect(lease);
      set({
        phase: "ready",
        canStart: !!(data.book && data.execute),
        sample: data.fixture,
        devices,
        tasks,
        clips: own(data.clips).map((c) => ({
          ...c,
          goal: tasks.find((t) => t.task === c.task)?.goal || "Recording",
          url: "/studio-api/clips/" + c.id,
        })),
        frames: own(data.frames ?? []).map((f) => ({
          ...f,
          name: deviceName(f),
        })),
      });
    } catch (e) {
      if (closed || read !== latestRead) return;
      for (const lease of [...screens.keys()]) disconnect(lease);
      previous = undefined;
      set({ ...state, phase: "error", error: e.message });
    } finally {
      if (read === latestRead) {
        reading = false;
        // Wait after a read settles so a timeout leaves time to use Retry.
        if (!closed)
          poll = setTimeout(() => {
            if (!working) refresh();
          }, 12000);
      }
    }
  }

  function openScreen(device) {
    const pair = { task: device.task, lease: device.lease };
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    const tab = crypto.randomUUID();
    const alive = () => screens.get(device.lease) === screen;
    let pending = false,
      mine = false,
      timer,
      beat,
      inFlight,
      recorder;
    const screen = {
      canvas,
      // "connecting", "watching", "controlling" or "paused"
      status: "connecting",
      controllable: device.controllable,
      canType: device.controllable && device.capabilities.includes("input"),
      canCapture:
        !device.capabilities.includes("record") &&
        !!window.MediaRecorder &&
        !!canvas.captureStream,
      capturing: false,
      saving: false,
      onchange: undefined,
      // True while this tab holds control, even if a frame fails.
      get mine() {
        return mine;
      },
      request: () => inFlight,
      toggleControl: () =>
        perform(async () => {
          await liveRequest({ ...pair, tab, op: mine ? "resume" : "take" });
          show(mine ? "watching" : "controlling");
        }),
      type: (text) =>
        perform(async () => {
          await liveRequest({ ...pair, tab, op: "type", text });
          return true;
        }),
      toggleCapture,
      end() {
        clearTimeout(timer);
        clearInterval(beat);
        if (recorder?.state === "recording") recorder.stop();
        canvas.remove();
      },
    };
    function show(status) {
      if (status !== "paused") mine = status === "controlling";
      if (screen.status === status) return;
      screen.status = status;
      screen.onchange?.(screen);
    }
    // Works on providers without their own recording.
    function toggleCapture() {
      if (recorder) {
        if (recorder.state !== "recording") return;
        screen.saving = true;
        recorder.stop();
        return screen.onchange?.(screen);
      }
      const stream = canvas.captureStream(15);
      recorder = new MediaRecorder(stream);
      const chunks = [];
      recorder.ondataavailable = (e) => chunks.push(e.data);
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        try {
          await saveCapture(
            pair,
            new Blob(chunks, { type: recorder.mimeType }),
          );
          if (!closed) await refresh();
        } catch {
          if (!closed) toast("Recording could not be saved.");
        } finally {
          recorder = undefined;
          screen.capturing = false;
          screen.saving = false;
          screen.onchange?.(screen);
        }
      };
      recorder.start();
      screen.capturing = true;
      screen.onchange?.(screen);
    }
    if (device.controllable) {
      beat = setInterval(async () => {
        if (!mine || document.hidden) return;
        try {
          await liveRequest({ ...pair, tab, op: "beat" });
        } catch {
          show("watching");
          toast("Control expired. Take control again to resume the agent.");
        }
      }, 4000);
      canvas.onclick = (e) => {
        if (!alive() || !mine) return;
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
    }
    async function frame() {
      if (!alive()) return;
      if (Date.now() >= device.until) {
        disconnect(device.lease);
        previous = undefined;
        return refresh();
      }
      if (!pending && !working && !document.hidden) {
        pending = true;
        try {
          inFlight = liveRequest({ ...pair, op: "screen" });
          const image = await createImageBitmap(await inFlight);
          if (alive() && Date.now() < device.until) {
            if (
              canvas.width !== image.width ||
              canvas.height !== image.height
            ) {
              canvas.width = image.width;
              canvas.height = image.height;
            }
            ctx.drawImage(image, 0, 0);
            show(mine ? "controlling" : "watching");
          }
          image.close();
        } catch {
          if (alive()) {
            show("paused");
            timer = setTimeout(frame, 10000);
          }
          return;
        } finally {
          pending = false;
        }
      }
      if (alive()) timer = setTimeout(frame, 3000);
    }
    screens.set(device.lease, screen);
    frame();
    return screen;
  }

  const wake = () => {
    if (!working && !reading) refresh();
  };
  document.addEventListener("visibilitychange", wake);
  // After the caller has the returned object, so onChange can use it.
  queueMicrotask(refresh);

  return {
    get state() {
      return state;
    },
    refresh() {
      previous = undefined;
      return refresh();
    },
    // Compares providers. Books nothing. os: android, ios or linux.
    // Resolves to { decision, offers }. decision is null when nothing can run.
    plan: (os, minutes = 5, android) =>
      liveRequest({ op: "plan", os, minutes, ...(android ? { android } : {}) }),
    // The exact price to confirm, for 5 minutes. Books nothing.
    // Resolves to { decision, maxCents, ... }. Pass it to launch unchanged.
    async quote(os, android) {
      const choice = { os, ...(android ? { android } : {}) };
      const quote = await liveRequest({ op: "quote", ...choice });
      // One key per quote, so a second press can never book twice.
      return { ...quote, choice, key: crypto.randomUUID() };
    },
    // Books the quoted device. Call it only from the person's own confirmation.
    async launch({ choice, key, quoteId, maxCents }) {
      try {
        const { lease } = await liveRequest({
          op: "launch",
          ...choice,
          confirmed: true,
          key,
          quoteId,
          maxCents,
        });
        return lease;
      } finally {
        previous = undefined;
        await refresh();
      }
    },
    // The same live screen comes back for the same device, so a view can
    // redraw and put screen.canvas in its new place. undefined if not watchable.
    screen(device) {
      return device.canWatch
        ? (screens.get(device.lease) ?? openScreen(device))
        : undefined;
    },
    toggleRecording: (d) =>
      perform(() =>
        liveRequest({
          task: d.task,
          lease: d.lease,
          op: d.recording ? "saveRecording" : "startRecording",
        }),
      ),
    // Saves a running recording first, then stops the device and its cost.
    stop: (d) =>
      perform(async () => {
        const pair = { task: d.task, lease: d.lease };
        disconnect(d.lease);
        previous = undefined;
        try {
          if (d.recording) await liveRequest({ ...pair, op: "saveRecording" });
        } catch {
          toast("Recording could not be saved. Stopping the device.");
        }
        const result = await liveRequest({ ...pair, op: "stop" });
        toast(
          result.releaseNote ??
            (result.state === "released"
              ? "Device stopped"
              : "Still stopping. Check again shortly."),
        );
        return result;
      }),
    // Draws the last screen of a stopped device onto a new canvas.
    async lastScreen(frame) {
      const image = await savedFrame(frame.id);
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.getContext("2d").drawImage(image, 0, 0);
      image.close();
      return canvas;
    },
    close() {
      closed = true;
      clearTimeout(poll);
      document.removeEventListener("visibilitychange", wake);
      for (const lease of [...screens.keys()]) disconnect(lease);
    },
  };
}
