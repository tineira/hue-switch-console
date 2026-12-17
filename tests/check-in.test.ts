import { describe, expect, it } from "vitest";
import { nextCheckIn, nextCheckInLine } from "@/lib/check-in";

const NOW = Date.parse("2026-12-03T22:42:00Z");
const iso = (offsetSec: number) => new Date(NOW + offsetSec * 1000).toISOString();

describe("nextCheckIn", () => {
  it("is null without a parseable next time", () => {
    expect(nextCheckIn(null, iso(-60), NOW)).toBeNull();
    expect(nextCheckIn(undefined, iso(-60), NOW)).toBeNull();
    expect(nextCheckIn("not a date", iso(-60), NOW)).toBeNull();
  });

  it("counts down to an idle slot", () => {
    // Last check-in 12 min ago, next on the :00 slot 18 min from now.
    expect(nextCheckIn(iso(18 * 60 + 20), iso(-12 * 60), NOW)).toEqual({
      text: "in about 18 min",
      ahead: true,
      fast: false,
    });
    expect(nextCheckIn(iso(20), iso(-29 * 60), NOW)).toEqual({
      text: "in under a minute",
      ahead: true,
      fast: false,
    });
  });

  it("reads under a minute below 60 s, then rounds to minutes", () => {
    expect(nextCheckIn(iso(59), iso(-1800), NOW)?.text).toBe("in under a minute");
    expect(nextCheckIn(iso(45), iso(-1800), NOW)?.text).toBe("in under a minute");
    expect(nextCheckIn(iso(60), iso(-1800), NOW)?.text).toBe("in about 1 min");
    expect(nextCheckIn(iso(89), iso(-1800), NOW)?.text).toBe("in about 1 min");
    expect(nextCheckIn(iso(91), iso(-1800), NOW)?.text).toBe("in about 2 min");
  });

  it("marks the 30 s fast poll from the exact gap", () => {
    const next = nextCheckIn(iso(20), iso(-10), NOW);
    expect(next).toEqual({ text: "in under a minute", ahead: true, fast: true });
    expect(nextCheckInLine(next!)).toBe("in under a minute (every 30 s right now)");
    expect(nextCheckInLine({ text: "in about 18 min", ahead: true, fast: false })).toBe("in about 18 min");
    // Idle delays are at least 30 s, rounded up to whole seconds: a 31 s gap is idle, not fast.
    expect(nextCheckIn(iso(21), iso(-10), NOW)?.fast).toBe(false);
    expect(nextCheckIn(iso(22), iso(-10), NOW)?.fast).toBe(false);
    expect(nextCheckIn(iso(40), iso(-10), NOW)?.fast).toBe(false);
    // The boundary: exactly 30.000 s is the fast poll (an idle delay is never 30 s, see
    // tests/poll-slots.test.ts); 31 s, the idle delay for a slot exactly 30 s away, is idle.
    expect(nextCheckIn(new Date(NOW + 20_000).toISOString(), new Date(NOW - 10_000).toISOString(), NOW)?.fast).toBe(true);
    expect(nextCheckIn(new Date(NOW + 21_000).toISOString(), new Date(NOW - 10_000).toISOString(), NOW)?.fast).toBe(false);
    // A next time before the last check-in (re-registered) is not fast.
    expect(nextCheckIn(iso(20), iso(50), NOW)?.fast).toBe(false);
  });

  it("drops the fast mark once the check-in is due", () => {
    const next = nextCheckIn(iso(-5), iso(-35), NOW);
    expect(next).toEqual({ text: "due now", ahead: false, fast: false });
    expect(nextCheckInLine(next!)).toBe("due now");
  });

  it("reads due now for two minutes, then says how late", () => {
    expect(nextCheckIn(iso(0), iso(-1800), NOW)).toEqual({ text: "due now", ahead: false, fast: false });
    expect(nextCheckIn(iso(-120), iso(-1800), NOW)?.text).toBe("due now");
    expect(nextCheckIn(iso(-121), iso(-1800), NOW)?.text).toBe("was due 2 min ago");
    expect(nextCheckIn(iso(-12 * 60), iso(-42 * 60), NOW)?.text).toBe("was due 12 min ago");
    expect(nextCheckIn(iso(-59 * 60), iso(-89 * 60), NOW)?.text).toBe("was due 59 min ago");
    expect(nextCheckIn(iso(-3 * 3600), iso(-4 * 3600), NOW)?.text).toBe("was due 3 h ago");
  });

  it("does not call it fast without a last check-in", () => {
    expect(nextCheckIn(iso(20), null, NOW)?.fast).toBe(false);
  });
});
