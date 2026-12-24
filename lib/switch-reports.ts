// The history of a switch's check-ins (docs/device-api.md, "Check-in history"): what the console
// answers for a time range, and what the charts in the switch's row on Wi-Fi networks draw from it.
// Pure rules, no React.

import { AP_RETENTION_MS, HOUR_MS } from "@/lib/wifi-ap";
import {
  HISTORY_HOURS,
  chartSteps,
  hourTime,
  type ApHistory,
  type HistoryWindow,
  type SwitchHistory,
} from "@/lib/wifi-history";

/** The most points one answer holds: about one per pixel of a chart. */
export const MAX_POINTS = 720;

/** Seconds from the start of the range; the rest are null when the switch did not send them. */
export type ReportPoint = [
  start: number,
  end: number,
  signal: number | null,
  ap: string | null,
  power: number | null,
  limit: number | null,
  battery: number | null,
];
/** `at`: the check-in that first reported it. `reason`: of the last of them. */
export type DropMark = [at: number, count: number, reason: number | null];
/** `firmware`: the version it came back with, when it was another. */
export type RestartMark = [at: number, count: number, firmware: string | null];

/** The body of `GET /api/switches/{mac}/reports`. */
export type SwitchReports = {
  mac: string;
  from: string;
  to: string;
  now: string;
  /** The oldest check-in kept, of any time; null: none yet. */
  since: string | null;
  points: ReportPoint[];
  drops: DropMark[];
  restarts: RestartMark[];
  /** It reported a battery level in the 30 days. */
  has_battery: boolean;
  /** Its last check-in at 100%. */
  battery_full_at: string | null;
};

/** `hours` of history up to `end`, or up to now. */
export type ReportRange = { hours: number; end: string | null };

export function reportRange(history: Pick<ApHistory, "start">, win: HistoryWindow): ReportRange {
  const end = win.to === HISTORY_HOURS ? null : new Date(hourTime(history, win.to)).toISOString();
  return { hours: win.to - win.from, end };
}

/** The range a request asks for, or null when it makes no sense. A range never reaches past the 30 days. */
export function parseRange(params: URLSearchParams, nowMs: number): { from: number; to: number } | null {
  const rawHours = params.get("hours") ?? "";
  const hours = /^\d{1,3}$/.test(rawHours) ? Number(rawHours) : 0;
  if (hours < 1 || hours > HISTORY_HOURS) return null;
  const rawEnd = params.get("end");
  const end = rawEnd === null ? nowMs : Date.parse(rawEnd);
  if (Number.isNaN(end)) return null;
  const to = Math.min(end, nowMs);
  const from = Math.max(to - hours * HOUR_MS, nowMs - AP_RETENTION_MS);
  return from < to ? { from, to } : null;
}

// ---------------------------------------------------------------- the charts

export type ChartMark = { at: number; kind: "drop" | "restart"; count: number; reason: number | null; firmware: string | null };

/** A stretch of the charts with the same readings; times in ms. */
export type ChartStop = {
  from: number;
  to: number;
  /** An access point id, `other` or `none`; null when it was not reported. */
  ap: string | null;
  signal: number | null;
  power: number | null;
  limit: number | null;
  battery: number | null;
  marks: ChartMark[];
};

export type ChartData = {
  from: number;
  to: number;
  /** They cover the range without holes: a time without a check-in is a stop without readings. */
  stops: ChartStop[];
  marks: ChartMark[];
  /** Up to here the stops come from the hourly history; null: none do. */
  hourlyUntil: number | null;
};

const EMPTY = { ap: null, signal: null, power: null, limit: null, battery: null };

/**
 * One switch's charts: its check-ins, and the hourly history for the time they don't cover: before
 * the first one the console kept, and without `reports` all of it. `reports` may be of another range
 * (the last one, while the window's own load): they draw the part the two share.
 */
export function chartData(
  history: Pick<ApHistory, "start" | "now">,
  hours: SwitchHistory | undefined,
  win: HistoryWindow,
  reports: SwitchReports | null,
): ChartData {
  const live = win.to === HISTORY_HOURS;
  const answer = reports && { from: Date.parse(reports.from), to: Date.parse(reports.to), now: Date.parse(reports.now) };
  // An answer that ends now has the newest now; one of a time in the past may be from long ago.
  const now = answer ? (answer.to >= answer.now ? answer.now : Math.max(answer.now, Date.parse(history.now))) : Date.parse(history.now);
  const to = live ? now : hourTime(history, win.to);
  const from = live ? to - (win.to - win.from) * HOUR_MS : hourTime(history, win.from);
  /** What the seconds in `reports` count from. */
  const base = answer ? answer.from : from;
  /** The time the check-ins cover; without any, none at the end. */
  const since = answer && reports?.since ? clamp(Math.max(Date.parse(reports.since), base), from, to) : to;
  const until = answer && reports?.since ? clamp(answer.to, since, to) : to;

  type Reading = Omit<ChartStop, "marks">;
  /** The hourly history of a part of the window. */
  const hourly = (start: number, end: number): Reading[] => {
    if (!hours || end <= start) return [];
    // A window that ends now starts inside an hour: take that hour too.
    return chartSteps(hours, { from: Math.max(0, win.from - (live ? 1 : 0)), to: win.to })
      .filter((step) => step.ap !== null || step.power !== null)
      .map((step) => ({
        from: Math.max(start, hourTime(history, step.from)), to: Math.min(end, hourTime(history, step.to)),
        ap: step.ap, signal: step.signal, power: step.power, limit: step.limit, battery: null,
      }))
      .filter((step) => step.to > step.from);
  };
  const before = hourly(from, since);
  const after = hourly(until, to);
  const hourlyUntil = after.length > 0 ? to : before.length > 0 ? since : null;
  const readings: Reading[] = [
    ...before,
    ...(reports?.points ?? []).map(([start, end, signal, ap, power, limit, battery]) => ({
      from: Math.max(from, base + start * 1000), to: Math.min(to, base + end * 1000), ap, signal, power, limit, battery,
    })),
    ...after,
  ];

  const marks: ChartMark[] = [
    ...(reports?.drops ?? []).map(([at, count, reason]): ChartMark => ({ at: base + at * 1000, kind: "drop", count, reason, firmware: null })),
    ...(reports?.restarts ?? []).map(([at, count, firmware]): ChartMark => ({ at: base + at * 1000, kind: "restart", count, reason: null, firmware })),
  ]
    .filter((mark) => mark.at >= from && mark.at <= to)
    .sort((a, b) => a.at - b.at);

  const stops: ChartStop[] = [];
  let reached = from;
  for (const reading of readings) {
    const start = Math.max(reading.from, reached);
    if (reading.to <= start) continue;
    if (start > reached) stops.push({ from: reached, to: start, ...EMPTY, marks: [] });
    stops.push({ ...reading, from: start, marks: [] });
    reached = reading.to;
  }
  if (reached < to) stops.push({ from: reached, to, ...EMPTY, marks: [] });
  for (const mark of marks) stops[stopAt(stops, mark.at)]?.marks.push(mark);
  return { from, to, stops, marks, hourlyUntil };
}

/** The index of the stop a moment is in; the nearest end outside of them. */
export function stopAt(stops: ChartStop[], at: number): number {
  let low = 0;
  let high = stops.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (stops[middle].from <= at) low = middle;
    else high = middle - 1;
  }
  return Math.max(0, low);
}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
