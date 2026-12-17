// A switch's check-in times on Switches: the details rows and the green dot on its tab. Both read
// the page's shared clock (`nowMs`), so server render and hydration agree.

import { formatWhen, nextCheckInLine, type NextCheckIn } from "@/lib/check-in";

/** "Last check-in" and, once the switch was seen, "Next check-in" (a `<dl>` fragment). */
export function CheckInRows({
  lastSeenAt,
  next,
  nowMs,
}: {
  lastSeenAt: string | null | undefined;
  /** `nextCheckIn` for the switch on the same clock; null when the console has no next time. */
  next: NextCheckIn | null;
  nowMs: number;
}) {
  return (
    <>
      <dt className="text-muted">Last check-in</dt>
      <dd>{lastSeenAt ? formatWhen(lastSeenAt, nowMs) : "Never"}</dd>
      {lastSeenAt ? (
        <>
          <dt className="text-muted">Next check-in</dt>
          <dd className={next?.ahead ? undefined : "text-muted"}>{next ? nextCheckInLine(next) : "Not known yet"}</dd>
        </>
      ) : null}
    </>
  );
}

/** The green dot on an online switch's tab; pointing at it tells the next check-in. */
export function OnlineDot({ next }: { next: NextCheckIn | null }) {
  const label = next ? `Online · next check-in ${next.text}` : "Online";
  return <span className="h-2 w-2 shrink-0 rounded-full bg-ok" role="img" aria-label={label} title={label} />;
}
