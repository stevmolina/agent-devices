// Wording and markup for Shiply's provider choice. No DOM access here, so the
// money and saving text can be unit tested. Callers pass their escape function.
const names = {
  instabox: "InstaBox",
  limrun: "Limrun",
  "run-cloud": "Run Cloud",
  "agent-computer": "Agent Computer",
  namespace: "Namespace",
};
export const providerName = (id) =>
  Object.hasOwn(names, id) ? names[id] : String(id);

// Cents may be fractional. A positive cost never reads as zero.
export function money(cents) {
  if (cents === null || cents === undefined) return "Unknown";
  if (cents === 0) return "Free";
  const dollars = cents / 100;
  if (dollars >= 0.1) return "$" + dollars.toFixed(2);
  const places = Math.max(3, -Math.floor(Math.log10(dollars)));
  return "$" + dollars.toFixed(places);
}

export function savingText(savings) {
  if (!savings) return "";
  const other = providerName(savings.versus);
  if (savings.cents === 0) return "same cost as " + other;
  return savings.cents > 0
    ? `saves ${money(savings.cents)} vs ${other}`
    : `costs ${money(-savings.cents)} more than ${other}`;
}

const expected = (cents) =>
  cents === 0 ? "Free" : `about ${money(cents)} expected`;
const reserved = (cents) =>
  cents === 0 ? "nothing reserved" : `Up to ${money(cents)} reserved`;
const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1);

export function chosenLine(decision) {
  return [
    "Chosen: " + providerName(decision.provider),
    expected(decision.expectedCents),
    savingText(decision.savings),
  ]
    .filter(Boolean)
    .join(" · ");
}

// Offers for another system or device model were never candidates.
const relevant = (offers) =>
  offers.filter(
    (o) => o.reason !== "wrong OS or kind" && o.reason !== "wrong model",
  );
const optionName = (o) =>
  providerName(o.provider) + (o.kind === "container" ? " (container)" : "");
const result = (o) =>
  o.reason ? sentence(o.reason) : "Usable, not chosen: ranked lower";

function optionList(offers, esc) {
  const list = relevant(offers);
  if (!list.length) return "<p>No other options.</p>";
  return `<ul class="routingOptions">${list
    .map(
      (o) =>
        `<li><strong>${esc(optionName(o))}</strong> · ${esc(o.expectedCents === null ? "cost unknown" : money(o.expectedCents))} · ${esc(result(o))}</li>`,
    )
    .join("")}</ul>`;
}

export function whyHtml(decision, esc) {
  const failed = (decision.failedOver ?? [])
    .map(
      (f) =>
        `<p>${esc(`${providerName(f.provider)} refused before creating anything, so Shiply used ${providerName(decision.provider)}`)}</p>`,
    )
    .join("");
  return `<p>${esc(decision.summary)}</p>${failed}${optionList(decision.alternatives, esc)}`;
}

export function confirmHtml(decision, maxCents, minutes, esc) {
  if (!decision)
    return `<p>${minutes} minutes · ${esc(reserved(maxCents))}. Stop and release when finished.</p>`;
  const saving = savingText(decision.savings);
  return `<p>${esc(decision.summary)}</p>
    <p>${minutes} minutes · ${esc(sentence(expected(decision.expectedCents)))} · ${esc(reserved(maxCents))}</p>
    ${saving ? `<p><strong>${esc(sentence(saving))}</strong></p>` : ""}
    <p>Stop and release when finished.</p>
    <details class="routingWhy"><summary>Other options</summary>${optionList(decision.alternatives, esc)}</details>`;
}

// The reply to a "plan" request: the choice first, then every option.
export function compareHtml({ decision, offers }, esc) {
  const rows = decision
    ? [
        {
          ...decision,
          kind: offers.find(
            (o) => o.provider === decision.provider && !o.reason,
          )?.kind,
          chosen: true,
        },
        ...relevant(decision.alternatives),
      ]
    : relevant(offers);
  return `<p><strong>${esc(decision ? decision.summary : "No provider can run this right now.")}</strong></p>
    ${
      rows.length
        ? `<table class="routingTable"><thead><tr><th scope="col">Provider</th><th scope="col">Expected cost</th><th scope="col">Most reserved</th><th scope="col">Result</th></tr></thead><tbody>${rows
            .map(
              (o) =>
                `<tr${o.chosen ? ' class="chosen"' : ""}><th scope="row">${esc(optionName(o))}</th><td data-label="Expected cost">${esc(money(o.expectedCents))}</td><td data-label="Most reserved">${esc(money(o.reservationCents))}</td><td data-label="Result">${o.chosen ? "<strong>Chosen</strong>" : esc(result(o))}</td></tr>`,
            )
            .join("")}</tbody></table>`
        : "<p>No options for this device.</p>"
    }`;
}

// The server's reasons in words a person would say.
const plainReasons = {
  "reservation exceeds your cost limit": "Costs more",
  "app needs not declared": "Tell us about your app to use it",
  "app needs Google Play services": "Has no Google Play",
  "app has no build for this processor": "Your app does not run on its chip",
  "provider is at capacity": "Full right now",
  "provider is unavailable": "Not available right now",
  "provider availability is unknown": "Could not check it right now",
  "shared spending limit": "Over the shared budget",
  "unknown price": "Price unknown",
  "stale price": "Price out of date",
  "disabled by route": "Turned off",
  "missing capability": "Cannot do this",
  "refused this booking": "Refused this booking",
};

// Every number and sentence a view needs to show a choice, as plain text.
// "expected" is the likely cost. "most" is the most that can be reserved.
export function costFacts(decision, maxCents = decision?.reservationCents) {
  return {
    provider: decision ? providerName(decision.provider) : "",
    expected: decision
      ? decision.expectedCents === 0
        ? "Free"
        : "About " + money(decision.expectedCents)
      : "",
    most: maxCents ? "Up to " + money(maxCents) : "Nothing",
    why: decision?.summary ?? "",
    saving: decision ? sentence(savingText(decision.savings)) : "",
    others: relevant(decision?.alternatives ?? []).map(otherFacts),
    failedOver: (decision?.failedOver ?? []).map(
      (f) =>
        `${providerName(f.provider)} refused before creating anything, so Shiply used ${providerName(decision.provider)}`,
    ),
  };
}
export const otherFacts = (o) => ({
  provider: providerName(o.provider),
  expected: o.expectedCents === null ? "Unknown" : money(o.expectedCents),
  most: money(o.reservationCents),
  note: o.reason
    ? (plainReasons[o.reason] ?? sentence(o.reason))
    : "Also works, costs more or starts less reliably",
});

// What to send for the "Your app" choice. "Not sure" sends nothing, which
// keeps the emulator.
export function appNeeds(app, playServices) {
  const abi = { x86: "x86_64", arm: "arm64-v8a" }[app];
  return abi ? { nativeAbis: [abi], playServices } : undefined;
}
