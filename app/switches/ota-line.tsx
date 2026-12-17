// The line under a switch's name on a pending or failed Wi-Fi update (docs/archive/specs/ota.md
// §3.1, TIN-1791). It reads the page's shared clock (`nowMs`), so server render and hydration agree;
// the retry time of day needs the viewer's time zone, so it shows only once the page is mounted.

import { otaFailureText, type OtaStatus } from "@/lib/ota";
import { clockText } from "@/lib/wifi-home";

export function OtaLine({
  status,
  latest,
  firmware,
  error,
  errorAt,
  errorVersion,
  nowMs,
  mounted,
  checkInUntil,
  round,
}: {
  status: OtaStatus | null;
  latest: string;
  firmware: string | null;
  /** `ota_error` and `ota_error_at`: the last failure, kept when the update is offered again. */
  error: string | null;
  errorAt: string | null;
  /** `ota_error_version`: the release that failed; null when not known. */
  errorVersion: string | null;
  nowMs: number;
  /** After mount: times of day are in the viewer's time zone (the server render has none). */
  mounted: boolean;
  /** "in about 18 min" while the next check-in is ahead, else null. */
  checkInUntil: string | null;
  round: boolean;
}) {
  const failure = otaFailureText({
    status,
    latest,
    firmware,
    code: error,
    errorAt,
    errorVersion,
    nowMs,
    clock: mounted ? (ms) => clockText(new Date(ms), nowMs) : null,
  });
  if (failure) {
    return <p className={`text-sm ${status === "failed" ? "text-warn" : "text-muted"}`}>{failure}</p>;
  }
  if (status !== "offered") return null;
  return (
    <p className="text-sm text-muted">
      {`The switch installs ${latest} when it next checks in` +
        `${checkInUntil ? ` (${checkInUntil})` : ""}, then restarts. ` +
        (round
          ? "It shows the update on its screen while it installs."
          : "Its buttons keep working until then.")}
    </p>
  );
}
