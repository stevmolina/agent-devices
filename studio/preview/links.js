import { linkRequest } from "./sync.js";

const can = {
  devices: "See your devices, start them, use them and stop them",
  replays: "Watch your replays",
  control: "Take control of a live device",
  spend: "Approve a paid device, one booking at a time",
  host: "Offer the simulators on that computer as your devices",
};
const problems = {
  CODE_UNKNOWN:
    "Shiply does not know this code. Start again in the app to get a new one.",
  CODE_EXPIRED: "This code expired. Start again in the app to get a new one.",
  CODE_USED:
    "This code was already used. Check the list of linked apps, or start again in the app.",
  TOO_MANY_ATTEMPTS: "Too many wrong codes. Wait 10 minutes and try again.",
};
const problem = (e) => problems[e.code] ?? "Could not reach Shiply. Try again.";
const esc = (v) =>
  String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const abilities = (scopes) =>
  `<ul>${scopes.map((s) => `<li>${esc(can[s] ?? s)}</li>`).join("")}</ul>`;
const when = (time) =>
  time
    ? "Last used " +
      new Date(time).toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "Not used yet";

// The code an app sent the person here with.
export function linkCode() {
  const code = new URLSearchParams(location.search).get("link");
  return /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/.test(code ?? "")
    ? code
    : null;
}
function forgetCode() {
  const url = new URL(location.href);
  url.searchParams.delete("link");
  history.replaceState(history.state, "", url);
}

export function linkedApps(body, ask, toast) {
  const code = linkCode();
  const panel = document.createElement("div");
  const list = document.createElement("div");
  panel.className = "panel stack linked linkRequest";
  panel.setAttribute("role", "region");
  panel.setAttribute("aria-label", "Connect an app");
  panel.setAttribute("aria-live", "polite");
  panel.textContent = "Loading…";
  list.className = "panel stack linked linkList";
  list.textContent = "Loading…";
  if (code) body.append(panel);
  body.append(list);
  let closed = false;

  const finish = (title, text) => {
    forgetCode();
    panel.innerHTML = `<h2 tabindex="-1">${esc(title)}</h2><p>${esc(text)}</p>`;
    panel.querySelector("h2").focus();
  };
  const fail = (e) => {
    if (closed) return;
    // A lost connection is not final: keep the code for another try.
    if (problems[e.code]) return finish("Not connected", problem(e));
    panel.innerHTML = `<h2>Not connected</h2><p class="danger">${esc(problem(e))}</p><div><button type="button" class="outline">Try again</button></div>`;
    panel.querySelector("button").onclick = review;
  };

  function review() {
    panel.textContent = "Loading…";
    linkRequest("/pending/" + encodeURIComponent(code)).then((request) => {
      if (closed) return;
      panel.innerHTML = `<h2>Connect ${esc(request.app)}?</h2>
      <p><b>${esc(request.app)}</b> on <b>${esc(request.name)}</b> asks to use your Shiply account. It will be able to:</p>
      ${abilities(request.scopes)}
      <p class="linkCode">${esc(code)}</p>
      <p>${esc(request.app)} shows this code. Is it the same?</p>
      <p>If you did not start this yourself, choose Cancel.</p>
      <div class="inline"><button type="button" class="primary" id="linkConnect">Connect</button><button type="button" class="outline" id="linkCancel">Cancel</button></div>`;
      const buttons = panel.querySelectorAll("button");
      const answer = async (path, done) => {
        for (const b of buttons) b.disabled = true;
        try {
          await linkRequest(path, "POST", { code });
          if (closed) return;
          done();
          load();
        } catch (e) {
          fail(e);
        }
      };
      panel.querySelector("#linkConnect").onclick = () =>
        answer("/approve", () =>
          finish("Connected", `Done. Go back to ${request.app}.`),
        );
      panel.querySelector("#linkCancel").onclick = () =>
        answer("/deny", () =>
          finish("Cancelled", `${request.app} was not connected.`),
        );
    }, fail);
  }

  function load() {
    linkRequest().then(
      ({ links }) => {
        if (closed) return;
        list.innerHTML = `<h2>Linked apps</h2>${
          links.length
            ? links
                .map(
                  (l) =>
                    `<article data-id="${esc(l.id)}"><div class="row"><h3>${esc(l.app)} · ${esc(l.name)}</h3><button type="button" class="outline danger" aria-label="Remove ${esc(l.app)} on ${esc(l.name)}">Remove</button></div>${abilities(l.scopes)}<p>${esc(when(l.lastUsedAt))}</p></article>`,
                )
                .join("")
            : "<p>No apps are linked. To link one, start in that app.</p>"
        }`;
        for (const link of links)
          list.querySelector(
            `[data-id="${CSS.escape(link.id)}"] button`,
          ).onclick = () =>
            ask(
              "Remove this app?",
              `<p>${esc(link.app)} on ${esc(link.name)} can no longer use your account.</p>`,
              "Remove",
              async () => {
                try {
                  await linkRequest(
                    "/" + encodeURIComponent(link.id),
                    "DELETE",
                  );
                } catch (e) {
                  throw Error(problem(e));
                }
                if (!closed) load();
                toast("App removed");
              },
            );
      },
      () => {
        // A server without linked apps has nothing to list.
        if (!closed) list.textContent = "Linked apps are not available.";
      },
    );
  }

  if (code) review();
  load();
  return () => {
    closed = true;
  };
}
