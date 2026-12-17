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

/** Badge for a switch against the product's current release (§3.1). `latest` "" = no release. */
export function otaStatus(
  row: {
    firmware: string | null;
    ota_offered_at: string | null;
    ota_error_at: string | null;
  },
  latest: string,
): OtaStatus {
  const cmp = compareVersions(row.firmware ?? "", latest);
  if (cmp === null) return "unknown";
  if (cmp === 0) return "current";
  if (row.ota_offered_at) {
    const failed =
      row.ota_error_at !== null && Date.parse(row.ota_error_at) > Date.parse(row.ota_offered_at);
    return failed ? "failed" : "offered";
  }
  return cmp === -1 ? "behind" : "ahead";
}

/**
 * When the switch tries the same update again after a failure, as both firmwares' ota.h do:
 * `sha` and a wrong announced length (`size`) block the version until the switch restarts;
 * every other failure, and a `size` from a download that was cut off, retries at the first check-in
 * an hour or more later: up to about 90 minutes with 30-minute idle slots.
 * `size` alone does not say which, so its text names both.
 */
export function otaRetryText(code: string | null): string {
  switch (code) {
    case "sha":
      return "tries again after it restarts (turn its power off and on)";
    case "size":
      return "tries again after it restarts, or within about 90 minutes if the download was cut off";
    default:
      return "tries again within about 90 minutes";
  }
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
