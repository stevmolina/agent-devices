import { beta } from "./sync.js";
import { safeViewerUrl } from "./beta-viewer.js";
const seconds = (ms) => (ms / 1000).toFixed(1) + " s";
const money = (minutes) => "$" + (minutes * 0.02).toFixed(2);
export function linux(root, esc, usage = false) {
  root.classList.add("linuxBeta");
  root.innerHTML = `<div role="status">Loading Linux QA…</div><div class="plan"></div><div class="history"></div>`;
  const message = root.firstChild,
    plan = root.children[1],
    history = root.lastChild;
  const fail = (e) => (message.textContent = e.message);
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  let timer;
  function usageCard(title, data) {
    return `<article class="panel"><h2>${title} · ${data.runs} ${data.runs === 1 ? "run" : "runs"}</h2>
      <p>Actual · Linux elapsed time</p><strong>${seconds(data.linuxMs)}</strong>
      <p>External devices · 0 min · $0.00</p>
      <hr><p>Estimated before runs</p><b>${data.estimatedMinutes} min · ${money(data.estimatedMinutes)}</b>
      <p>Simulated after Linux passed</p><b>${data.simulatedMinutes} min · ${money(data.simulatedMinutes)}</b></article>`;
  }
  function showPlan(data) {
    plan.innerHTML = `<div class="panel"><h2>Huerta Humboldt · Synthetic booking</h2>
    <p>Six Linux browser profiles. File names guide routing only. No code is uploaded.</p>
    <label>Changed files<textarea rows="2" maxlength="4000">shared/native/booking.ts</textarea></label>
    <label><input type="checkbox" checked> iOS build ready</label>
    <div class="quote"></div><button class="primary" disabled>Run on Linux</button></div>`;
    const files = plan.querySelector("textarea"),
      ready = plan.querySelector("input"),
      button = plan.querySelector("button"),
      quote = plan.querySelector(".quote");
    const read = () => ({
      changes: files.value
        .split("\n")
        .map((x) => x.trim())
        .filter(Boolean),
      iosBuildReady: ready.checked,
    });
    let approved,
      version = 0;
    async function preview() {
      const seq = ++version;
      button.disabled = true;
      const input = read();
      try {
        const q = await beta("estimate", input);
        if (seq !== version) return;
        approved = input;
        quote.innerHTML = `<b>${q.jobs.length ? "Linux first → " : ""}${q.jobs.map((j) => esc({ ios: "iOS", android: "Android", macos: "macOS" }[j.os] + " " + j.kind)).join(" + ") || "Linux only"}</b>
          <p>Simulation estimate · ${q.minutes} min · ${money(q.minutes)} at an example $0.02/min</p>
          <p>External spend $0.00 · No native sessions. A failed check stops the run.</p>`;
        button.disabled = !data.enabled || !data.canRun || running;
      } catch (e) {
        if (seq === version) quote.textContent = e.message;
      }
    }
    files.oninput = ready.onchange = preview;
    button.onclick = async () => {
      if (JSON.stringify(read()) !== JSON.stringify(approved)) return preview();
      button.disabled = files.disabled = ready.disabled = true;
      message.textContent = "Starting isolated Linux run…";
      try {
        const run = await beta("runs", approved);
        if (!root.isConnected) return;
        const viewer = safeViewerUrl(run.viewerUrl, run.id);
        if (viewer) return location.assign(viewer);
        await refresh();
      } catch (e) {
        fail(e);
        files.disabled = ready.disabled = false;
        await preview();
      }
    };
    void preview();
  }
  let running = false;
  async function refresh() {
    clearTimeout(timer);
    if (signal.aborted || document.hidden) return;
    const data = await beta("runs", undefined, signal);
    if (signal.aborted || document.hidden) return;
    message.textContent = "";
    if (usage) {
      history.innerHTML = `<h2>Linux QA · All projects</h2><div class="betaGrid">${usageCard("You", data.user)}${usageCard("Team", data.team)}</div><p>Linux QA beta · Last 30 days · Estimates and simulations overlap. Neither is billed. Interrupted runs may lack timing.</p>`;
      return;
    }
    running = data.runs.some((r) => r.status === "running");
    message.textContent = running
      ? "Running Linux checks · You can return here later."
      : !data.enabled
        ? "Preview only · Isolated runner disabled."
        : !data.canRun
          ? "Read-only access."
          : "";
    if (!running && !plan.children.length) showPlan(data);
    if (running) {
      plan.replaceChildren();
      timer = setTimeout(() => refresh().catch(fail), 3000);
    }
    history.innerHTML = data.runs
      .map((r, i) => {
        const url = "/studio-api/beta/runs/" + encodeURIComponent(r.id) + "/";
        const viewer = safeViewerUrl(r.viewerUrl, r.id);
        const label = {
          simulated: "Linux passed · Native simulated",
          "linux-only": "Linux passed · Linux only",
          stopped: "Stopped on Linux",
          running: "Running",
          error: "Worker failed",
          interrupted: "Interrupted",
        }[r.status];
        return `<details class="panel" ${i === 0 ? "open" : ""}><summary>${label} · ${new Date(r.created).toLocaleString()}</summary>
        <p>${esc(r.input.changes.join(", "))} · iOS build ${r.input.iosBuildReady ? "ready" : "needed"}</p>
        <p>Linux ${seconds(r.elapsed)} · Estimate ${r.estimate} min · Simulated ${r.simulated} min · Actual external $0.00</p>
        ${viewer ? `<a href="${viewer}">${r.status === "running" ? "Watch live" : "Open private replay"} ↗</a>` : ""}
        ${
          r.summary && !viewer
            ? `<p>Private evidence · 24 h · Fixture ${esc(r.summary.revision.slice(0, 8))}</p>
        <div class="betaGrid">${r.summary.profiles
          .map(
            (
              p,
            ) => `<article><b>${esc(p.target)} · ${p.checks}/11</b><p>${esc(p.engine)} · ${p.passed ? "Passed" : "Incomplete or failed"}</p>
        ${p.video ? `<video controls muted playsinline preload="none" poster="${p.shots.length ? url + p.shots[0].item : ""}" src="${url + p.video}"></video>` : ""}
        ${p.shots.map((s) => `<a href="${url + s.item}" target="_blank" rel="noopener">${esc(s.step)}</a>`).join(" ")}</article>`,
          )
          .join("")}</div>`
            : ""
        }
        ${!running ? `<button class="outline" data-use="${i}">Use these settings</button>` : ""}</details>`;
      })
      .join("");
    for (const button of history.querySelectorAll("[data-use]"))
      button.onclick = () => {
        const input = data.runs[button.dataset.use].input;
        plan.querySelector("textarea").value = input.changes.join("\n");
        plan.querySelector("input").checked = input.iosBuildReady;
        plan.querySelector("input").onchange();
        plan.scrollIntoView();
      };
  }
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) clearTimeout(timer);
      else void refresh().catch(fail);
    },
    { signal },
  );
  void refresh().catch(fail);
  return () => {
    lifecycle.abort();
    clearTimeout(timer);
  };
}
