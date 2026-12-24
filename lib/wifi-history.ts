// The networks page's 30 days of hourly history (docs/device-api.md, § Home Wi-Fi networks): the
// window the reader picks, and what the flow, the timeline and each switch's charts draw from it.
// Pure rules, no React.
//
// A poll adds the time since the last one to the hour it arrives in, so an hour's row can hold
// more than 3600 seconds (a switch's first report, up to a day). Everything here therefore works
// with shares of the reported time, or caps what one switch can count for.

import { AP_NONE, AP_OTHER, AP_PERIODS, AP_RETENTION_MS, HOUR_MS, isApId, type ApPeriodId } from "@/lib/wifi-ap";

/** Hours in the history, the running one included. */
export const HISTORY_HOURS = AP_RETENTION_MS / HOUR_MS;

/** `hour` counts from the history's start, 0 to 719. `ap`: an access point id, `other` or `none`. `signalSum`: absolute dBm added up over the seconds. */
export type ApHourRow = [hour: number, ap: string, seconds: number, signalSum: number];
/** The hour's highest transmit power, and the lowest battery limit (null: none reported), dBm. */
export type TxHourRow = [hour: number, power: number, limit: number | null];

export type SwitchHistory = {
  mac: string;
  /** By hour, then access point. Hours without a report have no row. */
  ap_hours: ApHourRow[];
  tx_hours: TxHourRow[];
};

/** The body of `GET /api/bridges/{bridgeid}/networks/access-points`. */
export type ApHistory = {
  bridgeid: string;
  /** Start of hour 0, ISO. */
  start: string;
  /** How many hours it covers (720). The last one is still running. */
  hours: number;
  /** When the console answered, ISO. */
  now: string;
  /** Access point id to the name its owner gave it; unnamed ones are not in it. */
  names: Record<string, string>;
  /** Every switch on the Bridge, also those that never reported. */
  switches: SwitchHistory[];
};

// ---------------------------------------------------------------- the window

/** Hours of the history from `from` up to, not including, `to`; `to` = 720 ends now. */
export type HistoryWindow = { from: number; to: number };

export const MIN_WINDOW_HOURS = 3;

export const WINDOW_PRESETS: { id: ApPeriodId; label: string; hours: number }[] = AP_PERIODS.map(({ id, label, ms }) => ({
  id,
  label,
  hours: ms / HOUR_MS,
}));

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** The last 3 or 24 hours, 7 days or 30 days. */
export function presetWindow(id: ApPeriodId): HistoryWindow {
  const hours = WINDOW_PRESETS.find((preset) => preset.id === id)?.hours ?? HISTORY_HOURS;
  return { from: HISTORY_HOURS - hours, to: HISTORY_HOURS };
}

/** The preset a window is, or null for any other. */
export function presetOf(win: HistoryWindow): ApPeriodId | null {
  if (win.to !== HISTORY_HOURS) return null;
  return WINDOW_PRESETS.find((preset) => preset.hours === win.to - win.from)?.id ?? null;
}

/** Whole hours, in order, inside the history and at least MIN_WINDOW_HOURS long. Also for a drag between any two points. */
export function clampWindow(win: HistoryWindow): HistoryWindow {
  const from = clamp(Math.round(Math.min(win.from, win.to)), 0, HISTORY_HOURS - MIN_WINDOW_HOURS);
  return { from, to: clamp(Math.round(Math.max(win.from, win.to)), from + MIN_WINDOW_HOURS, HISTORY_HOURS) };
}

/** The same length, `by` hours later (earlier when negative), stopping at the ends. */
export function moveWindow(win: HistoryWindow, by: number): HistoryWindow {
  const length = win.to - win.from;
  const from = clamp(Math.round(win.from + by), 0, HISTORY_HOURS - length);
  return { from, to: from + length };
}

/** One edge moved to `hour`; the other stays, so the edge stops at the minimum length. */
export function resizeWindow(win: HistoryWindow, edge: "from" | "to", hour: number): HistoryWindow {
  return edge === "from"
    ? { from: clamp(Math.round(hour), 0, win.to - MIN_WINDOW_HOURS), to: win.to }
    : { from: win.from, to: clamp(Math.round(hour), win.from + MIN_WINDOW_HOURS, HISTORY_HOURS) };
}

