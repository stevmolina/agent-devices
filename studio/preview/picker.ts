import { get, icon } from "./ui.js";
import { toggleAll, type Device } from "./profiles.js";
export class DevicePicker extends HTMLElement {
  private listeners = new AbortController();
  connectedCallback() {
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    const placePicker = () => {
      if (!this.matches(":popover-open")) return;
      const rect = get("choose").getBoundingClientRect();
      const x = rect.left + rect.width / 2 - this.offsetWidth / 2;
      this.style.left =
        Math.max(8, Math.min(x, innerWidth - this.offsetWidth - 8)) + "px";
      const h = this.offsetHeight;
      const below = rect.bottom + 8;
      const top =
        below + h > innerHeight - 8 && rect.top > h + 16
          ? rect.top - h - 8
          : below;
      this.style.top = Math.max(8, Math.min(top, innerHeight - h - 8)) + "px";
    };
    this.onbeforetoggle = (event) => {
      if (event.newState === "open") requestAnimationFrame(placePicker);
    };
    const dismissPicker = () => {
      if (this.matches(":popover-open")) this.hidePopover();
    };
    window.addEventListener("scroll", dismissPicker, { passive: true, signal });
    window.addEventListener(
      "wheel",
      (event) => {
        if (
          event.deltaY &&
          !(
            this.contains(event.target as Node) &&
            this.scrollHeight > this.clientHeight
          )
        )
          dismissPicker();
      },
      { passive: true, signal },
    );

    window.addEventListener("resize", placePicker, { signal });
  }
  disconnectedCallback() {
    this.listeners.abort();
  }
  bind(devices: Device[], live: boolean, changed: () => void) {
    this.replaceChildren();
    const all = document.createElement("button");
    all.id = "all";
    const inputs = devices.map((d) => {
      const label = document.createElement("label");
      label.innerHTML = `<input type="checkbox">${icon(d.model, d.type)} ${d.name}${icon("check")}`;
      const input = label.querySelector("input")!;
      this.append(label);
      input.onchange = () => {
        d.selected = input.checked;
        refresh();
      };
      return input;
    });
    const refresh = () => {
      const n = devices.filter((d) => d.selected).length;
      get("choose").setAttribute("aria-label", `Devices, ${n} selected`);
      all.textContent = n === devices.length ? "Reset" : "Select all";
      all.hidden = live && n === devices.length;
      inputs.forEach((input, i) => {
        input.checked = devices[i].selected;
        input.disabled = input.checked && n === 1;
      });
      changed();
    };
    this.append(all);
    all.onclick = () => {
      toggleAll(devices, live);
      refresh();
    };
    refresh();
  }
}
customElements.define("device-picker", DevicePicker);
