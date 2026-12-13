const $ = (id) => document.getElementById(id);
const escapeText = (value) =>
  String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const statuses = ["Passed", "Failed", "Blocked", "Skipped", "Not run"];
const marks = ["✓", "×", "!", "–", "…"];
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
    "  /  " +
    new Date(run.finishedAt).toLocaleString("en-US", {
      dateStyle: "medium",
      timeStyle: "short",
    }) +
    "  /  " +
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
  const counts = [passed, failures.length, incomplete];
  $("summary").innerHTML =
    '<div class="overview"><strong>' +
    checks.length +
    " checks</strong><span>" +
    apps.length +
    " app" +
    (apps.length === 1 ? "" : "s") +
    " · " +
    run.targets.length +
    ' environments</span><div class="bar">' +
    counts
      .map((n, i) => '<div class="s' + i + '" style="flex:' + n + '"></div>')
      .join("") +
    "</div></div>" +
    counts
      .map(
        (n, i) =>
          '<div class="metric"><strong>' +
          n +
          '</strong><span><i class="s' +
          i +
          '"></i>' +
          ["Passed", "Failed", "Incomplete"][i] +
          "</span></div>",
      )
      .join("") +
    '<div class="note">' +
    (failures.length
      ? '<button id="first">Review failure → ' +
        escapeText(
          failures[0].app.name +
            " / " +
            failures[0].test.name +
            " / " +
            failures[0].target.name,
        ) +
        "</button>"
      : incomplete
        ? "No failures reported. Coverage incomplete."
        : "All checks passed.") +
    "<span>" +
    missing +
    " completed checks without replay</span></div>";
  if (failures.length) $("first").onclick = () => detail(failures[0]);
  const matrix = $("matrix");
  matrix.replaceChildren();
  for (const app of apps) {
    const group = document.createElement("section");
    group.className = "glass group";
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
        button.title = test.name + " · " + target.name + " · " + r.status;
        button.setAttribute("aria-label", button.title);
        button.textContent =
          marks[s] + " " + r.status + (videoURL(r) ? "  ▷" : "");
        button.onclick = () => detail({ app, test, target, r });
        cell.append(button);
      });
    }
    matrix.append(group);
  }
  if (!matrix.children.length) matrix.textContent = "All checks passed.";
}
function detail({ app, test, target, r }) {
  const panel = $("content");
  const e = escapeText;
  panel.innerHTML =
    "<small>" +
    e(app.name + " / " + run.id + " · " + run.revision) +
    "</small><h2>" +
    e(test.name) +
    "</h2><p>" +
    e(target.name + " · " + target.type + " · " + target.environment) +
    '</p><div class="values"><div>Expected<b>' +
    e(test.expected) +
    '</b></div><div class="s' +
    statuses.indexOf(r.status) +
    '">' +
    r.status +
    "<b>" +
    e(r.actual) +
    "</b></div></div><h3>Steps</h3><ol>" +
    test.steps.map((step) => "<li>" + e(step) + "</li>").join("") +
    "</ol>" +
    (r.log ? "<pre>" + e(r.log) + "</pre>" : "") +
    '<div id="clips"></div><button class="primary" id="retry">Export retry request ↓</button>';
  const addClip = (item, res) => {
    const box = document.createElement("div");
    box.textContent = item.id + " · " + item.revision + " · " + res.status;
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
      "<p>Staged replay from local preview frames. The failure is simulated.</p>",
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
  $("detail").showModal();
  $("detail").scrollTop = 0;
}
$("detail").onclose = () => $("content").replaceChildren();
$("close").onclick = () => $("detail").close();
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
    for (const url of files.values()) URL.revokeObjectURL(url);
    files = new Map(
      selected
        .filter((f) => /\.(mp4|webm)$/i.test(f.name))
        .map((f) => [f.name, URL.createObjectURL(f)]),
    );
    data = next;
    initialize();
    $("error").hidden = true;
  } catch {
    $("error").hidden = false;
    $("error").textContent =
      "Choose one valid results JSON and optional video files. Export the example to check the format.";
  } finally {
    input.value = "";
  }
};
initialize();
