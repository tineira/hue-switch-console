// When a switch checks in next, from the `next_poll_at` the console handed it (X-Poll-Sec,
// docs/device-api.md). Idle switches check in on shared :00/:30 slots (TIN-1359).

/** A switch whose last check-in was this close to the next one is on the 30 s fast poll. */
const FAST_POLL_GAP_MS = 60_000;
/** For this long after the expected time it reads "due now", not late. */
const DUE_GRACE_MS = 2 * 60_000;

export type NextCheckIn = {
  /** "in about 18 min", "in under a minute", "due now", "was due 12 min ago". */
  text: string;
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
  const fast = last !== null && next - last <= FAST_POLL_GAP_MS;
  const ahead = next - nowMs;
  if (ahead > 0) {
    const min = Math.round(ahead / 60_000);
    return { text: min < 1 ? "in under a minute" : `in about ${min} min`, fast };
  }
  if (-ahead <= DUE_GRACE_MS) return { text: "due now", fast };
  const late = Math.round(-ahead / 60_000);
  if (late < 60) return { text: `was due ${late} min ago`, fast };
  return { text: `was due ${Math.round(late / 60)} h ago`, fast };
}

/** The details row: the time, and why it is every 30 s when it is. */
export function nextCheckInLine(next: NextCheckIn): string {
  return next.fast ? `${next.text} (every 30 s right now)` : next.text;
}
