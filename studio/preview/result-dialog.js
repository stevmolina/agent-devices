import { get as $ } from "./ui.js";
const dialog = $("detail");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
let origin,
  closing = false;
function collapsed() {
  const a = origin.getBoundingClientRect(),
    b = dialog.getBoundingClientRect();
  const x = a.left + a.width / 2 - b.left - b.width / 2;
  const y = a.top + a.height / 2 - b.top - b.height / 2;
  return {
    transform:
      "translate(" +
      x +
      "px," +
      y +
      "px) scale(" +
      a.width / b.width +
      "," +
      a.height / b.height +
      ")",
    borderRadius: "50%",
    opacity: 0.55,
    backgroundColor: getComputedStyle(origin).backgroundColor,
  };
}
const expanded = {
  transform: "translate(0,0) scale(1)",
  borderRadius: "20px",
  opacity: 1,
  backgroundColor: "#ebe8e2",
};
export function openResult(trigger) {
  origin = trigger;
  dialog.showModal();
  dialog.scrollTop = 0;
  if (reduced.matches) return;
  dialog.animate([collapsed(), expanded], {
    duration: 240,
    easing: "cubic-bezier(.2,.82,.22,1)",
  });
  for (const [i, el] of [...$("content").children].entries()) {
    el.animate(
      [
        { opacity: 0, transform: "translateY(8px)" },
        { opacity: 1, transform: "none" },
      ],
      {
        duration: 195,
        delay: 110 + i * 19,
        fill: "backwards",
        easing: "ease-out",
      },
    );
  }
}
async function dismiss() {
  if (closing || !dialog.open) return;
  closing = true;
  dialog.querySelectorAll("video").forEach((v) => v.pause());
  if (!reduced.matches) {
    dialog.classList.add("closing");
    const end = collapsed();
    $("content").animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 95,
      fill: "forwards",
    });
    await dialog.animate([expanded, end], {
      duration: 200,
      easing: "cubic-bezier(.6,0,.7,.45)",
    }).finished;
  }
  dialog.close();
  dialog.classList.remove("closing");
  $("content")
    .getAnimations()
    .forEach((a) => a.cancel());
  $("content").replaceChildren();
  origin.focus({ preventScroll: true });
  closing = false;
}
dialog.oncancel = (event) => {
  event.preventDefault();
  dismiss();
};
dialog.onclick = (event) => {
  if (event.target !== dialog) return;
  const b = dialog.getBoundingClientRect();
  if (
    event.clientX < b.left ||
    event.clientX > b.right ||
    event.clientY < b.top ||
    event.clientY > b.bottom
  )
    dismiss();
};
$("close").onclick = dismiss;
