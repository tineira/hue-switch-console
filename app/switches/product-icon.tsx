import { batteryPiePath, batteryText, batteryTone } from "@/lib/battery";

/**
 * Round (a dial) or Simple (a board with pins), next to a switch's name. The dial of a Round that
 * reports its battery is a pie filled to the level (contract #126).
 */
export function ProductIcon({ round, battery = null }: { round: boolean; battery?: number | null }) {
  const level = round ? battery : null;
  const name = round ? "Round" : "Simple";
  const label = level === null ? name : `${name}, battery: ${batteryText(level)}`;
  const pie = level === null ? null : batteryPiePath(level);
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      className={`h-4 w-4 shrink-0 ${level === null ? "text-muted" : batteryTone(level)}`}
      role="img"
      aria-label={label}
    >
      <title>{label}</title>
      {!round ? (
        <>
          <rect x="6" y="3" width="12" height="18" rx="2" />
          <path d="M3 7h3M3 12h3M3 17h3M18 7h3M18 12h3M18 17h3" />
        </>
      ) : level === null ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <circle cx="12" cy="12" r="5" />
        </>
      ) : (
        <>
          <circle cx="12" cy="12" r="9.6" />
          <circle cx="12" cy="12" r="6" fill="currentColor" fillOpacity="0.22" stroke="none" />
          {pie ? <path d={pie} fill="currentColor" stroke="none" /> : null}
        </>
      )}
    </svg>
  );
}
