export function interactiveSlots() {
  return (
    document
      .querySelector('meta[name="interactive"]')
      ?.content.split(",")
      .filter(Boolean) || []
  );
}
export function remoteScreen(device, view, viewKey) {
  device.stopView?.();
  const card = device.card,
    label = card.querySelector("small");
  card.querySelector(".device-head button span").textContent =
    device.model === "mac" ? "Mac " : "Android ";
  const controls = document.createElement("div");
  controls.className = "remote-tools";
  controls.innerHTML =
    "<button hidden>Take control</button><button disabled>Record</button><button hidden>Replay</button><button>Disconnect</button>";
  card.append(controls);
  const [take, record, replay, leave] = controls.children;
  const canvas = document.createElement("canvas");
  canvas.tabIndex = 0;
  canvas.className = "screen-image";
  const context = canvas.getContext("2d");
  const state = document.createElement("div");
  state.className = "screen-state";
  state.textContent = "Connecting…";
  view.replaceChildren(state);
  let session,
    epoch,
    pc,
    dc,
    video,
    beat,
    expiry,
    stale,
    paused = false,
    active = true,
    rec,
    url,
    description,
    ready = false,
    queue = Promise.resolve();
  async function post(op, args = {}) {
    const response = await fetch("/remote", {
      method: "POST",
      headers: {
        "x-view-key": viewKey || "",
        "content-type": "application/json",
      },
      body: JSON.stringify({ slot: device.model, session, op, ...args }),
      keepalive: op === "close",
      signal: AbortSignal.timeout(16000),
    });
    if (!response.ok)
      throw Error(response.status === 409 ? "Busy" : "Disconnected");
    return response.json();
  }
  function stop(reason = "Disconnected") {
    if (!active) return;
    active = false;
    epoch = null;
    clearInterval(beat);
    clearTimeout(expiry);
    clearTimeout(stale);
    if (rec?.state === "recording") rec.stop();
    pc?.close();
    if (video) video.srcObject = null;
    if (session) post("close").catch(() => {});
    state.textContent = label.textContent = reason;
    view.replaceChildren(state);
    take.hidden = true;
    record.disabled = true;
    leave.textContent = "Reconnect";
    leave.onclick = () => location.reload();
    window.removeEventListener("pagehide", end);
  }
  const end = () => stop();
  device.stopView = end;
  window.addEventListener("pagehide", end);
  leave.onclick = end;
  function update(held) {
    label.textContent =
      description +
      " · " +
      (epoch
        ? "You control"
        : held
          ? "Watching"
          : paused
            ? "Agent paused"
            : "Agent active");
    take.disabled = !ready || !!(held && !epoch);
    take.textContent = epoch ? "Resume agent" : "Take control";
    canvas.style.touchAction = epoch ? "none" : "auto";
    canvas.style.cursor = epoch ? "crosshair" : "default";
  }
  take.onclick = async () => {
    take.disabled = true;
    try {
      if (epoch) {
        await post("resume", { epoch });
        paused = false;
        epoch = null;
      } else {
        epoch = (await post("take")).epoch;
        canvas.focus();
      }
      update(!!epoch);
    } catch (e) {
      if (e.message !== "Busy") stop();
      else label.textContent = "Busy · Try again";
    }
  };
  function send(action) {
    const grant = epoch;
    if (!grant) return;
    queue = queue
      .then(async () => {
        if (!active || grant !== epoch) return;
        const ticket = crypto.randomUUID();
        dc?.send(ticket);
        await post("input", { epoch: grant, ticket, action });
      })
      .catch(() => stop("Input failed"));
  }
  function point(e) {
    const r = canvas.getBoundingClientRect(),
      scale = Math.min(r.width / canvas.width, r.height / canvas.height);
    const x = Math.floor(
      canvas.width / 2 + (e.clientX - r.left - r.width / 2) / scale,
    );
    const y = Math.floor(
      canvas.height / 2 + (e.clientY - r.top - r.height / 2) / scale,
    );
    if (x >= 0 && y >= 0 && x < canvas.width && y < canvas.height)
      return { x, y };
  }
  let down;
  canvas.onpointerdown = (e) => {
    if (!epoch || !e.isPrimary || e.button !== 0) return;
    canvas.focus();
    canvas.setPointerCapture(e.pointerId);
    down = { p: point(e), time: performance.now(), epoch };
  };
  canvas.onpointercancel = () => (down = null);
  canvas.onpointerup = (e) => {
    const start = down,
      p = point(e);
    down = null;
    if (!start?.p || !p || start.epoch !== epoch || !e.isPrimary) return;
    const duration = Math.min(
      2000,
      Math.max(50, Math.round(performance.now() - start.time)),
    );
    send(
      Math.hypot(start.p.x - p.x, start.p.y - p.y) < 5 && duration < 500
        ? { type: "tap", ...p }
        : { type: "drag", ...start.p, endX: p.x, endY: p.y, duration },
    );
  };
  canvas.onwheel = (e) => {
    const p = point(e);
    if (!epoch || !p) return;
    e.preventDefault();
    const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
    send({
      type: "scroll",
      ...p,
      direction: horizontal
        ? e.deltaX > 0
          ? "right"
          : "left"
        : e.deltaY > 0
          ? "down"
          : "up",
      amount: Math.min(
        800,
        Math.max(60, Math.round(Math.abs(horizontal ? e.deltaX : e.deltaY))),
      ),
    });
  };
  canvas.onkeydown = (e) => {
    if (!epoch || e.metaKey || e.ctrlKey || e.altKey) return;
    const key = e.key.toLowerCase().replace(/^arrow/, "");
    if (e.key.length === 1) send({ type: "type", text: e.key });
    else if (
      ["enter", "backspace", "escape", "left", "right", "up", "down"].includes(
        key,
      )
    )
      send({ type: "press-key", key });
    else return;
    e.preventDefault();
  };
  record.onclick = () => {
    if (rec?.state === "recording") {
      rec.stop();
      return;
    }
    const chunks = [];
    rec = new MediaRecorder(canvas.captureStream(15));
    rec.ondataavailable = (e) => chunks.push(e.data);
    rec.onstop = () => {
      if (url) URL.revokeObjectURL(url);
      url = URL.createObjectURL(new Blob(chunks, { type: rec.mimeType }));
      replay.hidden = false;
      record.textContent = "Record";
      rec.stream.getTracks().forEach((t) => t.stop());
    };
    rec.start();
    record.textContent = "Stop recording";
  };
  replay.onclick = () => {
    const dialog = document.createElement("dialog");
    dialog.innerHTML =
      '<video autoplay controls playsinline></video><form method="dialog"><button>Close replay</button></form>';
    dialog.firstChild.src = url;
    document.body.append(dialog);
    dialog.onclose = () => {
      dialog.firstChild.pause();
      dialog.remove();
    };
    dialog.showModal();
  };
  function paint(source, w, h) {
    if (!active || !w || !h) return;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    context.drawImage(source, 0, 0);
    if (!ready) {
      view.replaceChildren(canvas);
      ready = true;
      record.disabled = !window.MediaRecorder || !canvas.captureStream;
      update(false);
    }
  }
  async function start() {
    const data = await post("open");
    session = data.session;
    if (!active) return post("close");
    paused = data.paused;
    description = [data.provider, data.target.os, data.target.kind].join(" · ");
    take.hidden = !data.control;
    update(false);
    expiry = setTimeout(
      () => stop("Expired"),
      Math.max(0, data.until - Date.now()),
    );
    beat = setInterval(async () => {
      if (!card.isConnected) return stop();
      try {
        const grant = epoch,
          b = await post("beat");
        if (!active || epoch !== grant) return;
        if (!b.mine) epoch = null;
        paused = b.paused;
        update(b.held);
      } catch {
        stop();
      }
    }, 3000);
    if (!data.rtc) {
      while (active) {
        const { image } = await post("frame");
        const img = new Image();
        img.src =
          "data:image/" +
          (image.startsWith("/9j") ? "jpeg" : "png") +
          ";base64," +
          image;
        await img.decode();
        paint(img, img.naturalWidth, img.naturalHeight);
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      return;
    }
    pc = new RTCPeerConnection({ iceServers: [] });
    dc = pc.createDataChannel("input");
    pc.addTransceiver("video", { direction: "recvonly" });
    pc.onconnectionstatechange = () => {
      if (["failed", "closed", "disconnected"].includes(pc.connectionState))
        stop();
    };
    dc.onclose = end;
    pc.ontrack = ({ track }) => {
      video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.srcObject = new MediaStream([track]);
      video.play().catch(end);
      function frame() {
        if (!active) return;
        if (video.readyState >= 2 && dc.readyState === "open")
          paint(video, video.videoWidth, video.videoHeight);
        clearTimeout(stale);
        stale = setTimeout(() => stop("Video stalled"), 6000);
        video.requestVideoFrameCallback(frame);
      }
      track.onended = end;
      video.requestVideoFrameCallback(frame);
    };
    await pc.setLocalDescription(await pc.createOffer());
    if (pc.iceGatheringState !== "complete")
      await new Promise((resolve) => {
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState === "complete") resolve();
        };
        setTimeout(resolve, 2000);
      });
    if (!active) return;
    const { answer } = await post("offer", { sdp: pc.localDescription.sdp });
    await pc.setRemoteDescription({ type: "answer", sdp: answer });
    setTimeout(() => {
      if (!ready) stop("No video");
    }, 12000);
  }
  start().catch(end);
}
