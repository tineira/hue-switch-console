import { afterEach, describe, expect, it, vi } from "vitest";

// TIN-1791: when a switch tries a failed update again, as both firmwares' ota.h decide
// (otaShouldStart): `kOtaRetryMs` (one hour) after any failure, and never before a restart after
// otaFail(..., block=true): `sha`, and `size` for a wrong announced length.

// A recording stand-in for the SQL client: the statements setOtaOffer and recordConfigPoll send,
// with their values. It does not run SQL.
const captured = vi.hoisted(() => [] as { text: string; values: unknown[] }[]);
vi.mock("@/lib/sql", () => ({
  sql: () =>
    Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        let text = strings[0] ?? "";
        for (let i = 1; i < strings.length; i++) text += `$${i}${strings[i]}`;
        captured.push({ text, values });
        return [];
      },
      { query: async () => [], transaction: async () => [] },
    ),
}));

import { recordConfigPoll, setOtaOffer } from "@/lib/db";
import { OTA_RETRY_MS, otaFailureText, otaRetry, otaStatus, otaWaitText } from "@/lib/ota";
import { clockText } from "@/lib/wifi-home";

afterEach(() => {
  captured.length = 0;
});

const FAILED_AT = "2026-12-17T13:05:00.000Z";
const FAILED_MS = Date.parse(FAILED_AT);
// A fixed clock in UTC, so the expected text does not depend on the machine's time zone.
const utc = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const RESTART_TO_TRY =
  "A restart makes it try at its next check-in: turn its power off for a few seconds.";

describe("otaRetry", () => {
  it("names the time an hour after the failure arrived, inside the hour", () => {
    for (const code of ["heap", "connect", "http", "write", "boot", "other"]) {
      expect(otaRetry(code, FAILED_AT, FAILED_MS + 10 * 60_000, utc)).toEqual({
        text: "tries again at its first check-in after about 14:05",
        waiting: true,
      });
    }
  });

  it("says the next check-in once the hour is over, and stops waiting", () => {
    expect(otaRetry("connect", FAILED_AT, FAILED_MS + OTA_RETRY_MS, utc)).toEqual({
      text: "tries again at its next check-in",
      waiting: false,
    });
  });

  it("leaves the time out before the page knows the viewer's time zone", () => {
    expect(otaRetry("heap", FAILED_AT, FAILED_MS, null).text).toBe(
      "tries again at its first check-in about an hour after it failed",
    );
  });

  it("says only a restart helps after a corrupted image, whatever the time", () => {
    for (const now of [FAILED_MS, FAILED_MS + 5 * OTA_RETRY_MS]) {
      expect(otaRetry("sha", FAILED_AT, now, utc)).toEqual({
        text: "tries again only after it restarts: turn its power off for a few seconds",
        waiting: true,
      });
    }
  });

  it("names both cases for size, which the code alone cannot tell apart, with the time", () => {
    expect(otaRetry("size", FAILED_AT, FAILED_MS, utc)).toEqual({
      text:
        "tries again at its first check-in after about 14:05 if the download was cut off, " +
        "or only after it restarts if the image was the wrong size",
      waiting: true,
    });
    expect(otaRetry("size", FAILED_AT, FAILED_MS + 2 * OTA_RETRY_MS, utc)).toEqual({
      text:
        "tries again at its next check-in if the download was cut off, " +
        "or only after it restarts if the image was the wrong size",
      waiting: true,
    });
  });
});

describe("otaFailureText", () => {
  const base = { latest: "0.9.1", firmware: "0.9.0", errorAt: FAILED_AT, errorVersion: "0.9.1", clock: utc };

  it("failed, inside the hour: the time, and that Try again can't make it sooner", () => {
    expect(otaFailureText({ ...base, status: "failed", code: "connect", nowMs: FAILED_MS })).toBe(
      "The update to 0.9.1 didn't finish: could not reach the console. The switch still runs " +
        "0.9.0 and tries again at its first check-in after about 14:05. Try again can't make it " +
        `try sooner. ${RESTART_TO_TRY}`,
    );
  });

  it("after Try again inside the hour, the offer says the switch still waits", () => {
    expect(otaFailureText({ ...base, status: "offered", code: "connect", nowMs: FAILED_MS })).toBe(
      "The last try at 0.9.1 didn't finish: could not reach the console. The switch tries again " +
        "at its first check-in after about 14:05. Offering it again can't make it try sooner. " +
        RESTART_TO_TRY,
    );
  });

  it("blocked until restart: sha says so, failed and after Try again", () => {
    const at = FAILED_MS + 3 * OTA_RETRY_MS;
    expect(otaFailureText({ ...base, status: "failed", code: "sha", nowMs: at })).toBe(
      "The update to 0.9.1 didn't finish: the downloaded image was corrupted. The switch still " +
        "runs 0.9.0 and tries again only after it restarts: turn its power off for a few seconds. " +
        "Try again can't make it try sooner. After a restart it tries at its next check-in.",
    );
    expect(otaFailureText({ ...base, status: "offered", code: "sha", nowMs: at })).toBe(
      "The last try at 0.9.1 didn't finish: the downloaded image was corrupted. The switch tries " +
        "again only after it restarts: turn its power off for a few seconds. Offering it again " +
        "can't make it try sooner. After a restart it tries at its next check-in.",
    );
  });

  it("after the hour: failed says the next check-in, and an offer says what it says today", () => {
    const at = FAILED_MS + OTA_RETRY_MS + 60_000;
    expect(otaFailureText({ ...base, status: "failed", code: "write", nowMs: at })).toBe(
      "The update to 0.9.1 didn't finish: writing the flash failed. The switch still runs 0.9.0 " +
        "and tries again at its next check-in.",
    );
    expect(otaFailureText({ ...base, status: "offered", code: "write", nowMs: at })).toBeNull();
  });

  it("a failure stored without its release counts as the current release's", () => {
    expect(
      otaFailureText({ ...base, errorVersion: null, status: "failed", code: "connect", nowMs: FAILED_MS }),
    ).toContain("The update to 0.9.1 didn't finish");
  });

  it("a failure of an older release says nothing once a newer one is current", () => {
    // 0.9.1 failed; 0.9.2 is now current. ota.h holds a failure against its version only, so the
    // switch takes 0.9.2 at its next check-in: no wait, no restart, and 0.9.2 did not fail.
    for (const status of ["failed", "offered"] as const) {
      expect(
        otaFailureText({ ...base, latest: "0.9.2", status, code: "connect", nowMs: FAILED_MS }),
      ).toBeNull();
      expect(otaFailureText({ ...base, latest: "0.9.2", status, code: "sha", nowMs: FAILED_MS })).toBeNull();
    }
  });

  it("nothing without a failure", () => {
    expect(otaFailureText({ ...base, status: "offered", code: null, nowMs: FAILED_MS })).toBeNull();
  });

  it("the wait line names what was pressed", () => {
    expect(otaWaitText("boot", "Try again")).toBe(`Try again can't make it try sooner. ${RESTART_TO_TRY}`);
  });
});

