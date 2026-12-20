import { playable } from "./video.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir, release } from "node:os";
import { join } from "node:path";
import {
  chromium,
  firefox,
  webkit,
  devices,
  type Page,
  type BrowserContext,
  type Video,
} from "playwright";
import {
  Blocked,
  type Driver,
  type Locator,
  type Observation,
  type Scalar,
} from "./contract.js";
import { watchPage } from "./watch-page.js";
import type { Live } from "./watch.js";

function locate(page: Page, l: Locator) {
  const { exact, value, name, nth } = l;
  const match = () => {
    switch (l.by) {
      case "role":
        return page.getByRole(value as Parameters<Page["getByRole"]>[0], {
          name,
          exact,
        });
      case "text":
        return page.getByText(value, { exact });
      case "label":
        return page.getByLabel(value, { exact });
      case "testId":
        return page.getByTestId(value);
      case "css":
        return page.locator(value);
      case "resourceId":
        return page.locator("[id=" + JSON.stringify(value) + "]");
    }
  };
  const result = match();
  return nth === undefined ? result : result.nth(nth);
}

async function observe(page: Page, o: Observation): Promise<Scalar> {
  try {
    const matches = locate(page, o.on);
    switch (o.type) {
      case "count":
        return await matches.count();
      case "visible":
        return await matches.first().isVisible();
      case "text":
        return await matches.evaluateAll(
          (nodes) => nodes[0]?.textContent?.trim() ?? null,
        );
      case "value":
        return await matches.evaluateAll(
          (nodes) => (nodes[0] as HTMLInputElement | undefined)?.value ?? null,
        );
      case "firstInView":
        return await matches.evaluateAll((nodes) => {
          let first: string | null = null,
            top = Infinity;
          for (const node of nodes) {
            const r = node.getBoundingClientRect();
            if (r.top >= top || getComputedStyle(node).visibility !== "visible")
              continue;
            let x = 0,
              y = 0,
              right = innerWidth,
              bottom = innerHeight;
            for (let p = node.parentElement; p; p = p.parentElement) {
              const s = getComputedStyle(p),
                b = p.getBoundingClientRect();
              if (s.overflowY !== "visible") {
                y = Math.max(y, b.top + p.clientTop);
                bottom = Math.min(bottom, b.top + p.clientTop + p.clientHeight);
              }
              if (s.overflowX !== "visible") {
                x = Math.max(x, b.left + p.clientLeft);
                right = Math.min(right, b.left + p.clientLeft + p.clientWidth);
              }
            }
            if (
              Math.min(bottom, r.bottom) > Math.max(y, r.top) &&
              Math.min(right, r.right) > Math.max(x, r.left)
            ) {
              top = r.top;
              first = node.textContent?.trim() ?? null;
            }
          }
          return first;
        });
    }
  } catch {
    throw new Blocked("No se pudo consultar la página");
  }
}

function blocked(error: unknown, signal: AbortSignal, what: string) {
  return new Blocked(
    signal.aborted
      ? "Prueba cancelada"
      : what +
          (String(error).includes("Timeout")
            ? " (se agotó el tiempo de espera)"
            : ""),
  );
}

export const web: Driver = {
  platform: "web",
  open: (input) => browserDriver.open(input),
};

export function localWeb(origin: string, token: string, live?: Live): Driver {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
    throw new Blocked("Solo localhost");
  return {
    platform: "web",
    open: (input) => browserDriver.open(input, { origin, token, live }),
  };
}

