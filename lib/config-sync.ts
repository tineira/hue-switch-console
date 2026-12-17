// Config sync: how often a switch polls and whether it runs the current revision
// (docs/archive/specs/config-sync.md).

export type ConfigStatus = "current" | "pending" | "not_applied" | "ahead" | "unknown";

/** Poll intervals the console hands out. The firmware clamps to 30–3600 s. */
export const POLL_FAST_SEC = 30;
/** The shortest delay the firmware accepts; an idle slot closer than this is skipped. */
export const POLL_MIN_SEC = 30;
/**
 * Idle switches poll on shared slots (UTC :00 and :30), not each on its own phase, so the
 * database wakes once per slot however many switches there are (Neon scales to zero after
 * 5 min idle; TIN-1359).
 */
export const POLL_SLOT_SEC = 1800;
/** Each switch's fixed offset inside the slot is 0 to this − 1 s, so they don't arrive together. */
export const POLL_SPREAD_SEC = 60;

/** How long the Switches area counts as "editing" after a load, heartbeat or save. */
export const EDITING_WINDOW_MIN = 15;
/** The Switches area refreshes statuses (and the editing window) this often while visible. */
export const SYNC_REFRESH_MS = 30 * 1000;

/** The `rev` query parameter; null when missing or not a non-negative integer. */
export function parseReportedRev(raw: string | null): number | null {
  if (raw === null || !/^\d{1,9}$/.test(raw)) return null;
  return Number(raw);
}

/** A switch's fixed offset inside each idle slot, from its MAC (FNV-1a), 0 to POLL_SPREAD_SEC − 1. */
export function slotOffsetSec(mac: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < mac.length; i++) {
    hash ^= mac.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % POLL_SPREAD_SEC;
}

/**
 * Seconds until the switch's next idle slot (slot start + its offset) that is at least
 * POLL_MIN_SEC away: 31 to 1830 s. Each poll recomputes it, so the board's clock drift
 * never adds up. Never exactly POLL_FAST_SEC: Switches tells a fast poll from an idle one by
 * that exact gap between `last_seen_at` and `next_poll_at` (lib/check-in.ts), so an idle slot
 * exactly 30 s away waits one second more (TIN-1363).
 */
export function alignedPollSec(nowMs: number, mac: string): number {
  const nowSec = nowMs / 1000;
  let target = Math.floor(nowSec / POLL_SLOT_SEC) * POLL_SLOT_SEC + slotOffsetSec(mac);
  while (target - nowSec < POLL_MIN_SEC) target += POLL_SLOT_SEC;
  const sec = Math.ceil(target - nowSec);
  return sec === POLL_FAST_SEC ? sec + 1 : sec;
}

export function pollSecFor(input: {
  hasConfig: boolean;
  editingUntil: string | null;
  /** The switch reported an older revision than the one it is being served. */
  behind: boolean;
  /** Normalized MAC: picks the switch's offset inside the idle slot. */
  mac: string;
  now?: number;
}): number {
  if (!input.hasConfig) return POLL_FAST_SEC;
  const now = input.now ?? Date.now();
  if (input.editingUntil && Date.parse(input.editingUntil) > now) return POLL_FAST_SEC;
  if (input.behind) return POLL_FAST_SEC;
  return alignedPollSec(now, input.mac);
}

export function configStatus(row: {
  rev: number;
  applied_rev: number | null;
  apply_failed: boolean;
}): ConfigStatus {
  if (row.applied_rev === null) return "unknown";
  if (row.applied_rev > row.rev) return "ahead";
  if (row.applied_rev === row.rev) return "current";
  if (row.apply_failed) return "not_applied";
  return "pending";
}