describe("clockText", () => {
  it("is the time of day on the same day, with the date on another, in the viewer's zone", () => {
    const at = new Date(FAILED_MS + OTA_RETRY_MS);
    const time = at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    expect(clockText(at, at.getTime())).toBe(time);
    const date = at.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    expect(clockText(at, at.getTime() + 3 * 24 * OTA_RETRY_MS)).toBe(`${date} ${time}`);
  });
});

describe("Try again keeps the failure", () => {
  it("re-offering the same release keeps ota_error, ota_error_at and its release", async () => {
    await setOtaOffer("u1", ["s1"], "0.9.1");
    expect(captured).toHaveLength(1);
    const { text, values } = captured[0];
    expect(text).toMatch(/set ota_offered_at = now\(\)/);
    // Never cleared unconditionally, as before TIN-1791.
    expect(text).not.toMatch(/ota_error(_at)? = null/);
    for (const column of ["ota_error", "ota_error_at"]) {
      const m = text.match(
        new RegExp(
          `\\b${column} = case\\s*when ota_error_version is null or ota_error_version = \\$(\\d+)::text then ${column}\\s*else null\\s*end`,
        ),
      );
      expect(m, column).not.toBeNull();
      // The release compared is the one offered now.
      expect(values[Number(m![1]) - 1]).toBe("0.9.1");
    }
    // A kept failure takes the release offered now, so one stored without it (before TIN-1791)
    // counts as the same release only until another release is offered.
    const v = text.match(
      /ota_error_version = case\s*when ota_error is null then null\s*when ota_error_version is null or ota_error_version = \$(\d+)::text then \$(\d+)::text\s*else null\s*end/,
    );
    expect(v).not.toBeNull();
    expect(values[Number(v![1]) - 1]).toBe("0.9.1");
    expect(values[Number(v![2]) - 1]).toBe("0.9.1");
  });

  it("Cancel withdraws only the offer", async () => {
    await setOtaOffer("u1", ["s1"], null);
    expect(captured[0].text).toMatch(/set ota_offered_at = null\s*where/);
    expect(captured[0].text).not.toMatch(/ota_error/);
  });

  it("a failure is stored with the release the poll offers, and cleared once it is done", async () => {
    await recordConfigPoll({
      id: "s1",
      apiKeyId: "k1",
      reported: null,
      applyFailed: false,
      servedRev: 1,
      pollSec: 30,
      firmware: "0.9.0",
      otaError: "connect",
      otaErrorVersion: "0.9.1",
      otaDone: false,
    });
    const { text, values } = captured[0];
    const m = text.match(
      /ota_error_version = case\s*when \$(\d+) then null\s*when \$(\d+)::text is null then ota_error_version\s*else \$(\d+)::text\s*end/,
    );
    expect(m).not.toBeNull();
    expect(values[Number(m![1]) - 1]).toBe(false);
    expect(values[Number(m![2]) - 1]).toBe("connect");
    expect(values[Number(m![3]) - 1]).toBe("0.9.1");
  });

  it("a failure of an older release is not `failed` once a newer release is current", () => {
    const row = {
      firmware: "0.9.0",
      ota_offered_at: "2026-12-17T12:00:00.000Z",
      ota_error_at: FAILED_AT,
      ota_error_version: "0.9.1",
    };
    expect(otaStatus(row, "0.9.1")).toBe("failed");
    expect(otaStatus(row, "0.9.2")).toBe("offered");
    expect(otaStatus({ ...row, ota_error_version: null }, "0.9.2")).toBe("failed");
  });

  it("with the failure kept, the switch reads as offered after Try again, then failed again", () => {
    const row = { firmware: "0.9.0", ota_error_at: FAILED_AT };
    expect(otaStatus({ ...row, ota_offered_at: "2026-12-17T12:00:00.000Z" }, "0.9.1")).toBe("failed");
    // Try again: a newer offer, the failure kept.
    expect(otaStatus({ ...row, ota_offered_at: "2026-12-17T13:10:00.000Z" }, "0.9.1")).toBe("offered");
  });
});
