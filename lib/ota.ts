// OTA updates (docs/archive/specs/ota.md; Round: docs/archive/specs/ota-round.md). Pure helpers, safe on the client.

import { compareVersions } from "@/lib/web-setup/devices";
// The feature versions have one source: lib/wifi-home.ts (client-safe), pinned to lib/wifi.ts by
// tests/wifi-core-parity.test.ts.
import { WIFI_FIRMWARE } from "@/lib/wifi-home";

/** The first Simple release with an OTA client that sends `firmware` on every poll. */
export const SIMPLE_OTA_MIN_FIRMWARE = "0.6.0";
/** The first Round release with an OTA client (docs/archive/specs/ota-round.md §4.1). */
export const ROUND_OTA_MIN_FIRMWARE = "0.6.0";

export type OtaStatus = "current" | "behind" | "offered" | "failed" | "ahead" | "unknown";

/** The `firmware` query parameter; null when missing or not `major.minor.patch`. */
export function parseReportedFirmware(raw: string | null): string | null {
  if (raw === null) return null;
  const value = raw.trim();
  return /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(value) ? value : null;
}

/** The `firmware` field of a register body; undefined (keep the stored value) unless `major.minor.patch`. */
export function parseRegisterFirmware(raw: unknown): string | undefined {
  return typeof raw === "string" ? (parseReportedFirmware(raw) ?? undefined) : undefined;
}

/** The `ota_error` query parameter. Unknown codes are kept for logs (§2.1). */
export function parseOtaError(raw: string | null): string | null {
  if (raw === null) return null;
  const value = raw.trim().toLowerCase();
  return /^[a-z0-9_]{1,32}$/.test(value) ? value : null;
}

export function otaCapable(row: { product: string; firmware: string | null }): boolean {
  const min =
    row.product === "simple"
      ? SIMPLE_OTA_MIN_FIRMWARE
      : row.product === "round"
        ? ROUND_OTA_MIN_FIRMWARE
        : null;
  if (!min) return false;
  const cmp = compareVersions(row.firmware ?? "", min);
  return cmp === 0 || cmp === 1;
}

/** The error code of `POST /api/switches/{mac}/ota` for a release the switch must not be given. */
export const WIFI_DOWNGRADE_BLOCKED = "wifi_downgrade_blocked";

/**
 * Once Simple 0.9.0 / Round 0.11.0 confirms an update it erases the Wi-Fi driver's stored network,
 * and an older release reads only that copy: installing one leaves the switch with no network.
 * True when `target` (an OTA release) is below the product's feature version and the switch runs
 * the feature version or later, or holds a Wi-Fi key, or either is unknown. Fails closed: an
 * unreadable version counts as the risky answer. Not for products without the feature.
 */
export function wifiDowngradeBlocked(
  row: { product: string; firmware: string | null; hasWifiKey: boolean },
  target: string,
): boolean {
  const feature =
    row.product === "simple" || row.product === "round" ? WIFI_FIRMWARE[row.product] : null;
  if (!feature) return false;
  const targetCmp = compareVersions(target, feature);
  if (targetCmp === 0 || targetCmp === 1) return false;
  const running = compareVersions(row.firmware ?? "", feature);
  return row.hasWifiKey || running === null || running >= 0;
}

/** Why a release is not offered (a state, for the owner and for the API's `details`). */
export function wifiDowngradeText(product: string, target: string): string {
  const feature = product === "simple" || product === "round" ? WIFI_FIRMWARE[product] : "";
  const name = product === "round" ? "Round" : "Simple";
  return (
    `${name} ${target} is not offered over Wi-Fi: ${name} releases below ${feature} cannot read ` +
    `the home Wi-Fi networks this switch holds, so it would lose its network.`
  );
}

/**
 * Why Switches does not offer Update or Downgrade (app/switches/workspace.tsx): the release is
 * below the home Wi-Fi feature version and the switch runs it or holds a key (holdsWifiKey). Null
 * when it is offered, or when nothing is offered anyway (`status` not `ahead` or `behind`). The
 * server refuses the same release (`wifi_downgrade_blocked`).
 */
export function otaWifiBlockText(input: {
  product: string;
  firmware: string | null;
  status: OtaStatus | null;
  hasWifiKey: boolean;
  latest: string;
}): string | null {
  if (input.status !== "ahead" && input.status !== "behind") return null;
  return wifiDowngradeBlocked(
    { product: input.product, firmware: input.firmware, hasWifiKey: input.hasWifiKey },
    input.latest,
  )
    ? wifiDowngradeText(input.product, input.latest)
    : null;
}

/**
 * The last failure is for another release than `latest` (TIN-1791): both firmwares' ota.h hold a
 * failure against its version only, so the switch takes `latest` at its next check-in. A failure
 * whose release is not known counts as `latest`'s.
 */
export function otaFailureSuperseded(errorVersion: string | null | undefined, latest: string): boolean {
  return Boolean(errorVersion) && errorVersion !== latest;
}

/** Badge for a switch against the product's current release (§3.1). `latest` "" = no release. */
export function otaStatus(
  row: {
    firmware: string | null;
    ota_offered_at: string | null;
    ota_error_at: string | null;
    /** The release that failed; a failure of an older release is not this one's (TIN-1791). */
    ota_error_version?: string | null;
  },
  latest: string,
): OtaStatus {
  const cmp = compareVersions(row.firmware ?? "", latest);
  if (cmp === null) return "unknown";
  if (cmp === 0) return "current";
  if (row.ota_offered_at) {
    const failed =
      row.ota_error_at !== null &&
      Date.parse(row.ota_error_at) > Date.parse(row.ota_offered_at) &&
      !otaFailureSuperseded(row.ota_error_version, latest);
    return failed ? "failed" : "offered";
  }
  return cmp === -1 ? "behind" : "ahead";
}

