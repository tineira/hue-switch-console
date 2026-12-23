// The time a switch spends on each Wi-Fi access point (docs/device-api.md, § `GET /api/device/config`,
// "Access points"; contract #124). Pure rules, shared by the poll, the API and the networks page:
// parsing the report, turning running totals into new time, and the share and signal of a period.

import type { WifiSignal } from "@/lib/wifi-signal";

/** Seconds on an access point, and the sum over them of the signal's absolute dBm. */
export type ApCount = { seconds: number; signalSum: number };

/** A switch's running totals since it started. */
export type ApTotals = {
  /** By access point id: the last three bytes of its BSSID, 6 hex characters. */
  aps: Record<string, ApCount>;
  /** Access points the switch no longer keeps apart. */
  other: ApCount;
  noWifi: number;
};

export type ApReport = {
  /** The access point it is on now; null when it did not say. */
  ap: string | null;
  /** The start the totals count from; null when missing or malformed (then there are no totals). */
  boot: string | null;
  /** null: missing or malformed, or no valid `boot`. */
  aps: Pick<ApTotals, "aps" | "other"> | null;
  noWifi: number | null;
};

/** `ap` of a stored hour that is not an access point. */
export const AP_OTHER = "other";
export const AP_NONE = "none";

/** Longest access point name. */
export const AP_NAME_MAX = 40;

const MAX_REPORT_APS = 6;
const MAX_SECONDS = 2_000_000_000;
/** rssi is -127 to 0 dBm, so a second adds at most this much. */
const MAX_DBM = 127;

const SEC = 1000;
const HOUR_MS = 3600 * SEC;
const DAY_MS = 24 * HOUR_MS;
export const AP_RETENTION_MS = 30 * DAY_MS;

/** Different access points kept apart in one hour of one switch; the time on more goes to `other`. */
export const MAX_APS_PER_HOUR = 16;
/** Room for network delay between two reports. It is carried over, never granted again per report. */
const SLACK_MS = 120 * SEC;
/** The most a switch's first report can add: how long it ran before is not known here. */
const FIRST_REPORT_MS = DAY_MS;
/** Lower totals of the same start this soon after a report are an older request that came late. */
const LATE_REPORT_MS = 120 * SEC;

export function isApId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{6}$/.test(value);
}

function parseSeconds(raw: string): number | null {
  if (!/^\d{1,10}$/.test(raw)) return null;
  const n = Number(raw);
  return n <= MAX_SECONDS ? n : null;
}

function parseAps(raw: string | null): ApReport["aps"] {
  if (raw === null) return null;
  const aps: Record<string, ApCount> = {};
  let other: ApCount | null = null;
  const items = raw.trim().split(",");
  if (items.length > MAX_REPORT_APS + 1) return null;
  for (const item of items) {
    const match = /^([0-9a-f]{6}|other)\.(\d{1,10})\.(\d{1,12})$/.exec(item);
    if (!match) return null;
    const seconds = parseSeconds(match[2]);
    const signalSum = Number(match[3]);
    if (seconds === null || signalSum > seconds * MAX_DBM) return null;
    if (match[1] === AP_OTHER) {
      if (other) return null;
      other = { seconds, signalSum };
    } else {
      if (Object.hasOwn(aps, match[1])) return null;
      aps[match[1]] = { seconds, signalSum };
    }
  }
  if (Object.keys(aps).length > MAX_REPORT_APS) return null;
  return { aps, other: other ?? { seconds: 0, signalSum: 0 } };
}

/**
 * The access point part of a poll's query, or null when it carries nothing usable (older firmware
 * sends none of it). Each malformed value is ignored as a whole; `aps` and `no_wifi` count only
 * with a valid `boot`.
 */
export function parseApReport(params: URLSearchParams): ApReport | null {
  const rawAp = params.get("ap")?.trim();
  const rawBoot = params.get("boot")?.trim();
  const ap = isApId(rawAp) ? rawAp : null;
  const boot = rawBoot !== undefined && /^[0-9a-f]{8}$/.test(rawBoot) ? rawBoot : null;
  const aps = boot ? parseAps(params.get("aps")) : null;
  const noWifi = boot ? parseSeconds(params.get("no_wifi")?.trim() ?? "") : null;
  if (ap === null && aps === null && noWifi === null) return null;
  return { ap, boot, aps, noWifi };
}

/** What the switch row remembers between two reports. */
export type ApState = {
  boot: string | null;
  totals: ApTotals | null;
  /** Time up to here has been counted (ms): new time never exceeds the time since then. */
  countedAt: number | null;
  /** The last report (ms). */
  seenAt: number | null;
};

/** Time to add to an hour: `ap` is an access point id, `other` or `none`. */
export type ApAmount = ApCount & { ap: string };

const ZERO: ApCount = { seconds: 0, signalSum: 0 };

function totalSeconds(totals: ApTotals): number {
  return Object.values(totals.aps).reduce((sum, c) => sum + c.seconds, totals.other.seconds + totals.noWifi);
}