const browserDriver = {
  async open(
    { app, target, signal, videoPath }: Parameters<Driver["open"]>[0],
    local?: { origin: string; token: string; live?: Live },
  ): ReturnType<Driver["open"]> {
    const launch = app.launch.web;
    if (!launch || !target.startsWith("web-"))
      throw new Blocked(
        "Falta la configuración web o el destino no es compatible",
      );
    if (signal.aborted) throw new Blocked("Prueba cancelada");
    const engine =
      target === "web-firefox"
        ? firefox
        : target === "web-webkit" || target === "web-iphone"
          ? webkit
          : chromium;
    const profile =
      target === "web-iphone"
        ? "iPhone 13"
        : target === "web-pixel"
          ? "Pixel 5"
          : undefined;
    const options = profile
      ? devices[profile]
      : target === "web-compact"
        ? {
            viewport: { width: 320, height: 640 },
            isMobile: true,
            hasTouch: true,
          }
        : { viewport: { width: 1280, height: 800 } };
    const locale = "en-US",
      viewport = options.viewport;
    const browser = await engine.launch().catch((e) => {
      throw blocked(e, signal, "No se pudo iniciar el navegador");
    });
    let context: BrowserContext | undefined,
      video: Video | null = null,
      dir: string | undefined;
    let closing: Promise<{ video: boolean }> | undefined;
    let watch: ReturnType<typeof watchPage> | undefined;
    async function finish() {
      signal.removeEventListener("abort", abort);
      watch?.close();
      try {
        await context?.close();
        if (!video) return { video: false };
        await video.saveAs(videoPath);
        if (local) await browser.close();
        return { video: await playable(videoPath) };
      } catch {
        return { video: false };
      } finally {
        if (browser.isConnected()) await browser.close().catch(() => {});
        if (dir)
          await rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    }
    function close() {
      return (closing ??= finish());
    }
    function abort() {
      void close();
    }
    try {
      dir = await mkdtemp(join(tmpdir(), "qa-web-"));
      signal.addEventListener("abort", abort, { once: true });
      signal.throwIfAborted();
      context = await browser.newContext({
        ...options,
        ...(local && { serviceWorkers: "block" as const }),
        locale,
        recordVideo: { dir, size: viewport },
      });
      if (local) {
        await context.route("**/*", (route) =>
          new URL(route.request().url()).origin === local.origin
            ? route.continue({
                headers: {
                  ...route.request().headers(),
                  "x-shiply-test": local.token,
                },
              })
            : route.abort(),
        );
        await context.routeWebSocket("**/*", (socket) => socket.close());
      }
      context.setDefaultTimeout(5000);
      const page = await context.newPage();
      const videoStartedAt = Date.now();
      video = page.video();
      const navigation = {
        waitUntil: "domcontentloaded" as const,
        timeout: 30000,
      };
      await page.goto(launch.url, navigation);
      if (local?.live)
        watch = watchPage(
          target,
          local.live,
          {
            capture: () =>
              page.screenshot({
                type: "jpeg",
                quality: 45,
                scale: "css",
                timeout: 1000,
              }),
            tap: (x, y) =>
              page.mouse.click(
                Math.min(viewport.width - 1, x * viewport.width),
                Math.min(viewport.height - 1, y * viewport.height),
              ),
          },
          signal,
        );
      return {
        environment: {
          platform: "web",
          os: process.platform + " " + release(),
          engine: engine.name() + " " + browser.version(),
          device: profile ?? (target === "web-compact" ? "Compact" : "Desktop"),
          kind:
            profile || target === "web-compact"
              ? "browser-emulation"
              : "browser",
          viewport,
          locale,
        },
        videoStartedAt,
        ...(watch && { betweenSteps: watch.betweenSteps }),
        close,
        observe: (o) => observe(page, o),
        async screenshot(path) {
          await page.screenshot({ path });
        },
        async act(a) {
          try {
            signal.throwIfAborted();
            switch (a.type) {
              case "goto":
                await page.goto(new URL(a.path, launch.url).href, navigation);
                break;
              case "tap":
                await locate(page, a.on).click();
                break;
              case "fill":
                await locate(page, a.on).fill(a.text);
                break;
              case "clear":
                await locate(page, a.on).clear();
                break;
              case "press":
                await page.keyboard.press(a.key);
                break;
              case "back":
                await page.goBack(navigation);
                break;
              case "relaunch":
                await page.reload(navigation);
                break;
              case "waitFor":
                await locate(page, a.on).waitFor({
                  state: a.state,
                  timeout: a.timeoutMs,
                });
                break;
              case "scroll": {
                const el = a.on ? locate(page, a.on) : page.locator(":root");
                await el.evaluate((node, { direction, screens }) => {
                  const e =
                    node === document.documentElement
                      ? (document.scrollingElement ?? node)
                      : node;
                  const delta =
                    screens *
                    (direction === "up" || direction === "left" ? -1 : 1);
                  const horizontal =
                    direction === "left" || direction === "right";
                  e.scrollBy({
                    left: horizontal ? delta * e.clientWidth : 0,
                    top: horizontal ? 0 : delta * e.clientHeight,
                    behavior: "instant",
                  });
                }, a);
                break;
              }
            }
            await page.evaluate(
              () =>
                new Promise<void>((resolve) =>
                  requestAnimationFrame(() =>
                    requestAnimationFrame(() => resolve()),
                  ),
                ),
            );
          } catch (e) {
            throw blocked(
              e,
              signal,
              "on" in a && a.on
                ? "No se pudo usar «" +
                    (a.on.name ?? a.on.value).slice(0, 90) +
                    "»"
                : "No se pudo completar la acción",
            );
          }
        },
      };
    } catch (e) {
      await close();
      throw blocked(e, signal, "No se pudo abrir la aplicación");
    }
  },
};
