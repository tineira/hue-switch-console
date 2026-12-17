// @vitest-environment jsdom
// The line under a switch's name on a failed Wi-Fi update, before and after Try again (TIN-1791).
// Try again offers the same release again; the console keeps the failure, so the switch reads as
// `offered` with the last error, and the line still says it waits out its hour.

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { OtaLine } from "@/app/switches/ota-line";
import { OTA_RETRY_MS, otaStatus } from "@/lib/ota";
import { clockText } from "@/lib/wifi-home";

afterEach(cleanup);

const FAILED_AT = "2026-12-17T13:05:00.000Z";
const FAILED_MS = Date.parse(FAILED_AT);
const OFFERED_AT = "2026-12-17T12:00:00.000Z";

function line(offeredAt: string, nowMs: number, mounted = true, error = "connect", latest = "0.9.1") {
  const row = {
    firmware: "0.9.0",
    ota_offered_at: offeredAt,
    ota_error_at: FAILED_AT,
    ota_error_version: "0.9.1",
  };
  const { container } = render(
    <OtaLine
      status={otaStatus(row, latest)}
      latest={latest}
      firmware="0.9.0"
      error={error}
      errorAt={FAILED_AT}
      errorVersion={row.ota_error_version}
      nowMs={nowMs}
      mounted={mounted}
      checkInUntil="in under a minute"
      round={false}
    />,
  );
  return container.textContent;
}

describe("OtaLine", () => {
  const retryAt = clockText(new Date(FAILED_MS + OTA_RETRY_MS), FAILED_MS);

  it("a failed update names the retry time in the viewer's zone", () => {
    expect(line(OFFERED_AT, FAILED_MS + 60_000)).toContain(
      `tries again at its first check-in after about ${retryAt}. Try again can't make it try sooner.`,
    );
  });

  it("right after Try again, inside the hour, it still says the switch waits", () => {
    const now = FAILED_MS + 5 * 60_000;
    const text = line(new Date(now).toISOString(), now);
    expect(text).toContain("The last try at 0.9.1 didn't finish: could not reach the console.");
    expect(text).toContain(`after about ${retryAt}. Offering it again can't make it try sooner.`);
    expect(text).toContain("A restart makes it try at its next check-in");
    expect(text).not.toContain("installs 0.9.1 when it next checks in");
  });

  it("after Try again on a corrupted image, it says only a restart helps", () => {
    const now = FAILED_MS + 3 * OTA_RETRY_MS;
    expect(line(new Date(now).toISOString(), now, true, "sha")).toContain(
      "tries again only after it restarts: turn its power off for a few seconds. " +
        "Offering it again can't make it try sooner.",
    );
  });

  it("after the hour, Try again reads as today: it installs at the next check-in", () => {
    const now = FAILED_MS + OTA_RETRY_MS + 60_000;
    expect(line(new Date(now).toISOString(), now)).toBe(
      "The switch installs 0.9.1 when it next checks in (in under a minute), then restarts. " +
        "Its buttons keep working until then.",
    );
  });

  it("once a newer release is current, a failure of the older one neither waits nor names it", () => {
    // 0.9.1 failed (sha, blocked until restart for 0.9.1 only); 0.9.2 is now current and offered.
    for (const error of ["connect", "sha"]) {
      expect(line(OFFERED_AT, FAILED_MS + 60_000, true, error, "0.9.2")).toBe(
        "The switch installs 0.9.2 when it next checks in (in under a minute), then restarts. " +
          "Its buttons keep working until then.",
      );
    }
  });

  it("the server render leaves the time of day out", () => {
    expect(line(OFFERED_AT, FAILED_MS, false)).toContain(
      "tries again at its first check-in about an hour after it failed.",
    );
  });
});
