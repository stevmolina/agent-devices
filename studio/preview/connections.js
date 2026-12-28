import { connectionRequest, policyRequest } from "./sync.js";

// Each step was run against Namespace with exactly these grants.
const tokenCommand = String.raw`nsc token create --name shiply --expires_in 7d \
  --grant '{"resource_type":"devbox","resource_id":"*","actions":["create","fetch","list","expire","activate"]}' \
  --grant '{"resource_type":"ingress","resource_id":"*","actions":["access"]}' \
  --grant '{"resource_type":"instance","resource_id":"*","actions":["dial_host"]}' \
  --output token`;
const problems = {
  INVALID_KEY:
    "That does not look like a key. Copy the whole output of the command. Paste it again.",
  NAMESPACE_KEY_REJECTED:
    "Namespace did not accept this key. It may be expired or cancelled. Create a new one.",
  NAMESPACE_KEY_TOO_LIMITED:
    "This key is missing a permission Shiply needs. Create it with the exact command in step 1.",
  MAC_RUNNING: "A Mac is still running. Stop it in Devices first.",
  BUSY: "Shiply is already checking a key. Wait a moment.",
  NAMESPACE_UNAVAILABLE: "Namespace did not answer. Try again in a minute.",
  UNAVAILABLE: "Connections are not set up on this server yet.",
};
const problem = (e) => problems[e.code] ?? "Could not reach Shiply. Try again.";

const steps = `<div class="stack" id="connectSteps">
  <h3><span>Step 1.</span> Create a limited key</h3>
  <p><a href="https://namespace.so" target="_blank" rel="noopener noreferrer">Sign up at Namespace ↗</a></p>
  <p><a href="https://namespace.so/docs/reference/cli/installation" target="_blank" rel="noopener noreferrer">Install the Namespace command line tool ↗</a></p>
  <p>Sign in with <code>nsc login</code>. Then run this command.</p>
  <pre><code id="tokenCommand"></code></pre>
  <div><button type="button" class="outline" id="copyCommand">Copy</button></div>
  <p>The key can start, use and delete devboxes in your workspace. It can do nothing else. It stops working after 7 days.</p>
  <p>The command prints a small JSON text. Paste all of it or only the key.</p>
  <h3><span>Step 2.</span> Paste the key</h3>
  <form class="stack" id="connectForm">
    <label>Namespace key<input type="password" id="namespaceKey" autocomplete="off" autocapitalize="off" spellcheck="false" required></label>
    <p>Shiply stores it encrypted and never shows it again.</p>
    <p class="danger" role="alert" id="connectError" hidden></p>
    <div><button class="primary" id="connectButton">Connect</button></div>
  </form>
</div>`;

function badgeFor(status) {
  if (!status.available)
    return ["Connections are not set up on this server yet", false];
  if (status.needsKey) return ["New key needed", false];
  if (!status.connected) return ["Not connected", false];
  const since = new Date(status.since).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  return ["Connected since " + since, true];
}

// An empty field is no limit.
const shown = (cents) => (cents === null ? "" : (cents / 100).toFixed(2));
const typed = (field) =>
  field.value === "" ? null : Math.round(Number(field.value) * 100);
const usd = (cents) => "$" + (cents / 100).toFixed(2);

// Paid devices only. Free devices never count here.
function spending(body, toast) {
  const root = document.createElement("div");
  root.className = "panel stack formgrid";
  root.textContent = "Loading…";
  body.append(root);
  let closed = false;
  const failed = "Could not reach Shiply. Try again.";
  function render(p) {
    root.innerHTML = `<div class="row"><h2>Spending</h2>${p.stopped ? '<span class="badge">New bookings stopped</span>' : ""}</div>
    <p>Paid devices need your approval. With a limit above $0, bookings inside it need no approval. An empty field means no limit. Free devices cost nothing.</p>
    <p>Spent today ${usd(p.spentTodayCents)}. Spent this month ${usd(p.spentMonthCents)}.</p>
    <form class="stack" id="limitForm">
      <label>Daily limit (USD)<input type="number" id="dailyLimit" min="0" max="10000" step="0.01" placeholder="No limit"></label>
      <label>Monthly limit (USD)<input type="number" id="monthlyLimit" min="0" max="10000" step="0.01" placeholder="No limit"></label>
      <div><button class="primary">Save limits</button></div>
    </form>
    ${p.admin ? `<div><button type="button" class="outline danger" id="stopButton">${p.stopped ? "Allow new bookings" : "Stop all new bookings"}</button></div>` : ""}`;
    const find = (id) => root.querySelector("#" + id);
    find("dailyLimit").value = shown(p.dailyLimitCents);
    find("monthlyLimit").value = shown(p.monthlyLimitCents);
    const send = async (change, done) => {
      try {
        const next = await policyRequest(change);
        if (closed) return;
        render(next);
        toast(done);
      } catch {
        toast(failed);
      }
    };
    find("limitForm").onsubmit = (e) => {
      e.preventDefault();
      send(
        {
          dailyLimitCents: typed(find("dailyLimit")),
          monthlyLimitCents: typed(find("monthlyLimit")),
        },
        "Limits saved",
      );
    };
    if (p.admin)
      find("stopButton").onclick = () =>
        send(
          { stopped: !p.stopped },
          p.stopped ? "New bookings allowed" : "New bookings stopped",
        );
  }
  policyRequest().then(
    (p) => {
      if (!closed) render(p);
    },
    () => {
      if (!closed) root.textContent = "Spending is not available here.";
    },
  );
  return () => {
    closed = true;
  };
}

