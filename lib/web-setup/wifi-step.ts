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
 * The automatic scan counts as tried only when it gets past the busy guard and the port
 * is still open. A scan that returns at once can run on a later turn.
 */
export function scanReallyStarts(input: { busy: boolean; sessionAlive: boolean }): boolean {
  return !input.busy && input.sessionAlive;
}

/**
 * "Enter a network name yourself" opens by itself when the scan gave no list (a hint says why)
 * and on firmware without `HUEGET`, which may not scan at all.
 */
export function manualEntryOpen(input: { hasCard: boolean; scanHint: string | null }): boolean {
  return !input.hasCard || input.scanHint !== null;
}

/** The summary of the collapsed network-name field. */
export const MANUAL_ENTRY_TITLE = "Enter a network name yourself";

/**
 * Which line opens the step: the scan running, a list to pick from, a scan that gave nothing
 * (manual entry may be open or collapsed), a list still to come by itself, or a Scan to click.
 */
export type WifiIntro =
  | "scanning"
  | "list"
  | "nothing-open"
  | "nothing-closed"
  | "coming"
  | "click";

export function wifiIntro(input: {
  scanning: boolean;
  listed: boolean;
  scanHint: string | null;
  listsByItself: boolean;
  /** Whether "Enter a network name yourself" is open. Read only when the scan found nothing. */
  manualOpen: boolean;
}): WifiIntro {
  if (input.scanning) return "scanning";
  if (input.listed) return "list";
  if (input.scanHint !== null) return input.manualOpen ? "nothing-open" : "nothing-closed";
  return input.listsByItself ? "coming" : "click";
}

/**
 * Words around `MANUAL_ENTRY_TITLE` when the scan found nothing.
 * Open: the field is already showing. Closed: the line says to open it.
 */
export function nothingFoundParts(manualOpen: boolean): { before: string; after: string } {
  if (manualOpen) {
    return {
      before: "Type your 2.4 GHz network's name and password under ",
      after: " and click ",
    };
  }
  return {
    before: "Open ",
    after: ", type your 2.4 GHz network's name and password, and click ",
  };
}
