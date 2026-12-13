const profiles = [
  ["macOS", 1280, 800, "desktop", "mac"],
  ["Windows", 1536, 960, "desktop", "dell"],
  ["Linux", 1440, 900, "desktop", "thinkpad"],
  ["iPhone", 393, 852, "phone", "iphone"],
  ["iPad", 820, 1180, "tablet", "ipad"],
  ["Android", 360, 780, "phone", "galaxy"],
  ["Android tablet", 800, 1280, "tablet", "tab"],
  ["Android", 412, 915, "phone", "pixel"],
  ["iPhone", 375, 667, "phone", "se"],
] as const;

type Profile = (typeof profiles)[number];
export interface Device {
  name: string;
  width: number;
  height: number;
  type: Profile[3];
  model: Profile[4];
  index: number;
  selected: boolean;
  card?: HTMLElement;
  stopView?: () => void;
}

export function createDevices(
  slots: string[] | null,
  saved: string | null = null,
): Device[] {
  const types = new Map<string, number>();
  const result: Device[] = [];
  for (const [name, width, height, type, model] of profiles) {
    const count = types.get(name) ?? 0;
    // Deduplicate local profiles, but preserve every bound lease.
    if (slots ? !slots.includes(model) : count > 0) continue;
    types.set(name, count + 1);
    result.push({
      name: count ? name + " " + (count + 1) : name,
      width,
      height,
      type,
      model,
      index: result.length,
      selected: !!slots || result.length < 6,
    });
  }
  const ids = new Set(saved?.split(","));
  if (!slots && result.some((d) => ids.has(d.model)))
    for (const d of result) d.selected = ids.has(d.model);
  return result;
}
export function toggleAll(devices: Device[], live: boolean) {
  const reset = devices.every((d) => d.selected);
  for (const d of devices) d.selected = live || !reset || d.index < 6;
}

export const deviceShell =
  '<div class="shell"><div class="view"></div><span aria-hidden="true"></span></div>';
export const frameAllowance = { desktop: 0.34, phone: 0.054, tablet: 0.09 };
