import { get, icon } from "./ui.js";
const prints = [
  ["Dolomites", "lake3.jpg"],
  ["Alaska", "mount.jpg"],
  ["Braies", "lake.jpg"],
];
let current = 0;
let quantities = [0, 0, 0];
let cartOpen = false;

export function renderShop() {
  const [title, file] = prints[current];
  const total = quantities.reduce((sum, value) => sum + value, 0);
  const rows = quantities
    .map((qty, index) =>
      qty
        ? '<div class="row"><button data-remove="' +
          index +
          '" title="Remove one ' +
          prints[index][0] +
          ' print">' +
          icon("minus") +
          "</button>" +
          prints[index][0] +
          " × " +
          qty +
          '<button data-add="' +
          index +
          '" title="Add one ' +
          prints[index][0] +
          ' print">' +
          icon("plus") +
          "</button></div>"
        : "",
    )
    .join("");
  for (const shop of document.querySelectorAll(".shop")) {
    shop.style.backgroundImage =
      "linear-gradient(#101b3455,transparent 27%,#061a2544 55%,#060f1b88),url(assets/" +
      file +
      ")";
    shop.innerHTML = `
      <div class="shop-top">
        <b>${icon("mountains")} Vista</b>
        <button class="collection" data-action="next">Collection</button>
        <button class="bag" data-action="cart" title="Shopping bag">${icon("bag")} ${total}</button>
      </div>
      <article>
        <h2>${title}</h2>
        <button class="buy" data-action="buy">Add print · $12.50 ${icon("plus")}</button>
      </article>
      <div class="shop-bottom">
        <span>0${current + 1} / 03</span>
        <button data-action="back" title="Previous print">${icon("arrow")}</button>
        <button data-action="next" title="Next print">${icon("arrow")}</button>
      </div>
      <div class="cart" ${cartOpen ? "" : "hidden"}>
        <div class="row">Shopping bag<button data-action="cart" title="Close bag">${icon("close")}</button></div>
        ${rows || "Your bag is empty."}
        <div class="row">Total <strong>$${(total * 12.5).toFixed(2)}</strong></div>
      </div>`;
  }
}
get("screens").onclick = (event) => {
  const button = event.target.closest(".shop button");
  if (!button) return;
  const { action, add, remove } = button.dataset;
  if (action === "cart") cartOpen = !cartOpen;
  if (action === "buy") {
    quantities[current]++;
    cartOpen = true;
  }
  if (action === "next" || action === "back")
    current =
      (current + (action === "next" ? 1 : -1) + prints.length) % prints.length;
  if (add !== undefined) quantities[add]++;
  if (remove !== undefined) quantities[remove]--;
  renderShop();
};
