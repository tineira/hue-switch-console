// A switch's Wi-Fi report in its details on Switches: signal, drops since start (contract #121) and
// transmit power (contract #123).
// A `<dl>` fragment like `CheckInRows`; nothing for a switch that never sent a report. It reads the
// page's shared clock (`nowMs`), so server render and hydration agree.

import { wifiSignalRows, type WifiSignal } from "@/lib/wifi-signal";

export function WifiSignalRows({ signal, nowMs }: { signal: WifiSignal | null; nowMs: number }) {
  const rows = wifiSignalRows(signal, nowMs);
  if (!rows) return null;
  const stale = rows.stale ? <span className="text-muted">{` · reported ${rows.stale}`}</span> : null;
  return (
    <>
      {rows.signal ? (
        <>
          <dt className="text-muted">Signal</dt>
          <dd>
            <span className={rows.weak ? "text-warn" : undefined}>{rows.signal}</span>
            {stale}
          </dd>
        </>
      ) : null}
      {rows.drops ? (
        <>
          <dt className="text-muted">Wi-Fi drops</dt>
          <dd>
            {rows.drops}
            {rows.signal ? null : stale}
          </dd>
        </>
      ) : null}
      {rows.tx || rows.txLimit ? (
        <>
          <dt className="text-muted">Transmit power</dt>
          <dd>
            {rows.tx}
            {rows.txLimit ? (
              <span className="text-warn">{`${rows.tx ? " · limited" : "Limited"} to ${rows.txLimit} on battery`}</span>
            ) : null}
          </dd>
        </>
      ) : null}
    </>
  );
}