/** The window over a newer answer: one that ends now still does, any other keeps its dates. */
export function rebaseWindow(win: HistoryWindow, old: Pick<ApHistory, "start">, next: Pick<ApHistory, "start">): HistoryWindow {
  if (win.to === HISTORY_HOURS) return win;
  return moveWindow(win, (Date.parse(old.start) - Date.parse(next.start)) / HOUR_MS);
}

/** When an hour of the history starts (ms). */
export function hourTime(history: Pick<ApHistory, "start">, hour: number): number {
  return Date.parse(history.start) + hour * HOUR_MS;
}

// ---------------------------------------------------------------- names and colors

/** What to call an access point: its name, else its id. */
export function apLabel(ap: string, names: Record<string, string>): string {
  if (ap === AP_NONE) return "No Wi-Fi";
  if (ap === AP_OTHER) return "Other access points";
  return Object.hasOwn(names, ap) ? names[ap] : ap;
}

/** A color of the page: one of the three for access points, or the gray all the rest share. */
export type ApSlot = 0 | 1 | 2 | "neutral";

/**
 * The home's three most used access points over the 30 days, with their slots in id order: a
 * color never depends on the window, nor on which of the three is ahead.
 */
export function apSlots(history: Pick<ApHistory, "switches">): Map<string, ApSlot> {
  const seconds = new Map<string, number>();
  for (const sw of history.switches) {
    for (const [, ap, sec] of sw.ap_hours) if (isApId(ap)) seconds.set(ap, (seconds.get(ap) ?? 0) + sec);
  }
  const top = [...seconds].sort((a, b) => b[1] - a[1] || compareText(a[0], b[0])).slice(0, 3);
  return new Map(top.map(([ap]) => ap).sort(compareText).map((ap, i) => [ap, i as ApSlot]));
}

/** `other`, `none`, and any access point past the three, are neutral. */
export function slotOf(slots: Map<string, ApSlot>, ap: string): ApSlot {
  return slots.get(ap) ?? "neutral";
}

// ---------------------------------------------------------------- totals of a window

type Count = { seconds: number; signalSum: number };

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function add(counts: Map<string, Count>, ap: string, seconds: number, signalSum: number) {
  const count = counts.get(ap);
  if (count) {
    count.seconds += seconds;
    count.signalSum += signalSum;
  } else counts.set(ap, { seconds, signalSum });
}

function sumSeconds(counts: Map<string, Count>): number {
  let sum = 0;
  for (const count of counts.values()) sum += count.seconds;
  return sum;
}

/** Average signal, whole dBm; null without time on an access point. */
function average({ seconds, signalSum }: Count): number | null {
  return seconds > 0 ? 0 - Math.round(signalSum / seconds) : null;
}

/** Most time first; then `other`, then `none`. */
function byUse(a: { ap: string; seconds: number }, b: { ap: string; seconds: number }): number {
  const last = (ap: string) => (ap === AP_NONE ? 2 : ap === AP_OTHER ? 1 : 0);
  return last(a.ap) - last(b.ap) || b.seconds - a.seconds || compareText(a.ap, b.ap);
}

export type ApTotal = {
  /** An access point id, `other` or `none`. */
  ap: string;
  seconds: number;
  /** Seconds-weighted average, whole dBm; null for `none`. */
  signal: number | null;
  /** Of the time the switch reported in the window, 0 to 1. For percent texts use `shareTexts` (lib/wifi-ap.ts) on `seconds`. */
  share: number;
};

export type SwitchTotals = {
  mac: string;
  /** All the time it reported in the window, `none` included. 0: it reported nothing. */
  seconds: number;
  /** Only those with time: most used first, then `other`, then `none`. */
  aps: ApTotal[];
};

/** One switch in a window. Time it did not report is in no total: it is not time without Wi-Fi. */
export function switchTotals(sw: SwitchHistory, win: HistoryWindow): SwitchTotals {
  const counts = new Map<string, Count>();
  for (const [hour, ap, seconds, signalSum] of sw.ap_hours) {
    if (hour >= win.from && hour < win.to && seconds > 0) add(counts, ap, seconds, signalSum);
  }
  const total = sumSeconds(counts);
  const aps = [...counts]
    .map(([ap, count]) => ({
      ap,
      seconds: count.seconds,
      signal: ap === AP_NONE ? null : average(count),
      share: count.seconds / total,
    }))
    .sort(byUse);
  return { mac: sw.mac, seconds: total, aps };
}