function minus(a: ApCount, b: ApCount): ApCount {
  const seconds = Math.max(0, a.seconds - b.seconds);
  return { seconds, signalSum: Math.min(seconds * MAX_DBM, Math.max(0, a.signalSum - b.signalSum)) };
}

/**
 * The time in `next` that `base` (the same start's earlier totals) does not have.
 *
 * A switch that lets an access point go adds its seconds to `other`. Those were counted under the
 * access point already, so they come off what `other` grew by; if the access point is back since,
 * its new count started from zero. A count that went down without `other` growing by as much has
 * no such explanation and adds nothing.
 */
function newTime(base: ApTotals, next: ApTotals): ApAmount[] {
  const letGo = Object.entries(base.aps).filter(([ap, old]) => (next.aps[ap]?.seconds ?? -1) < old.seconds);
  const moved = letGo.reduce(
    (sum, [, old]) => ({ seconds: sum.seconds + old.seconds, signalSum: sum.signalSum + old.signalSum }),
    ZERO,
  );
  const explained = next.other.seconds - base.other.seconds >= moved.seconds;
  const wentDown = new Set(letGo.map(([ap]) => ap));
  const amounts: ApAmount[] = Object.entries(next.aps).map(([ap, count]) => {
    if (wentDown.has(ap)) return { ap, ...(explained ? count : ZERO) };
    return { ap, ...minus(count, base.aps[ap] ?? ZERO) };
  });
  const counted = { seconds: base.other.seconds + moved.seconds, signalSum: base.other.signalSum + moved.signalSum };
  amounts.push({ ap: AP_OTHER, ...minus(next.other, counted) });
  amounts.push({ ap: AP_NONE, seconds: Math.max(0, next.noWifi - base.noWifi), signalSum: 0 });
  return amounts.filter((amount) => amount.seconds > 0);
}

/** Scales the amounts down, keeping their shares, so that together they fit in `limit` seconds. */
function fit(amounts: ApAmount[], limit: number): ApAmount[] {
  const wanted = amounts.reduce((sum, a) => sum + a.seconds, 0);
  if (wanted <= limit) return amounts;
  return amounts
    .map((a) => {
      const seconds = Math.floor((a.seconds * limit) / wanted);
      return { ap: a.ap, seconds, signalSum: Math.round((a.signalSum * seconds) / a.seconds) };
    })
    .filter((a) => a.seconds > 0);
}

/** Access points past the hour's limit are counted together, as `other`. */
function limitAps(amounts: ApAmount[], hourAps: string[]): ApAmount[] {
  const known = new Set(hourAps.filter(isApId));
  const out = new Map<string, ApAmount>();
  for (const amount of [...amounts].sort((a, b) => b.seconds - a.seconds)) {
    let ap = amount.ap;
    if (isApId(ap) && !known.has(ap)) {
      if (known.size >= MAX_APS_PER_HOUR) ap = AP_OTHER;
      else known.add(ap);
    }
    const sum = out.get(ap);
    out.set(ap, {
      ap,
      seconds: (sum?.seconds ?? 0) + amount.seconds,
      signalSum: (sum?.signalSum ?? 0) + amount.signalSum,
    });
  }
  return [...out.values()];
}

/**
 * One report against what the switch row remembers: the state to store and the time to add to the
 * current hour. null: an older request of the same start that arrived late, so nothing changes.
 *
 * All the time one switch can add, over any number of reports, is the time that really passed
 * (plus SLACK_MS once), whatever it sends: `countedAt` moves forward by what was counted.
 */
export function applyApReport(
  stored: ApState,
  report: ApReport,
  nowMs: number,
  hourAps: string[],
): { state: ApState; amounts: ApAmount[] } | null {
  if (report.boot === null || (report.aps === null && report.noWifi === null)) {
    return { state: { ...stored, seenAt: nowMs }, amounts: [] };
  }
  const base: ApTotals =
    stored.boot === report.boot && stored.totals ? stored.totals : { aps: {}, other: ZERO, noWifi: 0 };
  // A part this report lacks (malformed) keeps its last value, so its time is counted next time.
  const next: ApTotals = {
    aps: report.aps?.aps ?? base.aps,
    other: report.aps?.other ?? base.other,
    noWifi: report.noWifi ?? base.noWifi,
  };
  // Letting an access point go keeps the sum of all the seconds, so within one start it only grows.
  const back = totalSeconds(next) < totalSeconds(base);
  if (back && stored.seenAt !== null && nowMs - stored.seenAt < LATE_REPORT_MS) return null;

  const from = Math.max(stored.countedAt ?? nowMs - FIRST_REPORT_MS, nowMs - AP_RETENTION_MS);
  const limit = Math.max(0, Math.floor((nowMs - from) / SEC));
  const amounts = back ? [] : limitAps(fit(newTime(base, next), limit), hourAps);
  const counted = amounts.reduce((sum, a) => sum + a.seconds, 0);
  return {
    state: {
      boot: report.boot,
      totals: next,
      // With a part missing, the time that passed stays open for it until the next report.
      countedAt: Math.max(from + counted * SEC, report.aps && report.noWifi !== null ? nowMs - SLACK_MS : 0),
      seenAt: nowMs,
    },
    amounts,
  };
}

