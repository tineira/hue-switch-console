export function minutesSince(value: string | null, nowMs: number = Date.now()): number | null {
  if (!value) return null;
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return null;
  return Math.max(0, Math.round((nowMs - then) / 60000));
}

export function agoText(min: number): string {
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hr = Math.round(min / 60);
  return hr < 48 ? `${hr} h ago` : `${Math.round(hr / 24)} days ago`;
}

// Boards check in at start-up and then on the shared :00 and :30 slots (every 30 minutes when
// idle, TIN-1359); 90 min leaves room for a missed slot or two.
export const CONSOLE_QUIET_MIN = 90;
