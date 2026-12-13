import { example } from "./sample.js";
import { openResult } from "./result-dialog.js";
const $ = (id) => document.getElementById(id);
const escapeText = (value) =>
  String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const statuses = ["Passed", "Failed", "Blocked", "Skipped", "Not run"];
function symbol(index) {
  const paths = [
    "M5 10l3 3 7-7",
    "M6 6l8 8m0-8-8 8",
    "M8 6v8m4-8v8",
    "M5 10h10",
    "M5 10h.1m4.9 0h.1m4.9 0h.1",
  ];
  return (
    '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    paths[index] +
    '"/></svg>'
  );
}
let data = example,
  run,
  review = false,
  files = new Map();
function result(test, index) {
  return (
    test.results[index] ?? { status: "Not run", actual: "No result received" }
  );
}
function videoURL(r) {
  if (!r.video) return "";
  if (data === example) return "assets/" + r.video;
  return files.get(r.video) || "";
}
function allChecks(app) {
  return app.cases.flatMap((test) =>
    run.targets.map((target, i) => ({ app, test, target, r: result(test, i) })),
  );
}
function initialize() {
  $("history").replaceChildren(
    ...data.runs.map((r, i) => new Option(r.id + " · " + r.revision, i)),
  );
  selectRun();
}
function selectRun() {
  run = data.runs[$("history").selectedIndex];
  $("apps").replaceChildren(
    new Option("All applications", ""),
    ...run.apps.map((a, i) => new Option(a.name, i)),
  );
  $("source").textContent =
    (data.demo ? "Demo data" : "Completed") +
    "   ·   " +
    new Date(run.finishedAt).toLocaleString("en-US", {
      dateStyle: "medium",
      timeStyle: "short",
    }) +
    "   ·   " +
    run.duration;
  $("sessions").innerHTML = run.targets
    .map(
      (t) =>
        "<p><b>" +
        escapeText(t.name) +
        "</b> · " +
        [
          t.type,
          t.environment,
          t.duration,
          (t.interventions ?? "Unknown") + " interventions",
          t.costUSD == null ? "Cost unknown" : "$" + t.costUSD,
          t.release,
        ]
          .map(escapeText)
          .join(" · ") +
        "</p>",
    )
    .join("");
  render();
}
function render() {
  const apps = run.apps.filter(
    (a, i) => !$("apps").value || String(i) === $("apps").value,
  );
  const checks = apps.flatMap(allChecks);
  const passed = checks.filter((c) => c.r.status === "Passed").length;
  const failures = checks.filter((c) => c.r.status === "Failed");
  const incomplete = checks.length - passed - failures.length;
  const missing = checks.filter(
    (c) => ["Passed", "Failed"].includes(c.r.status) && !videoURL(c.r),
  ).length;
  $("evidence").textContent = missing
    ? missing + " completed checks without replay."
    : "";
  const metrics = statuses.map((name, i) => {
    const count = checks.filter((c) => c.r.status === name).length;
    return count
      ? '<span class="metric s' +
          i +
          '">' +
          symbol(i) +
          "<b>" +
          count +
          "</b> " +
          name +
          "</span>"
      : "";
  });
  const issue = failures[0] ?? checks.find((c) => c.r.status !== "Passed");
  const share = ((100 * passed) / checks.length).toFixed(1).replace(/\.0$/, "");
  const segments = statuses
    .map((name, i) => {
      const count = checks.filter((c) => c.r.status === name).length;
      return count
        ? `<i class="s${i}" style="flex:${count}" title="${count} ${name}"></i>`
        : "";
    })
    .join("");
  $("summary").innerHTML =
    `<div class="breakdown">
  <div class="row"><b>Pass rate</b><small>${checks.length} checks across ${run.targets.length} devices</small></div>
  <div class="score">${share}<span>%</span></div>
  <div class="distribution">${segments}</div>
  <div class="legend">${metrics.join("")}</div></div>` +
    (issue
      ? `<button id="first" class="s${statuses.indexOf(issue.r.status)}">
  <span class="verdict">${symbol(statuses.indexOf(issue.r.status))}${escapeText(issue.r.status)} · ${escapeText(issue.target.name)}</span>
  <b>${escapeText(issue.test.name)}</b><span class="observed">${issue.r.status === "Failed" ? "Expected " + escapeText(issue.test.expected) + "<br>Observed " : ""}${escapeText(issue.r.actual)}</span>
  <span class="inspect">Inspect result <span aria-hidden="true">→</span></span></button>`
      : '<div class="clean"><b>All checks passed</b><p>Every device returned the expected result.</p></div>');
  if (issue) {
    const reviewButton = $("first");
    reviewButton.onclick = (e) => detail(issue, e.currentTarget);
    if (videoURL(issue.r)) {
      const still = document.createElement("video");
      still.src = videoURL(issue.r);
      still.muted = true;
      still.playsInline = true;
      still.setAttribute("aria-hidden", "true");
      still.onloadedmetadata = () => {
        still.currentTime = issue.r.second || 0;
      };
      still.onerror = () => still.remove();
      reviewButton.append(still);
    }
  }
  document.dispatchEvent(new CustomEvent("run-selected", { detail: run }));
  const matrix = $("matrix");
  matrix.replaceChildren();
  for (const app of apps) {
    const group = document.createElement("section");
    group.className = "group";
    const entries = allChecks(app);
    const list = app.cases.filter(
      (test) =>
        !review ||
        entries.some((c) => c.test === test && c.r.status !== "Passed"),
    );
    if (!list.length) continue;
    const visibleTarget = (target) =>
      !review ||
      entries.some((c) => c.target === target && c.r.status !== "Passed");
    group.innerHTML =
      "<h2>" +
      escapeText(app.name) +
      "<small>" +
      entries.filter((c) => c.r.status === "Passed").length +
      " / " +
      entries.length +
      ' passed</small></h2><div class="scroll"><table><thead><tr><th scope="col">Test case</th>' +
      run.targets
        .filter(visibleTarget)
        .map(
          (t) =>
            '<th scope="col">' +
            escapeText(t.name) +
            "<small>" +
            escapeText(t.environment) +
            "</small></th>",
        )
        .join("") +
      "</tr></thead><tbody></tbody></table></div>";
    for (const test of list) {
      const tr = group.querySelector("tbody").insertRow();
      tr.innerHTML = '<th scope="row">' + escapeText(test.name) + "</th>";
      run.targets.forEach((target, i) => {
        if (!visibleTarget(target)) return;
        const r = result(test, i),
          cell = tr.insertCell(),
          s = statuses.indexOf(r.status);
        const button = document.createElement("button");
        button.className = "s" + s;
        button.title =
          test.name + " · " + target.name + " · " + r.status + " — " + r.actual;
        button.setAttribute("aria-label", button.title);
        button.setAttribute("aria-haspopup", "dialog");
        button.innerHTML = symbol(s);
        if (videoURL(r)) button.classList.add("recorded");
        button.onclick = () => detail({ app, test, target, r }, button);
        cell.append(button);
      });
    }
    matrix.append(group);
  }
  if (!matrix.children.length) matrix.textContent = "All checks passed.";
}
function detail({ app, test, target, r }, trigger) {
  const panel = $("content");
  const e = escapeText;
  const status = statuses.indexOf(r.status);
  const executed = status < 2;
  panel.innerHTML =
    '<div class="verdict s' +
    status +
    '">' +
    symbol(status) +
    r.status +
    "</div><small>" +
    e(app.name + " · " + run.id + " · " + run.revision) +
    "</small>" +
    '<h2 id="caseTitle">' +
    e(test.name) +
    "</h2><p>" +
    e(target.name + " · " + target.environment + " · " + target.type) +
    "</p>" +
    "<dl><div><dt>Expected</dt><dd>" +
    e(test.expected) +
    '</dd></div><div class="s' +
    status +
    '"><dt>' +
    (executed ? "Observed" : "Reason") +
    "</dt><dd>" +
    e(r.actual) +
    "</dd></div></dl>" +
    "<h3>" +
    (executed ? "Test steps" : "Planned steps") +
    "</h3><ol>" +
    test.steps.map((step) => "<li>" + e(step) + "</li>").join("") +
    "</ol>" +
    (r.log ? "<pre>" + e(r.log) + "</pre>" : "") +
    '<div id="clips"></div><button id="retry">Export retry request ↓</button>';
  const addClip = (item, res) => {
    const box = document.createElement("div");
    box.innerHTML =
      "<b>" +
      e(item.id + " · " + item.revision) +
      "</b><span class='s" +
      statuses.indexOf(res.status) +
      "'>" +
      res.status +
      "</span>";
    if (videoURL(res)) {
      const video = document.createElement("video");
      video.controls = !data.demo;
      if (data.demo) {
        video.tabIndex = 0;
        video.setAttribute("aria-label", "Show playback controls");
        video.onfocus = video.onclick = () => (video.controls = true);
      }
      video.muted = true;
      video.playsInline = true;
      video.onloadedmetadata = () => (video.currentTime = res.second || 0);
      video.onerror = () => video.replaceWith("Replay unavailable");
      const url = videoURL(res);
      // Static demo servers may not implement range requests for seeking.
      if (data === example && location.protocol !== "file:") {
        fetch(url)
          .then((response) => response.blob())
          .then((blob) => {
            if (!video.isConnected) return;
            video.src = URL.createObjectURL(blob);
            $("detail").addEventListener(
              "close",
              () => URL.revokeObjectURL(video.src),
              { once: true },
            );
          })
          .catch(() => video.replaceWith("Replay unavailable"));
      } else video.src = url;
      box.append(video);
      const seek = document.createElement("button");
      seek.textContent = "Jump to step · " + (res.second || 0) + "s";
      seek.onclick = () => {
        video.controls = true;
        video.currentTime = res.second || 0;
        video.play().catch(() => {});
      };
      box.append(seek);
    } else box.append(document.createElement("br"), "Recording unavailable");
    $("clips").append(box);
  };
  addClip(run, r);
  for (const other of data.runs) {
    if (other === run) continue;
    const index = other.targets.findIndex(
      (t) =>
        t.name === target.name &&
        t.environment === target.environment &&
        t.type === target.type,
    );
    const match = other.apps
      .find((a) => a.name === app.name)
      ?.cases.find(
        (c) =>
          c.name === test.name &&
          c.expected === test.expected &&
          JSON.stringify(c.steps) === JSON.stringify(test.steps),
      );
    if (index >= 0 && match && videoURL(result(match, index))) {
      addClip(other, result(match, index));
      break;
    }
  }
  if (data.demo && panel.querySelector("video"))
    $("clips").insertAdjacentHTML(
      "afterend",
      "<p>Demo replay · Simulated cart failure</p>",
    );
  $("retry").onclick = () =>
    save(
      {
        demo: !!data.demo,
        source: run.id,
        revision: run.revision,
        app: app.name,
        case: test.name,
        steps: test.steps,
        expected: test.expected,
        target: {
          name: target.name,
          type: target.type,
          environment: target.environment,
        },
      },
      "retry.json",
    );
  openResult(trigger);
}
function save(obj, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" }),
  );
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$("download").onclick = () => save(data, "qa-results.json");
$("apps").onchange = render;
$("history").onchange = selectRun;
Array.from($("filter").children).forEach(
  (b, i) =>
    (b.onclick = () => {
      review = !!i;
      for (const el of $("filter").children)
        el.setAttribute("aria-pressed", String(el === b));
      render();
    }),
);
function valid(d) {
  const list = (x) => Array.isArray(x) && x.length > 0;
  const str = (x) => typeof x === "string" && x.trim().length > 0;
  const named = (x) =>
    list(x) &&
    x.every((t) => str(t.name)) &&
    new Set(x.map((t) => t.name)).size === x.length;
  return (
    list(d.runs) &&
    d.runs.every(
      (r) =>
        str(r.id) &&
        str(r.revision) &&
        str(r.duration) &&
        Number.isFinite(Date.parse(r.finishedAt)) &&
        named(r.targets) &&
        r.targets.every((t) => str(t.environment) && str(t.type)) &&
        named(r.apps) &&
        r.apps.every(
          (a) =>
            named(a.cases) &&
            a.cases.every(
              (c) =>
                str(c.expected) &&
                list(c.steps) &&
                c.steps.every(str) &&
                Array.isArray(c.results) &&
                c.results.length <= r.targets.length &&
                c.results.every(
                  (v) =>
                    v === null ||
                    (statuses.includes(v.status) &&
                      str(v.actual) &&
                      (v.second == null ||
                        (Number.isFinite(v.second) && v.second >= 0))),
                ),
            ),
        ),
    )
  );
}
$("open").onclick = () => $("file").click();
$("file").onchange = async () => {
  const input = $("file"),
    selected = Array.from(input.files);
  try {
    const json = selected.filter((f) => /\.json$/i.test(f.name));
    if (json.length !== 1) throw Error();
    const next = JSON.parse(await json[0].text());
    if (!valid(next)) throw Error();
    const videos = selected.filter((f) => /\.(mp4|webm)$/i.test(f.name));
    if (
      location.pathname === "/dashboard" &&
      !confirm(
        "Save this QA report and " +
          videos.length +
          " recording(s) to your private workspace? Previous reports stay in their projects.",
      )
    )
      return;
    for (const url of files.values()) URL.revokeObjectURL(url);
    files = new Map(
      selected
        .filter((f) => /\.(mp4|webm)$/i.test(f.name))
        .map((f) => [f.name, URL.createObjectURL(f)]),
    );
    data = next;
    initialize();
    document.dispatchEvent(
      new CustomEvent("qa-import", { detail: { report: next, videos } }),
    );
    $("error").hidden = true;
  } catch {
    $("error").hidden = false;
    $("error").textContent =
      "Choose one valid results JSON and optional video files. Export the example to check the format.";
  } finally {
    input.value = "";
  }
};
export function loadReport(next = example, clips = []) {
  for (const url of files.values()) URL.revokeObjectURL(url);
  files.clear();
  for (const clip of clips)
    files.set(clip.name, "/studio-api/clips/" + clip.id);
  data = next && valid(next) ? next : example;
  initialize();
}
