// A Round's battery level, reported on each config poll (docs/device-api.md, "Battery"; contract
// #126). The switch's row has the last one; every one is kept for 30 days (lib/switch-reports-db.ts). The switch leaves it out with no battery or with a
// computer on USB; it cannot see a plain charger, so on one the level can read too high.

export const BATTERY_LOW = 20;
export const BATTERY_EMPTY = 10;

/** The poll's `battery`: an integer 0 to 100, anything else is none. */
export function parseBattery(params: URLSearchParams): number | null {
  const value = (params.get("battery") ?? "").trim();
  if (!/^\d{1,3}$/.test(value)) return null;
  const n = Number(value);
  return n <= 100 ? n : null;
}

/** The stored `battery_pct` of a `switches` row. */
export function batteryOfRow(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 100 ? n : null;
}

/** Text color of the icon and the percentage. */
export function batteryTone(level: number): "text-muted" | "text-warn" | "text-danger" {
  if (level <= BATTERY_EMPTY) return "text-danger";
  return level <= BATTERY_LOW ? "text-warn" : "text-muted";
}

export function batteryLow(level: number | null): level is number {
  return level !== null && level <= BATTERY_LOW;
}

/** 100 is also what the switch reads on a charger, with or without a battery. */
export function batteryText(level: number): string {
  return level === 100 ? "Full or on USB power" : `${level}%`;
}

/** For a switch that is offline: its battery is the likely reason. Null when it was not low. */
export function batteryOfflineText(level: number | null): string | null {
  return batteryLow(level) ? `Its battery was at ${level}% at the last check-in. Charge it.` : null;
}

/**
 * The filled part of the icon's pie. It empties clockwise from the top, like a timer, so what is left
 * always ends at the top. Null when there is nothing to draw.
 */
export function batteryPiePath(level: number, r = 6, c = 12): string | null {
  if (level <= 0) return null;
  if (level >= 100) return `M${c} ${c - r}A${r} ${r} 0 1 1 ${c} ${c + r}A${r} ${r} 0 1 1 ${c} ${c - r}Z`;
  const angle = (1 - level / 100) * 2 * Math.PI;
  const x = (c + r * Math.sin(angle)).toFixed(2);
  const y = (c - r * Math.cos(angle)).toFixed(2);
  return `M${c} ${c}L${x} ${y}A${r} ${r} 0 ${level > 50 ? 1 : 0} 1 ${c} ${c - r}Z`;
}
