// Restart a switch from the console (contract #125, docs/device-api.md, § `restart`). Pure helpers,
// safe on the client.

import { agoText, minutesSince } from "@/lib/ago";
import { compareVersions } from "@/lib/web-setup/devices";

/** The first release of each product that takes `restart` from its poll. */
export const RESTART_MIN_FIRMWARE = { simple: "0.12.0", round: "0.20.0" } as const;

/** The running firmware takes `restart`. */
export function restartFirmware(row: { product: string; firmware: string | null }): boolean {
  if (row.product !== "simple" && row.product !== "round") return false;
  const cmp = compareVersions(row.firmware ?? "", RESTART_MIN_FIRMWARE[row.product]);
  return cmp === 0 || cmp === 1;
}

/**
 * The console can ask this switch to restart: its firmware takes it, and it has said which start
 * it is on (`boot`), which is what makes one request restart it only once.
 */
export function restartCapable(row: {
  product: string;
  firmware: string | null;
  boot: string | null;
}): boolean {
  return row.boot !== null && restartFirmware(row);
}

/** How long Switches says a switch restarted. */
const RESTARTED_SHOWN_MIN = 60;

/** The line under the switch's name; null when there is nothing to say. */
export function restartLine(input: {
  requestedAt: string | null;
  restartedAt: string | null;
  /** "in about 18 min" while the next check-in is ahead, else null. */
  checkInUntil: string | null;
  nowMs: number;
}): { state: "waiting" | "done"; text: string } | null {
  if (input.requestedAt) {
    const when = input.checkInUntil ? ` (${input.checkInUntil})` : "";
    return { state: "waiting", text: `Restarts at its next check-in${when}.` };
  }
  const min = minutesSince(input.restartedAt, input.nowMs);
  if (min === null || min >= RESTARTED_SHOWN_MIN) return null;
  return { state: "done", text: `Restarted ${agoText(min)}.` };
}
