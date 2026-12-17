// @vitest-environment jsdom
// The Next check-in row and the tab's green dot, rendered (TIN-1363 #2, #3): both read the page's
// shared clock, so the server render and the first client render say the same thing.

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CheckInRows, OnlineDot } from "@/app/switches/check-in-row";
import { formatWhen, nextCheckIn } from "@/lib/check-in";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const NOW = Date.parse("2026-12-03T22:42:00Z");
const iso = (offsetSec: number) => new Date(NOW + offsetSec * 1000).toISOString();

function rows(lastSeenAt: string | null, nextPollAt: string | null, nowMs = NOW) {
  render(
    <dl>
      <CheckInRows lastSeenAt={lastSeenAt} next={lastSeenAt ? nextCheckIn(nextPollAt, lastSeenAt, nowMs) : null} nowMs={nowMs} />
    </dl>,
  );
  const terms = screen.getAllByRole("term").map((el) => el.textContent);
  const values = screen.getAllByRole("definition").map((el) => el.textContent);
  return Object.fromEntries(terms.map((term, i) => [term, values[i]]));
}

describe("CheckInRows", () => {
  it("shows Last and Next check-in for a switch that checked in", () => {
    expect(rows(iso(-12 * 60), iso(18 * 60 + 20))).toEqual({
      "Last check-in": "12 min ago",
      "Next check-in": "in about 18 min",
    });
  });

  it("says when it checks in every 30 s", () => {
    expect(rows(iso(-10), iso(20))["Next check-in"]).toBe("in under a minute (every 30 s right now)");
  });

  it("a switch never seen has no Next check-in row", () => {
    expect(rows(null, iso(20))).toEqual({ "Last check-in": "Never" });
  });

  it("no next time known yet", () => {
    expect(rows(iso(-60), null)["Next check-in"]).toBe("Not known yet");
  });

  it("reads the shared clock, not the browser's: a later Date.now() changes nothing", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW + 5 * 60_000); // the browser is 5 min ahead of the render clock
    expect(rows(iso(-90), iso(20))["Last check-in"]).toBe("2 min ago");
    expect(formatWhen(iso(-90), NOW)).toBe("2 min ago");
  });
});

describe("OnlineDot", () => {
  it("labels the dot with the next check-in", () => {
    render(<OnlineDot next={nextCheckIn(iso(18 * 60), iso(-12 * 60), NOW)} />);
    expect(screen.getByRole("img", { name: "Online · next check-in in about 18 min" })).toBeTruthy();
  });

  it("just Online when the next time isn't known", () => {
    render(<OnlineDot next={null} />);
    expect(screen.getByRole("img", { name: "Online" })).toBeTruthy();
  });
});