/** The start of the hour `ms` is in. */
export function hourStart(ms: number): number {
  return Math.floor(ms / HOUR_MS) * HOUR_MS;
}

export type ApPeriodId = "24h" | "7d" | "30d";

export const AP_PERIODS: { id: ApPeriodId; label: string; ms: number }[] = [
  { id: "24h", label: "24 hours", ms: DAY_MS },
  { id: "7d", label: "7 days", ms: 7 * DAY_MS },
  { id: "30d", label: "30 days", ms: AP_RETENTION_MS },
];

/** One stored line: the time on `ap` (an id, `other` or `none`) within a period. */
export type ApPeriodRow = ApCount & {
  period: ApPeriodId;
  ap: string;
  /** The first hour with time on it, ISO. */
  first: string;
};

export type ApShare = {
  /** An access point id, or `other`. */
  ap: string;
  name: string | null;
  seconds: number;
  /** Average signal, dBm. */
  signal: number;
};

export type ApPeriod = {
  id: ApPeriodId;
  /** All the time the switch reported in the period, without Wi-Fi included. */
  seconds: number;
  /** The first hour with data (ISO), only when it is well after the period's start. */
  since: string | null;
  access_points: ApShare[];
  no_wifi_seconds: number;
};

/** The body of `GET /api/switches/{mac}/access-points`. */
export type ApDetails = {
  mac: string;
  bridgeid: string;
  now: { ap: string; name: string | null; signal: number | null; seen_at: string } | null;
  /** Only the periods that have data, shortest first. */
  periods: ApPeriod[];
};

export function apDetails(input: {
  mac: string;
  bridgeid: string;
  ap: string | null;
  seenAt: string | null;
  wifiSignal: WifiSignal | null;
  names: Record<string, string>;
  rows: ApPeriodRow[];
  nowMs: number;
}): ApDetails {
  const { ap, seenAt, wifiSignal, names, nowMs } = input;
  const nameOf = (id: string) => (Object.hasOwn(names, id) ? names[id] : null);
  // The signal belongs to `ap` only when both came with the same poll.
  const together = wifiSignal && seenAt && Math.abs(Date.parse(wifiSignal.seenAt) - Date.parse(seenAt)) < 60 * SEC;
  return {
    mac: input.mac,
    bridgeid: input.bridgeid,
    now: ap && seenAt ? { ap, name: nameOf(ap), signal: together ? wifiSignal.rssi : null, seen_at: seenAt } : null,
    periods: AP_PERIODS.flatMap(({ id, ms }) => {
      const rows = input.rows.filter((row) => row.period === id && row.seconds > 0);
      if (rows.length === 0) return [];
      const first = Math.min(...rows.map((row) => Date.parse(row.first)));
      return [
        {
          id,
          seconds: rows.reduce((sum, row) => sum + row.seconds, 0),
          since: first > nowMs - ms + 2 * HOUR_MS ? new Date(first).toISOString() : null,
          access_points: rows
            .filter((row) => row.ap !== AP_NONE)
            .sort((a, b) => Number(a.ap === AP_OTHER) - Number(b.ap === AP_OTHER) || b.seconds - a.seconds || a.ap.localeCompare(b.ap))
            .map((row) => ({
              ap: row.ap,
              name: nameOf(row.ap),
              seconds: row.seconds,
              signal: 0 - Math.round(row.signalSum / row.seconds),
            })),
          no_wifi_seconds: rows.find((row) => row.ap === AP_NONE)?.seconds ?? 0,
        },
      ];
    }),
  };
}

/**
 * "63%" for each part of a whole. The whole numbers add up to 100 (the largest remainders round
 * up), less what the parts under 1% ("<1%") take together. One never reads 100% next to those.
 */
export function shareTexts(parts: number[]): string[] {
  const total = parts.reduce((sum, part) => sum + part, 0);
  if (total <= 0) return parts.map(() => "0%");
  const exact = parts.map((part) => (part / total) * 100);
  const big = exact.map((_, i) => i).filter((i) => exact[i] >= 1);
  const tiny = exact.reduce((sum, pct) => sum + (pct < 1 ? pct : 0), 0);
  const whole = exact.map(Math.floor);
  const missing = 100 - Math.round(tiny) - big.reduce((sum, i) => sum + whole[i], 0);
  const byRemainder = [...big].sort((x, y) => exact[y] - whole[y] - (exact[x] - whole[x]));
  for (const i of byRemainder.slice(0, missing)) whole[i]++;
  return exact.map((pct, i) => {
    if (pct === 0) return "0%";
    if (pct < 1) return "<1%";
    return whole[i] === 100 && tiny > 0 ? ">99%" : `${whole[i]}%`;
  });
}

/** A name as stored: trimmed, null when empty (that clears it). */
export function parseApName(raw: unknown): { ok: true; name: string | null } | { ok: false } {
  if (raw === null) return { ok: true, name: null };
  if (typeof raw !== "string") return { ok: false };
  const name = raw.trim();
  if (name.length > AP_NAME_MAX || /\p{Cc}/u.test(name)) return { ok: false };
  return { ok: true, name: name || null };
}
