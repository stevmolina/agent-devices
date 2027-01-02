import { planRequest } from "./sync.js";

const day = (at) =>
  new Date(at).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
  });
const problems = {
  PLAN_ACTIVE: "You already have this plan. Reload the page.",
  BILLING_UNAVAILABLE: "The payment page did not open. Try again in a minute.",
};

// The phone plan. Shows nothing where billing is switched off.
export function plan(body, toast) {
  const root = document.createElement("div");
  root.className = "panel stack";
  root.id = "plan";
  root.hidden = true;
  body.append(root);
  let closed = false;

  function render(p) {
    const used = p.minutes - p.minutesLeft;
    root.hidden = false;
    root.innerHTML = `<div class="row"><h2>Phone plan</h2>${p.active ? '<span class="badge live">Active</span>' : ""}${p.test ? '<span class="badge">Test payments</span>' : ""}</div>
    ${
      p.active
        ? `<p><b>${p.minutesLeft} of ${p.minutes} minutes left.</b> ${p.endsAt ? `Ends ${day(p.endsAt)}.` : `Renews ${day(p.renewsAt)}.`}</p>
    <progress max="${p.minutes}" value="${used}" aria-label="${used} of ${p.minutes} minutes used"></progress>`
        : `<p><b>$${p.cents / 100} a month for ${p.minutes} phone minutes.</b> Your agents can open iPhone simulators and Android emulators, install your app and use it. Every session is recorded.</p>
    <p>One phone at a time. Minutes do not carry over. Cancel whenever you want.</p>`
    }
    <div><button type="button" class="${p.active ? "outline" : "primary"}" id="planButton">${p.active ? "Manage plan" : "Subscribe"}</button></div>`;
    const button = root.querySelector("#planButton");
    button.onclick = async () => {
      button.disabled = true;
      try {
        location.assign(
          (await planRequest(p.active ? "portal" : "checkout")).url,
        );
      } catch (e) {
        button.disabled = false;
        toast(problems[e.code] ?? "Could not reach Shiply. Try again.");
      }
    };
  }
  // Back from paying: the plan can take a few seconds to arrive.
  async function load(tries) {
    const p = await planRequest();
    if (closed) return;
    if (!p) return root.remove();
    render(p);
    if (!p.active && tries) setTimeout(() => !closed && load(tries - 1), 6000);
  }
  const paid = new URLSearchParams(location.search).get("plan") === "paid";
  // Polar adds its own short-lived token to this address. Do not keep it.
  if (paid) history.replaceState(null, "", location.pathname + location.hash);
  load(paid ? 5 : 0).catch(() => root.remove());
  return () => {
    closed = true;
  };
}
