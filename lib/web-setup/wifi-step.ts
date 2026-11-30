// Decisions of Setup's Save Wi-Fi step (app/setup/setup-panel.tsx), kept pure for tests.

import type { Huesta } from "@/lib/web-setup/devices";

/** Improv scan results carry an auth flag: `NO` for an open network, `YES` otherwise. */
export function isOpenNetwork(auth: string): boolean {
  return auth.trim().toUpperCase() === "NO";
}

/**
 * Scan without a click, once per connection: the step is open, the port is live, `HUEGET` says
 * no network is saved, nothing else is running and there is no list yet. Firmware without
 * `HUEGET` (no card) keeps the manual Scan only.
 */
export function shouldAutoScan(input: {
  stepOpen: boolean;
  sessionAlive: boolean;
  card: Pick<Huesta, "ssid"> | null;
  busy: boolean;
  listed: boolean;
  tried: boolean;
}): boolean {
  const { stepOpen, sessionAlive, card, busy, listed, tried } = input;
  return stepOpen && sessionAlive && card !== null && card.ssid === "" && !busy && !listed && !tried;
}

/**
 * "Enter a network name yourself" opens by itself when the scan gave no list (a hint says why)
 * and on firmware without `HUEGET`, which may not scan at all.
 */
export function manualEntryOpen(input: { hasCard: boolean; scanHint: string | null }): boolean {
  return !input.hasCard || input.scanHint !== null;
}

/**
 * Which line opens the step: the scan running, a list to pick from, a scan that gave nothing
 * (manual entry is open), a list still to come by itself, or a Scan to click.
 */
export type WifiIntro = "scanning" | "list" | "nothing" | "coming" | "click";

export function wifiIntro(input: {
  scanning: boolean;
  listed: boolean;
  scanHint: string | null;
  listsByItself: boolean;
}): WifiIntro {
  if (input.scanning) return "scanning";
  if (input.listed) return "list";
  if (input.scanHint !== null) return "nothing";
  return input.listsByItself ? "coming" : "click";
}