/**
 * Both firmwares' `kOtaRetryMs` (ota.h): after a failure the switch tries the same release again
 * at most once an hour, counted on the switch from the failure. The state is in RAM only, so a
 * restart clears it and the switch tries at its next check-in.
 */
export const OTA_RETRY_MS = 60 * 60 * 1000;

/** When the switch tries the same release again after a failure (otaRetry). */
export type OtaRetry = {
  /** Follows "The switch still runs 0.9.0 and" / "The switch": "tries again at …". */
  text: string;
  /**
   * The switch waits on its own, inside its hour or until a restart: offering the update again
   * can't make it try sooner.
   */
  waiting: boolean;
};

/** "after about 14:05", or before the page knows the viewer's time zone, without the time. */
function afterText(retryAtMs: number, clock: ((ms: number) => string) | null): string {
  return clock ? `after about ${clock(retryAtMs)}` : "about an hour after it failed";
}

/**
 * When the switch tries the same release again after failing with `code`, as both firmwares'
 * ota.h decide (otaShouldStart): `sha` and a wrong announced length (`size`) block the release
 * until the switch restarts; every other failure, and a `size` from a download that was cut off,
 * waits an hour, then the next check-in starts it. `size` alone does not say which, so its text
 * names both. The hour counts on the switch from its failure; the console only knows when the
 * error arrived (`errorAt`, the first check-in after it), hence "about". `clock` formats a time of
 * day in the viewer's time zone; null on the server render, which leaves the time out.
 */
export function otaRetry(
  code: string | null,
  errorAt: string | null,
  nowMs: number,
  clock: ((ms: number) => string) | null,
): OtaRetry {
  if (code === "sha") {
    return {
      text: "tries again only after it restarts: turn its power off for a few seconds",
      waiting: true,
    };
  }
  const failedMs = errorAt ? Date.parse(errorAt) : Number.NaN;
  if (Number.isNaN(failedMs)) {
    return { text: "tries again at its first check-in an hour or more after it failed", waiting: false };
  }
  const retryAtMs = failedMs + OTA_RETRY_MS;
  const inHour = nowMs < retryAtMs;
  const when = inHour ? `at its first check-in ${afterText(retryAtMs, clock)}` : "at its next check-in";
  if (code === "size") {
    return {
      text:
        `tries again ${when} if the download was cut off, ` +
        "or only after it restarts if the image was the wrong size",
      // Blocked until a restart in the second case, whatever the time.
      waiting: true,
    };
  }
  return { text: `tries again ${when}`, waiting: inHour };
}

/**
 * The line under a switch's name while it waits (OtaRetry.waiting): `lead` (the control that was
 * or would be pressed) can't make it try sooner, and a restart does.
 */
export function otaWaitText(code: string | null, lead: string): string {
  return code === "sha"
    ? `${lead} can't make it try sooner. After a restart it tries at its next check-in.`
    : `${lead} can't make it try sooner. A restart makes it try at its next check-in: ` +
        "turn its power off for a few seconds.";
}

/**
 * What Switches says about the last failed update of `latest` (TIN-1791), or null when there is
 * nothing to say: `failed` always; `offered` (Try again was pressed, or the update offered again,
 * and the failure kept) only while the switch still waits. Never for a failure of an older
 * release: the switch takes `latest` at its next check-in, with no wait and no restart.
 */
export function otaFailureText(input: {
  status: OtaStatus | null;
  latest: string;
  firmware: string | null;
  code: string | null;
  errorAt: string | null;
  /** `ota_error_version`: a failure of another release than `latest` says nothing about it. */
  errorVersion: string | null;
  nowMs: number;
  clock: ((ms: number) => string) | null;
}): string | null {
  if (!input.code || otaFailureSuperseded(input.errorVersion, input.latest)) return null;
  const retry = otaRetry(input.code, input.errorAt, input.nowMs, input.clock);
  if (input.status === "failed") {
    return (
      `The update to ${input.latest} didn't finish: ${otaErrorText(input.code)}. ` +
      `The switch still runs ${input.firmware ?? "its old firmware"} and ${retry.text}.` +
      (retry.waiting ? ` ${otaWaitText(input.code, "Try again")}` : "")
    );
  }
  if (input.status === "offered" && retry.waiting) {
    return (
      `The last try at ${input.latest} didn't finish: ${otaErrorText(input.code)}. ` +
      `The switch ${retry.text}. ${otaWaitText(input.code, "Offering it again")}`
    );
  }
  return null;
}

/** Readable text for an `ota_error` code. */
export function otaErrorText(code: string | null): string {
  switch (code) {
    case "heap":
      return "not enough memory to start the download";
    case "connect":
      return "could not reach the console";
    case "http":
      return "the console did not serve the image";
    case "size":
      // Also a power cut or restart mid-download (docs/archive/specs/ota.md §6 item 2).
      return "the download was incomplete or the wrong size";
    case "write":
      return "writing the flash failed";
    case "sha":
      return "the downloaded image was corrupted";
    case "boot":
      return "the new firmware did not start, so the switch went back to the old one";
    default:
      return code ? `error ${code}` : "unknown error";
  }
}
