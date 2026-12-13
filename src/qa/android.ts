import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { playable } from "./video.js";
import { writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import {
  Blocked,
  type Driver,
  type Locator,
  type Session,
} from "./contract.js";

const exec = promisify(execFile);
function failure(e: unknown, signal: AbortSignal, operation: string) {
  if (signal.aborted) return new Blocked("Intento cancelado");
  // Avoid including typed text or a pairing URL from execFile's command line.
  const detail =
    e instanceof Error && "stderr" in e
      ? String(e.stderr).trim().split("\n")[0].slice(0, 120)
      : "";
  return new Blocked(
    "No se pudo " + operation + (detail ? " — " + detail : ""),
  );
}
const quote = (arg: string | number) =>
  "'" + String(arg).replaceAll("'", "'\\''") + "'";
type Box = { left: number; top: number; right: number; bottom: number };
type Item = Box & { attrs: Record<string, string> };
function nodes(xml: string, viewport: Box) {
  const result: Item[] = [];
  const stack = [viewport];
  for (const [tag] of xml.matchAll(/<\/?node\b[^>]*>/g)) {
    if (tag.startsWith("</")) {
      stack.pop();
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const [, key, value] of tag.matchAll(/([\w-]+)="([^"]*)"/g)) {
      attrs[key] = value.replace(
        /&(lt|gt|amp|apos|quot|#\d+|#x[\da-fA-F]+);/g,
        (_, k: string) =>
          ({ lt: "<", gt: ">", amp: "&", apos: "'", quot: '"' })[k] ??
          String.fromCodePoint(
            k.startsWith("#x") ? parseInt(k.slice(2), 16) : Number(k.slice(1)),
          ),
      );
    }
    const [x, y, r, b] = attrs.bounds?.match(/-?\d+/g)?.map(Number) ?? [];
    const parent = stack.at(-1)!;
    const box = {
      left: Math.max(parent.left, x),
      top: Math.max(parent.top, y),
      right: Math.min(parent.right, r),
      bottom: Math.min(parent.bottom, b),
    };
    if (!tag.endsWith("/>"))
      stack.push(attrs.scrollable === "true" ? box : parent);
    if (
      box.right > box.left &&
      box.bottom > box.top &&
      attrs["visible-to-user"] !== "false"
    )
      result.push({ ...box, attrs });
  }
  return result;
}
function matches({ attrs: a }: Item, l: Locator) {
  const eq = (s: string | undefined, v = l.value) =>
    s != null && (l.exact ? s === v : s.includes(v));
  const label = a["content-desc"],
    id = a["resource-id"],
    cls = a.class?.split(".").at(-1);
  switch (l.by) {
    case "text":
      return eq(a.text);
    case "label":
      return eq(label) || eq(a.hint);
    case "resourceId":
    case "testId":
      return eq(id) || eq(id?.split(":id/").at(-1));
    case "role": {
      const roles: Record<string, string> = {
        Button: "button",
        ImageButton: "button",
        EditText: "textbox",
        CheckBox: "checkbox",
        Switch: "switch",
        TextView: "text",
        ImageView: "img",
        ScrollView: "list",
        RecyclerView: "list",
        RadioButton: "radio",
      };
      return (
        (eq(roles[cls ?? ""]) || eq(cls) || eq(a.class)) &&
        (!l.name || eq(label, l.name) || eq(a.text, l.name))
      );
    }
    case "css":
      return false;
  }
}
// Android sometimes reports Chrome's toolbar and an empty compositor instead
// of the page. Read that tab's accessibility tree, keeping taps on the device.
async function chromeItems(port: string, surface: Box, locator: Locator) {
  const { chromium } = await import("playwright");
  const browser = await chromium.connectOverCDP("http://127.0.0.1:" + port, {
    timeout: 5000,
  });
  try {
    const pages = browser.contexts().flatMap((c) => c.pages());
    const page = pages[0];
    if (
      pages.length !== 1 ||
      !/^https?:/.test(page.url()) ||
      !(await page.evaluate(
        () =>
          document.visibilityState === "visible" &&
          document.readyState !== "loading",
      ))
    )
      throw new Blocked("No se pudo identificar la página activa");
    const client = await page.context().newCDPSession(page);
    const { cssVisualViewport: v } = await client.send("Page.getLayoutMetrics");
    const scale = (surface.right - surface.left) / v.clientWidth;
    const top = surface.bottom - v.clientHeight * scale;
    const { nodes } = await client.send("Accessibility.getFullAXTree");
    if (
      !nodes.some((n) => n.role?.value === "RootWebArea" && n.childIds?.length)
    )
      throw new Blocked("Página inaccesible");
    const roles: Record<string, string> = {
      button: "Button",
      StaticText: "TextView",
      textbox: "EditText",
      checkbox: "CheckBox",
      radio: "RadioButton",
      image: "ImageView",
    };
    const items: Item[] = [];
    for (const n of nodes) {
      const backendNodeId = n.backendDOMNodeId,
        role = n.role?.value;
      if (
        n.ignored ||
        !backendNodeId ||
        role === "RootWebArea" ||
        role === "InlineTextBox"
      )
        continue;
      const attrs: Record<string, string> = {
        class: roles[role] ?? role,
        text: n.name?.value ?? "",
      };
      if (
        locator.by === "testId" ||
        locator.by === "resourceId" ||
        locator.by === "label"
      ) {
        const { node } = await client.send("DOM.describeNode", {
          backendNodeId,
        });
        const a = node.attributes ?? [];
        for (let i = 0; i < a.length; i += 2) {
          if (a[i] === "id") attrs["resource-id"] = a[i + 1];
          if (a[i] === "aria-label") attrs["content-desc"] = a[i + 1];
        }
      }
      if (!matches({ ...surface, attrs }, locator)) continue;
      const { model } = await client.send("DOM.getBoxModel", { backendNodeId });
      const xs = model.border
        .filter((_, i) => !(i % 2))
        .map((x) => surface.left + (x - v.offsetX) * scale);
      const ys = model.border
        .filter((_, i) => i % 2)
        .map((y) => top + (y - v.offsetY) * scale);
      const left = Math.max(surface.left, Math.min(...xs)),
        right = Math.min(surface.right, Math.max(...xs)),
        y = Math.max(top, Math.min(...ys)),
        bottom = Math.min(surface.bottom, Math.max(...ys));
      if (right > left && bottom > y)
        items.push({ attrs, left, right, top: y, bottom });
    }
    return items;
  } finally {
    await browser.close();
  }
}
const chrome = "com.android.chrome";
// Chrome reads these only while it is the emulator's debug app.
const chromeFlags =
  "_ --disable-fre --no-first-run --no-default-browser-check --force-renderer-accessibility --disable-features=Translate";
export const android: Driver = {
  platform: "android",
  async open({ app, signal, videoPath }) {
    const config = app.launch.android;
    if (!config) throw new Blocked("Falta la configuración de Android");
    const { activity, apk, url } = config;
    const pkg = url ? chrome : config.packageName!;
    const reversePorts = new Set(config.reversePorts);
    if (url) {
      const { hostname, port, protocol } = new URL(url);
      if (["localhost", "127.0.0.1"].includes(hostname))
        reversePorts.add(Number(port) || (protocol === "https:" ? 443 : 80));
    }
    const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
    const adb = sdk ? join(sdk, "platform-tools", "adb") : "adb";
    const serial = process.env.ANDROID_SERIAL || "";
    if (!/^emulator-\d+$/.test(serial))
      throw new Blocked("Indicá un emulador en ANDROID_SERIAL");
    if (process.env.QA_DISPOSABLE_EMULATOR !== serial)
      throw new Blocked(
        "Confirmá el emulador descartable en QA_DISPOSABLE_EMULATOR",
      );
    if (apk) {
      const actual = await exec(
        "apkanalyzer",
        ["manifest", "application-id", apk],
        { signal, timeout: 30000 },
      )
        .then(({ stdout }) => stdout.trim())
        .catch(() => null);
      if (!actual || actual !== pkg)
        throw new Blocked(
          "No se pudo confirmar el paquete del APK con apkanalyzer",
        );
    }
    const prefix = ["-s", serial];
    const run = async (args: string[], cleanup = false) =>
      (
        await exec(adb, [...prefix, ...args], {
          signal: cleanup ? undefined : signal,
          timeout: args[0] === "install" ? 120000 : 20000,
          maxBuffer: 16 * 1024 * 1024,
        })
      ).stdout.trim();
    const shell = (...args: (string | number)[]) =>
      run(["shell", args.map(quote).join(" ")]);
    const view = async (address: string) => {
      const output = await shell(
        "am",
        "start",
        "-W",
        "-a",
        "android.intent.action.VIEW",
        "-d",
        address,
        // Reuse one tab instead of opening another.
        ...(url ? ["--es", "com.android.browser.application_id", "qa"] : []),
        "-p",
        pkg,
      );
      if (/Error:|Exception/.test(output))
        throw new Blocked("No se pudo abrir el enlace");
    };
    const launch = async () => {
      if (url) return view(url);
      const output = activity
        ? await shell(
            "am",
            "start",
            "-W",
            "-n",
            activity.includes("/") ? activity : pkg + "/" + activity,
          )
        : await shell(
            "monkey",
            "-p",
            pkg,
            "-c",
            "android.intent.category.LAUNCHER",
            1,
          );
      if (/Error:|Exception|No activities found/.test(output))
        throw new Blocked("No se pudo abrir " + pkg);
    };
    const base = "/data/local/tmp/qa-" + randomUUID();
    const movie = base + ".mp4",
      xml = base + ".xml";
    const ports: string[] = [];
    let recorder: ReturnType<typeof spawn> | undefined,
      finished: Promise<boolean> | undefined,
      stopped = false;
    let closing: ReturnType<Session["close"]> | undefined;
    const close = () => (closing ??= finish());
    const abort = () => {
      void close();
    };
    async function finish() {
      signal.removeEventListener("abort", abort);
      const cleanup = (...args: string[]) => run(args, true).catch(() => null);
      let video = false;
      if (recorder) {
        const early = stopped;
        await cleanup(
          "shell",
          `if [ -f ${base}.pid ]; then kill -2 $(cat ${base}.pid); fi`,
        );
        const timer = setTimeout(() => recorder?.kill(), 8000);
        const ok = await finished;
        clearTimeout(timer);
        if (
          ok &&
          !early &&
          (await cleanup("pull", movie, videoPath)) !== null
        ) {
          video = await playable(videoPath);
        }
        await cleanup("shell", "rm -f " + base + ".pid " + xml + " " + movie);
      }
      if (url) {
        await cleanup("shell", "am clear-debug-app");
        await cleanup("shell", "rm -f /data/local/tmp/chrome-command-line");
      }
      for (const port of ports) await cleanup("reverse", "--remove", port);
      return { video };
    }
    try {
      await mkdir(dirname(videoPath), { recursive: true });
      if (apk) await run(["install", "-r", apk]);
      if (!/Success/.test(await shell("pm", "clear", pkg)))
        throw new Blocked("No se pudieron borrar los datos de " + pkg);
      if (url) {
        await run([
          "shell",
          `echo ${quote(chromeFlags)} > /data/local/tmp/chrome-command-line`,
        ]);
        await shell("am", "set-debug-app", "--persistent", pkg);
        // Otherwise Chrome covers the page to ask for it. Old versions lack it.
        await shell(
          "pm",
          "grant",
          pkg,
          "android.permission.POST_NOTIFICATIONS",
        ).catch(() => null);
      }
      for (const n of reversePorts) {
        const port = "tcp:" + n;
        await run(["reverse", "--no-rebind", port, port]);
        ports.push(port);
      }
      const prop = (k: string) => shell("getprop", k);
      const version = "Android " + (await prop("ro.build.version.release"));
      const browser = url
        ? (await shell("dumpsys", "package", pkg)).match(
            /versionName=(\S+)/,
          )?.[1]
        : undefined;
      const device = await prop("ro.product.model");
      const locale =
        (await prop("persist.sys.locale")) || (await prop("ro.product.locale"));
      const size = (await shell("wm", "size")).match(/\d+x\d+/g)?.at(-1);
      if (!size) throw new Blocked("No se pudo leer el tamaño de pantalla");
      const [width, height] = size.split("x").map(Number);
      const screen = { left: 0, top: 0, right: width, bottom: height };
      const unlimited = (
        await shell("screenrecord", "--help").catch(() => "")
      ).includes("remove the time limit");
      const videoStartedAt = Date.now();
      recorder = spawn(
        adb,
        [
          ...prefix,
          "shell",
          `echo $$ > ${base}.pid; exec screenrecord --time-limit ${unlimited ? 0 : 180} ${movie}`,
        ],
        { stdio: "ignore" },
      );
      finished = new Promise<boolean>((resolve) => {
        recorder!.once("error", () => {
          stopped = true;
          resolve(false);
        });
        recorder!.once("close", (code) => {
          stopped = true;
          resolve(code === 0);
        });
      });
      signal.addEventListener("abort", abort, { once: true });
      await delay(300, undefined, { signal });
      if (stopped) throw new Blocked("No se pudo iniciar la grabación");
      await launch();
      const find = async (l: Locator) => {
        const dump = await run([
          "shell",
          `rm -f ${xml} && uiautomator dump ${xml} >/dev/null && cat ${xml}`,
        ]);
        if (
          !/<hierarchy\b/.test(dump) ||
          !dump.includes("</hierarchy>") ||
          !dump.includes("<node ") ||
          l.by === "css"
        )
          throw new Blocked("No se pudo consultar la pantalla de Android");
        const tree = nodes(dump, screen);
        const items = tree.filter((i) => matches(i, l));
        if (
          url &&
          !tree.some((i) => i.attrs.class === "android.webkit.WebView")
        ) {
          const surface = tree.find(
            (i) =>
              i.attrs.package === chrome &&
              i.attrs.class === "android.view.SurfaceView",
          );
          if (!surface)
            throw new Blocked("No se pudo consultar la página de Chrome");
          const port = await run([
            "forward",
            "tcp:0",
            "localabstract:chrome_devtools_remote",
          ]);
          if (!/^\d+$/.test(port))
            throw new Blocked("Chrome no está disponible");
          try {
            items.push(...(await chromeItems(port, surface, l)));
          } finally {
            await run(["forward", "--remove", "tcp:" + port], true);
          }
        }
        return l.nth === undefined ? items : items.slice(l.nth, l.nth + 1);
      };
      const target = async (l: Locator) => {
        const item = (await find(l))[0];
        if (!item) throw new Blocked("No se encontró " + l.value);
        return item;
      };
      const input = async (...args: (string | number)[]) => {
        await shell("input", ...args);
      };
      const key = (k: string) => input("keyevent", k);
      return {
        environment: {
          platform: "android",
          kind: "emulator",
          os: version,
          engine: browser ? "Chrome " + browser : version,
          device,
          locale,
          viewport: { width, height },
        },
        videoStartedAt,
        close,
        async screenshot(path) {
          const { stdout } = await exec(
            adb,
            [...prefix, "exec-out", "screencap", "-p"],
            { signal, encoding: "buffer", maxBuffer: 32000000 },
          );
          await writeFile(path, stdout);
        },
        async observe(o) {
          const items = await find(o.on).catch(() => {
            throw new Blocked("No se pudo consultar la pantalla de Android");
          });
          if (o.type === "visible") return !!items.length;
          if (o.type === "count") return items.length;
          if (o.type === "firstInView")
            items.sort((a, b) => a.top - b.top || a.left - b.left);
          const a = items[0]?.attrs;
          return a
            ? ((o.type === "value" ? a.text : a.text || a["content-desc"]) ??
                null)
            : null;
        },
        async act(a) {
          try {
            signal.throwIfAborted();
            if (
              stopped ||
              (!unlimited && Date.now() - videoStartedAt >= 180000)
            )
              throw new Blocked(
                "La grabación se detuvo (límite de 180 s en Android antiguo)",
              );
            switch (a.type) {
              case "goto":
                await view(url ? new URL(a.path, url).href : a.path);
                break;
              case "relaunch":
                await shell("am", "force-stop", pkg);
                await launch();
                break;
              case "back":
                await key("BACK");
                break;
              case "press":
                await key(
                  (
                    {
                      Backspace: "DEL",
                      Escape: "ESCAPE",
                      ArrowDown: "DPAD_DOWN",
                      ArrowUp: "DPAD_UP",
                      ArrowLeft: "DPAD_LEFT",
                      ArrowRight: "DPAD_RIGHT",
                    } as Record<string, string>
                  )[a.key] ?? a.key.toUpperCase(),
                );
                break;
              case "waitFor": {
                const end = Date.now() + a.timeoutMs;
                let unreadable: unknown;
                do {
                  // The screen can be unreadable while a page loads.
                  const found = await find(a.on).catch((e) => {
                    signal.throwIfAborted();
                    unreadable = e;
                  });
                  if (found) {
                    unreadable = undefined;
                    if (Boolean(found.length) === (a.state === "visible"))
                      return;
                  }
                  await delay(150, undefined, { signal });
                } while (Date.now() < end);
                if (unreadable) throw unreadable;
                throw new Blocked(`No se cumplió la espera por ${a.on.value}`);
              }
              case "scroll": {
                const b = a.on ? await target(a.on) : screen;
                const x = (b.left + b.right) / 2,
                  y = (b.top + b.bottom) / 2;
                for (let n = a.screens; n > 0; n -= 1) {
                  const scale = Math.min(n, 1) * 0.4;
                  const dx =
                    (a.direction === "right"
                      ? 1
                      : a.direction === "left"
                        ? -1
                        : 0) *
                    (b.right - b.left) *
                    scale;
                  const dy =
                    (a.direction === "down"
                      ? 1
                      : a.direction === "up"
                        ? -1
                        : 0) *
                    (b.bottom - b.top) *
                    scale;
                  await input(
                    "swipe",
                    ...[x + dx, y + dy, x - dx, y - dy].map(Math.round),
                    600,
                  );
                }
                break;
              }
              default: {
                const b = await target(a.on);
                await input(
                  "tap",
                  Math.floor((b.left + b.right) / 2),
                  Math.floor((b.top + b.bottom) / 2),
                );
                if (a.type === "tap") break;
                await input("keycombination", "KEYCODE_CTRL_LEFT", "KEYCODE_A");
                await key("DEL");
                if (a.type === "fill" && a.text)
                  for (const part of a.text.split(/(?<=%)(?=s)/))
                    await input("text", part.replaceAll(" ", "%s"));
              }
            }
          } catch (e) {
            throw e instanceof Blocked
              ? e
              : failure(e, signal, "ejecutar " + a.type);
          }
        },
      };
    } catch (e) {
      await close();
      throw e instanceof Blocked ? e : failure(e, signal, "preparar Android");
    }
  },
};