export type HomeApTotal = {
  ap: string;
  /** Of every switch together. */
  seconds: number;
  signal: number | null;
  /** Average number of switches on it at a time (`homeTotals`). The number to show. */
  switches: number;
  /**
   * Its only time is in the running hour, which the averages leave out when the window has
   * finished hours: `switches` is 0 because there is no average yet, not because nobody is on it.
   */
  fresh: boolean;
  /** The switches' `share`s on it added up: the height of its node when every switch is drawn one unit tall. */
  shares: number;
};

export type HomeTotals = {
  /** In the history's order, those that reported nothing in the window included. */
  switches: SwitchTotals[];
  /** Only those with time: most used first, then `other`, then `none`. */
  aps: HomeApTotal[];
  /** Switches that reported in the window. */
  reporting: number;
  /** The time the averages are over. */
  coveredSeconds: number;
};

/**
 * Every switch and access point in a window.
 *
 * `switches` of an access point = the seconds on it / the window's covered seconds. Covered are
 * the finished hours in which any switch of the home reported: not the hours before the first
 * data, nor an hour the whole home was silent, nor the running hour, whose reports are still to
 * come (its seconds are left out as well). One switch counts for the covered time at most, so an
 * hour that holds more than its 3600 seconds never makes one switch count as two. With only the
 * running hour to go by, the average is over the part of it that has passed.
 */
export function homeTotals(history: ApHistory, win: HistoryWindow): HomeTotals {
  const running = Math.floor((Date.parse(history.now) - Date.parse(history.start)) / HOUR_MS);
  const hours = new Set<number>();
  for (const sw of history.switches) {
    for (const [hour, , seconds] of sw.ap_hours) {
      if (hour >= win.from && hour < win.to && hour < running && seconds > 0) hours.add(hour);
    }
  }
  const finished = hours.size > 0;
  const coveredSeconds = finished
    ? hours.size * (HOUR_MS / 1000)
    : Math.max(1, Math.round((Date.parse(history.now) - hourTime(history, running)) / 1000));

  const switches = history.switches.map((sw) => switchTotals(sw, win));
  const finishedPart = { from: win.from, to: Math.min(win.to, running) };
  const counts = new Map<string, Count & { switches: number; shares: number; counted: boolean }>();
  history.switches.forEach((sw, i) => {
    for (const total of switches[i].aps) {
      const count = counts.get(total.ap) ?? { seconds: 0, signalSum: 0, switches: 0, shares: 0, counted: false };
      count.seconds += total.seconds;
      count.shares += total.share;
      counts.set(total.ap, count);
    }
    for (const [hour, ap, , signalSum] of sw.ap_hours) {
      const count = hour >= win.from && hour < win.to ? counts.get(ap) : undefined;
      if (count) count.signalSum += signalSum;
    }
    const counted = finished ? switchTotals(sw, finishedPart) : switches[i];
    const over = Math.max(coveredSeconds, counted.seconds);
    for (const { ap, seconds } of counted.aps) {
      const count = counts.get(ap)!;
      count.switches += seconds / over;
      count.counted = true;
    }
  });
  return {
    switches,
    aps: [...counts]
      .map(([ap, count]) => ({
        ap,
        seconds: count.seconds,
        signal: ap === AP_NONE ? null : average(count),
        switches: count.switches,
        fresh: !count.counted,
        shares: count.shares,
      }))
      .sort(byUse),
    reporting: switches.filter((sw) => sw.seconds > 0).length,
    coveredSeconds,
  };
}

// ---------------------------------------------------------------- the 30-day timeline

export type TimelineStep = HistoryWindow & {
  /** Switches that reported in the step; the parts add up to it. */
  reporting: number;
  /** Per access point (`other` and `none` too), the switches' shares of their time on it, added up. Same order in every step: by id, then `other`, then `none`. */
  parts: { ap: string; switches: number }[];
};

export type Timeline = {
  steps: TimelineStep[];
  /** Switches with any history: the chart's full height. */
  switches: number;
};

/**
 * The stacked chart of the whole history. A switch that reported in a step counts as one, split
 * by its time there, so the running step is as tall as the others and none is taller for holding
 * time of the step before.
 */
