// The battery on a switch's tab, and its row in the details on Switches (contract #126). Nothing for
// a switch that reported no level at its last check-in.

import Link from "next/link";
import { batteryLow, batteryText, batteryTone } from "@/lib/battery";
import { staleText } from "@/lib/wifi-signal";

/** On the tab, only when it is low. The icon next to it already says it to a screen reader. */
export function BatteryPercent({ level }: { level: number | null }) {
  if (!batteryLow(level)) return null;
  return (
    <span className={`shrink-0 text-xs ${batteryTone(level)}`} aria-hidden="true">
      {level}%
    </span>
  );
}

export function BatteryRow({
  level,
  lastSeenAt,
  nowMs,
  historyHref,
}: {
  level: number | null;
  /** The level is the one of the last check-in. */
  lastSeenAt: string | null;
  nowMs: number;
  /** Its battery over time, on Wi-Fi networks. */
  historyHref: string | null;
}) {
  if (level === null) return null;
  const stale = staleText(lastSeenAt, nowMs);
  return (
    <>
      <dt className="text-muted">Battery</dt>
      <dd>
        <span className={batteryLow(level) ? batteryTone(level) : undefined}>{batteryText(level)}</span>
        {stale ? <span className="text-muted">{` · reported ${stale}`}</span> : null}
        {historyHref ? (
          <>
            {" · "}
            <Link href={historyHref} className="text-filament underline underline-offset-2">
              History
            </Link>
          </>
        ) : null}
      </dd>
    </>
  );
}
