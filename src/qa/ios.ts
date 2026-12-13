import { writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import {
  Blocked,
  type Driver,
  type Locator,
  type Session,
} from "./contract.js";
import { bookIphone } from "./devices.js";
import { playable } from "./video.js";

const safari = "com.apple.mobilesafari";
const roles: Record<string, string> = {
  Button: "button",
  TextField: "textbox",
  SecureTextField: "textbox",
  SearchField: "textbox",
  TextArea: "textbox",
  TextView: "textbox",
  CheckBox: "checkbox",
  Switch: "switch",
  RadioButton: "radio",
  StaticText: "text",
  Heading: "heading",
  Image: "img",
  Link: "link",
};
const keys: Record<string, string> = {
  Enter: "enter",
  Backspace: "backspace",
  Escape: "escape",
  Tab: "tab",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

type Box = { left: number; top: number; right: number; bottom: number };
type Item = Box & { node: Record<string, any> };
const text = (v: unknown) => (typeof v === "string" ? v : undefined);

function matches(node: Item["node"], l: Locator) {
  const eq = (value: unknown, wanted = l.value) => {
    const s = text(value);
    return s !== undefined && (l.exact ? s === wanted : s.includes(wanted));
  };
  switch (l.by) {
    case "text":
      return eq(node.AXLabel) || eq(node.AXValue) || eq(node.title);
    case "label":
      return eq(node.AXLabel);
    case "testId":
    case "resourceId":
      return eq(node.AXUniqueId);
    case "role":
      return (
        (eq(roles[node.type]) || eq(node.type)) &&
        (l.name === undefined || eq(node.AXLabel, l.name))
      );
    case "css":
      throw new Blocked("En iPhone no se puede buscar por CSS");
  }
}

// Visible matches. A container that repeats the label of its child counts once.
export function search(tree: unknown, screen: Box, l: Locator): Item[] {
  const found: Item[] = [];
  const visit = (node: Item["node"]): boolean => {
    const f = node?.frame;
    if (!node || typeof node !== "object" || !f)
      throw new Blocked("No se pudo leer la pantalla del iPhone");
    const box = {
      left: Math.max(screen.left, f.x),
      top: Math.max(screen.top, f.y),
      right: Math.min(screen.right, f.x + f.width),
      bottom: Math.min(screen.bottom, f.y + f.height),
    };
    const at = found.length;
    let inner = false;
    for (const child of node.children ?? []) inner = visit(child) || inner;
    if (
      !inner &&
      node.type !== "Application" &&
      box.right > box.left &&
      box.bottom > box.top &&
      matches(node, l)
    ) {
      found.splice(at, 0, { ...box, node });
      return true;
    }
    return inner;
  };
  if (!Array.isArray(tree) || !tree.length)
    throw new Blocked("No se pudo leer la pantalla del iPhone");
  for (const root of tree) visit(root);
  return l.nth === undefined ? found : found.slice(l.nth, l.nth + 1);
}

export const ios: Driver = {
  platform: "ios",
  async open({ app, signal, videoPath }) {
    const config = app.launch.ios;
    if (!config) throw new Blocked("Falta la configuración de iOS");
    // Booking spends the team's budget, so it never happens by default.
    if (process.env.QA_IOS_ALLOW_CHARGES !== "1")
      throw new Blocked(
        "El iPhone en la nube tiene costo. Para usarlo, definí QA_IOS_ALLOW_CHARGES=1",
      );
    const minutes = Number(process.env.QA_IOS_MINUTES ?? 3);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 15)
      throw new Blocked("QA_IOS_MINUTES tiene que ser un entero de 1 a 15");

    const device = await bookIphone(minutes, !!config.app, signal);
    let recording = false;
    let closing: Promise<{ video: boolean }> | undefined;
    const close = () =>
      (closing ??= (async () => {
        let video = false;
        try {
          if (recording) {
            const { base64 } = await device.act(
              { type: "record", state: "stop" },
              AbortSignal.timeout(15_000),
            );
            await writeFile(videoPath, Buffer.from(base64, "base64"));
            video = await playable(videoPath);
          }
        } catch {
          // Without a video the evidence is incomplete, but always release.
        }
        await device.release();
        return { video };
      })());

    try {
      const read = async (type: "elements" | "info") => {
        const { base64 } = await device.act({ type });
        return JSON.parse(Buffer.from(base64, "base64").toString());
      };
      const info = await read("info");
      const width = Math.round(info.screenWidth),
        height = Math.round(info.screenHeight);
      if (!(width > 0) || !(height > 0))
        throw new Blocked("El iPhone no informó el tamaño de la pantalla");
      const screen = { left: 0, top: 0, right: width, bottom: height };

      if (config.app)
        await device.act({
          type: "install-url",
          url: config.app.url,
          appId: config.app.bundleId,
        });
      await device.act({ type: "record", state: "start" });
      recording = true;
      const videoStartedAt = Date.now();
      const launch = async () => {
        await device.act({
          type: "launch",
          appId: config.app?.bundleId ?? safari,
        });
        if (config.url) await device.act({ type: "open-url", url: config.url });
      };
      await launch();

      const find = async (l: Locator) =>
        search(await read("elements"), screen, l);
      const center = (b: Box) => ({
        x: Math.floor((b.left + b.right) / 2),
        y: Math.floor((b.top + b.bottom) / 2),
      });
      const tap = async (l: Locator) => {
        const [item] = await find(l);
        if (!item) throw new Blocked(`No se encontró ${l.value}`);
        await device.act({ type: "tap", ...center(item) });
      };

      const session: Session = {
        environment: {
          platform: "ios",
          kind: "simulator",
          os: "iOS",
          engine: config.url ? "Safari" : "iOS Simulator",
          device: String(info.model ?? "iPhone"),
          locale: "not reported",
          viewport: { width, height },
        },
        videoStartedAt,
        close,
        async screenshot(path) {
          const { base64 } = await device.act({ type: "screen" });
          await writeFile(path, Buffer.from(base64, "base64"));
        },
        async observe(o) {
          const items = await find(o.on);
          if (o.type === "visible") return items.length > 0;
          if (o.type === "count") return items.length;
          if (o.type === "firstInView")
            items.sort((a, b) => a.top - b.top || a.left - b.left);
          const node = items[0]?.node;
          if (!node) return null;
          const label = text(node.AXLabel) ?? null,
            value = text(node.AXValue) ?? null;
          return o.type === "value" ? value : label || value;
        },
        async act(a) {
          switch (a.type) {
            case "goto": {
              if (!config.url)
                throw new Blocked("Solo se puede abrir una ruta en una web");
              const url = new URL(a.path, config.url);
              if (url.origin !== new URL(config.url).origin)
                throw new Blocked(
                  "La ruta sale de la app que se está probando",
                );
              await device.act({ type: "open-url", url: url.href });
              break;
            }
            case "relaunch":
              await launch();
              break;
            case "back":
              throw new Blocked(
                "El iPhone no tiene botón atrás. Usá tap sobre el botón de la app",
              );
            case "press":
              await device.act({
                type: "press-key",
                key: keys[a.key] ?? a.key.toLowerCase(),
              });
              break;
            case "scroll": {
              const [box] = a.on ? await find(a.on) : [screen];
              if (!box) throw new Blocked(`No se encontró ${a.on!.value}`);
              const side =
                a.direction === "up" || a.direction === "down"
                  ? box.bottom - box.top
                  : box.right - box.left;
              for (let left = a.screens; left > 0; left -= 1)
                await device.act({
                  type: "scroll",
                  direction: a.direction,
                  amount: Math.max(
                    1,
                    Math.round(side * Math.min(left, 1) * 0.8),
                  ),
                  ...center(box),
                });
              break;
            }
            case "waitFor": {
              const end = Date.now() + a.timeoutMs;
              do {
                const visible = (await find(a.on)).length > 0;
                if (visible === (a.state === "visible")) return;
                await delay(300, undefined, { signal });
              } while (Date.now() < end);
              throw new Blocked(`No se cumplió la espera por ${a.on.value}`);
            }
            default:
              await tap(a.on);
              if (a.type === "tap") break;
              await device.act({
                type: "press-key",
                key: "a",
                modifier: "command",
              });
              await device.act({ type: "press-key", key: "backspace" });
              if (a.type === "fill" && a.text)
                await device.act({ type: "type", text: a.text });
          }
        },
      };
      return session;
    } catch (e) {
      await close();
      throw e instanceof Blocked || signal.aborted
        ? e
        : new Blocked("No se pudo preparar el iPhone");
    }
  },
};
