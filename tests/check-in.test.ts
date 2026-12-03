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
      fast: false,
    });
    expect(nextCheckIn(iso(20), iso(-29 * 60), NOW)).toEqual({ text: "in under a minute", fast: false });
  });

  it("marks the 30 s fast poll", () => {
    const next = nextCheckIn(iso(20), iso(-10), NOW);
    expect(next).toEqual({ text: "in under a minute", fast: true });
    expect(nextCheckInLine(next!)).toBe("in under a minute (every 30 s right now)");
    expect(nextCheckInLine({ text: "in about 18 min", fast: false })).toBe("in about 18 min");
  });

  it("reads due now for two minutes, then says how late", () => {
    expect(nextCheckIn(iso(0), iso(-1800), NOW)?.text).toBe("due now");
    expect(nextCheckIn(iso(-119), iso(-1800), NOW)?.text).toBe("due now");
    expect(nextCheckIn(iso(-12 * 60), iso(-42 * 60), NOW)?.text).toBe("was due 12 min ago");
    expect(nextCheckIn(iso(-3 * 3600), iso(-4 * 3600), NOW)?.text).toBe("was due 3 h ago");
  });

  it("does not call it fast without a last check-in", () => {
    expect(nextCheckIn(iso(20), null, NOW)?.fast).toBe(false);
  });
});
