// Saved sample screens from the Huerta demo. They never request a device.
const samples = [
  ["ios", "iPhone"],
  ["android", "Android"],
  ["web", "Desktop"],
];
export function gallery(ask) {
  const root = document.createElement("section");
  root.className = "humboldt";
  root.setAttribute("aria-label", "Sample screens");
  root.innerHTML = `<h2>Sample screens</h2><div>${samples.map(([key, label]) => `<button type="button" data-humboldt="${key}" aria-label="Enlarge ${label} screenshot"><img src="assets/humboldt-${key}.png" alt="Huerta demo on ${label}"><span>${label}</span></button>`).join("")}</div>`;
  root.onclick = (e) => {
    const button = e.target.closest("button");
    if (!button) return;
    const key = button.dataset.humboldt;
    const label = samples.find(([id]) => id === key)[1];
    ask(
      "Sample screen · " + label,
      `<img class="humboldtZoom" src="assets/humboldt-${key}.png" alt="Huerta demo on ${label}">`,
    );
  };
  return root;
}
