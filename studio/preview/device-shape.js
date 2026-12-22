// The four devices Shiply rents, drawn as plain shapes. studio.css gives them
// their size through --H, so the same drawing works on every page.
const shapes = {
  android: "android",
  ios: "iphone",
  linux: "linux",
  macos: "laptop",
  mac: "laptop",
  windows: "laptop",
};
export const shapeOf = (os) => shapes[os] ?? "android";

// { element, screen }. Whatever goes in screen shows on the device.
export function deviceShape(os) {
  const element = document.createElement("div");
  element.className = "device " + shapeOf(os);
  element.innerHTML = `<div class="body"><div class="screen"></div><i class="camera" aria-hidden="true"></i></div><i class="stand" aria-hidden="true"><i></i></i>`;
  return { element, screen: element.querySelector(".screen") };
}

// A live canvas or a video fills the screen without changing its proportions,
// so a tap lands where the person sees it.
export function fit(picture, width, height) {
  if (!width || !height) return;
  picture.classList.add("picture");
  picture.style.setProperty("--ratio", width / height);
}
