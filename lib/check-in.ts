// When a switch checks in next, from the `next_poll_at` the console handed it (X-Poll-Sec,
// docs/device-api.md). Idle switches check in on shared :00/:30 slots (TIN-1359).

/**
 * The fast poll (POLL_FAST_SEC). `last_seen_at` and `next_poll_at` are written in the same
 * statement (recordConfigPoll), so their gap is the X-Poll-Sec that poll got. An idle delay is
 * whole seconds and never exactly 30 s (alignedPollSec answers 31 for a slot exactly 30 s away),
 * so a gap of 30 s is the fast poll; the tolerance only absorbs timestamp precision. A
 * re-registration moves `last_seen_at` alone, so one that lands exactly 30 s before a stored
 * idle deadline reads as fast until the next check-in (display only; TIN-1363 note).
 */
const FAST_POLL_SEC = 30;
const FAST_POLL_TOLERANCE_MS = 500;
/** For this long after the expected time it reads "due now", not late. */
const DUE_GRACE_MS = 2 * 60_000;

export type NextCheckIn = {
  /** "in about 18 min", "in under a minute", "due now", "was due 12 min ago". */
  text: string;
  /** Still ahead of now; false once it is due or late. */
  ahead: boolean;
  /** Checking in every 30 s right now (Switches open, a change on its way, or no config). */
  fast: boolean;
};

function parse(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * The next check-in, read against `nowMs` (the page's shared clock, so server render and
 * hydration agree). Null when the console has no next time for this switch.
 */
export function nextCheckIn(
  nextPollAt: string | null | undefined,
  lastSeenAt: string | null | undefined,
  nowMs: number,
): NextCheckIn | null {
  const next = parse(nextPollAt);
  if (next === null) return null;
  const last = parse(lastSeenAt);
  const ahead = next - nowMs;
  const fast =
    ahead > 0 && last !== null && Math.abs(next - last - FAST_POLL_SEC * 1000) <= FAST_POLL_TOLERANCE_MS;
  if (ahead > 0) {
    const text = ahead < 60_000 ? "in under a minute" : `in about ${Math.round(ahead / 60_000)} min`;
    return { text, ahead: true, fast };
  }
  if (-ahead <= DUE_GRACE_MS) return { text: "due now", ahead: false, fast: false };
  const late = Math.round(-ahead / 60_000);
  if (late < 60) return { text: `was due ${late} min ago`, ahead: false, fast: false };
  return { text: `was due ${Math.round(late / 60)} h ago`, ahead: false, fast: false };
}

/** The details row: the time, and why it is every 30 s when it is. */
export function nextCheckInLine(next: NextCheckIn): string {
  return next.fast ? `${next.text} (every 30 s right now)` : next.text;
}

/** "12 min ago", read against `nowMs`: the page's shared clock, so server render and hydration agree. */
export function formatWhen(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return "Unknown";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return iso;
  const min = Math.round((nowMs - then) / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hr = Math.round(min / 60);
  if (hr < 48) return `${hr} h ago`;
  return new Date(iso).toLocaleString();
}