export function timeline(history: Pick<ApHistory, "switches">, stepHours = 6): Timeline {
  const count = Math.ceil(HISTORY_HOURS / stepHours);
  const sums = Array.from({ length: count }, () => ({ reporting: 0, parts: new Map<string, number>() }));
  for (const sw of history.switches) {
    bucket(sw.ap_hours, { from: 0, to: HISTORY_HOURS }, stepHours, count).forEach((counts, i) => {
      const total = sumSeconds(counts);
      if (total === 0) return;
      const { parts } = sums[i];
      sums[i].reporting++;
      for (const [ap, { seconds }] of counts) parts.set(ap, (parts.get(ap) ?? 0) + seconds / total);
    });
  }
  return {
    steps: sums.map(({ reporting, parts }, i) => ({
      from: i * stepHours,
      to: Math.min(HISTORY_HOURS, (i + 1) * stepHours),
      reporting,
      parts: [...parts].map(([ap, switches]) => ({ ap, seconds: 0, switches })).sort(byUse).map(({ ap, switches }) => ({ ap, switches })),
    })),
    switches: history.switches.filter((sw) => sw.ap_hours.some(([, , seconds]) => seconds > 0)).length,
  };
}

/** A switch's time per access point in each step of a window. */
function bucket(rows: ApHourRow[], win: HistoryWindow, stepHours: number, count: number): Map<string, Count>[] {
  const steps = Array.from({ length: count }, () => new Map<string, Count>());
  for (const [hour, ap, seconds, signalSum] of rows) {
    if (hour < win.from || hour >= win.to || seconds <= 0) continue;
    add(steps[Math.floor((hour - win.from) / stepHours)], ap, seconds, signalSum);
  }
  return steps;
}

// ---------------------------------------------------------------- one switch's charts

export type ChartStep = HistoryWindow & {
  /** The access point (or `other`) most used; `none` when most of the reported time had no Wi-Fi; null when nothing was reported. */
  ap: string | null;
  /** Seconds-weighted average over all the connected time, whole dBm; null when `ap` is `none` or null. */
  signal: number | null;
  /** Highest transmit power, dBm; null when none was reported. */
  power: number | null;
  /** Lowest battery limit reported, dBm; null when none was. */
  limit: number | null;
};

export const MAX_CHART_STEPS = 100;

/** Whole hours per chart step, so that a window takes at most MAX_CHART_STEPS. */
export function chartStepHours(win: HistoryWindow): number {
  return Math.max(1, Math.ceil((win.to - win.from) / MAX_CHART_STEPS));
}

/** The window in equal steps of whole hours; the last is shorter when they don't divide it. */
export function chartSteps(sw: SwitchHistory, win: HistoryWindow): ChartStep[] {
  const stepHours = chartStepHours(win);
  const count = Math.ceil((win.to - win.from) / stepHours);
  const steps: ChartStep[] = bucket(sw.ap_hours, win, stepHours, count).map((counts, i) => {
    const from = win.from + i * stepHours;
    return { from, to: Math.min(win.to, from + stepHours), ...mainAp(counts), power: null, limit: null };
  });
  for (const [hour, power, limit] of sw.tx_hours) {
    if (hour < win.from || hour >= win.to) continue;
    const step = steps[Math.floor((hour - win.from) / stepHours)];
    step.power = Math.max(step.power ?? power, power);
    if (limit !== null) step.limit = Math.min(step.limit ?? limit, limit);
  }
  return steps;
}

function mainAp(counts: Map<string, Count>): Pick<ChartStep, "ap" | "signal"> {
  const total = sumSeconds(counts);
  if (total === 0) return { ap: null, signal: null };
  const connected: Count = { seconds: 0, signalSum: 0 };
  let most: { ap: string; seconds: number } | null = null;
  for (const [ap, { seconds, signalSum }] of counts) {
    if (ap === AP_NONE) continue;
    connected.seconds += seconds;
    connected.signalSum += signalSum;
    if (!most || seconds > most.seconds || (seconds === most.seconds && ap < most.ap)) most = { ap, seconds };
  }
  if (!most || connected.seconds < total / 2) return { ap: AP_NONE, signal: null };
  return { ap: most.ap, signal: average(connected) };
}
