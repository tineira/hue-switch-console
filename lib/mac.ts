export function normalizeMac(raw: string): string | null {
  const hex = raw.replace(/[^0-9a-fA-F]/g, "").toLowerCase();
  return hex.length === 12 ? hex : null;
}

export function formatMac(mac: string): string {
  return mac.replace(/../g, (pair) => `${pair}:`).slice(0, -1);
}

/**
 * The link to Setup for one switch (`/setup?mac=`): app/setup/page.tsx reads `mac` back with
 * `normalizeMac` and looks the switch up, so the page opens on that switch.
 */
export function setupHref(mac: string): string {
  return `/setup?mac=${encodeURIComponent(mac)}`;
}