export function connections(body, ask, toast) {
  const root = document.createElement("div");
  root.className = "panel stack connection";
  root.textContent = "Loading…";
  body.append(root);
  const stopSpending = spending(body, toast);
  let closed = false;

  function render(status) {
    const [label, live] = badgeFor(status);
    const stored = status.connected || status.needsKey;
    root.innerHTML = `<div class="row"><h2>Cloud Macs from Namespace</h2><span class="badge ${live ? "live" : ""}">${label}</span></div>
    <p>Connect your own Namespace account so your agents can use a real cloud Mac: run commands, copy files, click, type and take screenshots.</p>
    <p>Namespace bills you, about $0.06 a minute. Shiply's shared budget is not used. Each booking lasts 120 minutes at most.</p>
    <p>Only you can see or use your Macs.</p>
    ${status.macs ? '<p>A Mac is running. <a href="#live">Stop it in Devices</a> before you disconnect. Not there? Ask the agent that booked it to stop it.</p>' : ""}
    ${stored ? '<div class="inline"><button type="button" class="outline" id="replaceKey" aria-expanded="false" aria-controls="connectSteps">Replace key</button><button type="button" class="outline danger" id="disconnect">Disconnect</button></div>' : ""}
    ${status.available ? steps : ""}
    ${
      status.available
        ? `<h3>Cancel a key at Namespace</h3>
    <p>Find the id of the key.</p><pre><code>nsc token list -o json</code></pre>
    <p>Cancel it.</p><pre><code>nsc token revoke --token_id &lt;id&gt;</code></pre>`
        : ""
    }`;
    const find = (id) => root.querySelector("#" + id);
    if (stored) {
      find("connectSteps").hidden = status.connected;
      find("replaceKey").onclick = () => {
        const panel = find("connectSteps");
        panel.hidden = !panel.hidden;
        find("replaceKey").setAttribute("aria-expanded", String(!panel.hidden));
      };
      find("disconnect").onclick = () =>
        ask(
          "Disconnect Namespace?",
          "<p>Shiply deletes your stored key. Your agents can no longer use a cloud Mac.</p>",
          "Disconnect",
          async () => {
            let next;
            try {
              next = await connectionRequest("DELETE");
            } catch (e) {
              throw Error(problem(e));
            }
            if (!closed) render(next);
            toast("Namespace disconnected");
          },
        );
    }
    if (!status.available) return;
    find("tokenCommand").textContent = tokenCommand;
    find("copyCommand").onclick = async () => {
      try {
        await navigator.clipboard.writeText(tokenCommand);
        toast("Command copied");
      } catch {
        toast("Clipboard permission denied");
      }
    };
    find("connectForm").onsubmit = async (e) => {
      e.preventDefault();
      const input = find("namespaceKey"),
        button = find("connectButton"),
        error = find("connectError");
      if (button.disabled) return;
      // The key leaves the page once. Nothing keeps a copy of it.
      const request = connectionRequest("PUT", input.value);
      input.value = "";
      button.disabled = true;
      button.textContent = "Checking with Namespace…";
      error.hidden = true;
      try {
        const next = await request;
        if (closed) return;
        render(next);
        toast("Namespace connected");
      } catch (failure) {
        error.textContent = problem(failure);
        error.hidden = false;
        button.disabled = false;
        button.textContent = "Connect";
      }
    };
  }

  connectionRequest().then(
    (status) => {
      if (!closed) render(status);
    },
    (e) => {
      if (!closed) root.textContent = problem(e);
    },
  );
  return () => {
    closed = true;
    stopSpending();
  };
}
