// The Wi-Fi report a switch sends on each config poll (docs/device-api.md, § `GET /api/device/config`,
// "Wi-Fi report"; contracts #121 and #123): signal, drops since start, last drop reason, up time,
// and the transmit power in use with the battery's limit.
// The switch's row keeps the latest report, lib/switch-reports-db.ts every one for 30 days, and
// lib/wifi-ap-db.ts the transmit power per hour; a switch on older firmware sends none.

import { agoText, minutesSince } from "@/lib/ago";

export type WifiReport = {
  /** dBm of the access point the switch is joined to, read at poll time. */
  rssi: number | null;
  /** Wi-Fi disconnects since the switch started (the first join not counted). */
  drops: number | null;
  /** ESP-IDF `wifi_err_reason_t` of the last disconnect; null when there was none. */
  reason: number | null;
  /** Minutes since the switch started. */
  uptimeMin: number | null;
  /** Transmit power cap in use, dBm (Round 0.18.0). */
  txPower: number | null;
  /** The most the switch transmits on battery, dBm, when it learned that more makes it drop. */
  txLimit: number | null;
};

/** The stored report, as the Switches page reads it. */
export type WifiSignal = WifiReport & {
  /** When the console got it. */
  seenAt: string;
};

const MAX_COUNT = 2_000_000_000;

function intOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isInteger(n) ? n : null;
}

// Postgres numeric comes back as a string.
function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** The stored report of a `switches` row (`wifi_rssi`, `wifi_drops`, …), or null when it never sent one. */
export function wifiSignalOfRow(row: Record<string, unknown>): WifiSignal | null {
  if (!row.wifi_seen_at) return null;
  const seen = row.wifi_seen_at;
  return {
    rssi: intOrNull(row.wifi_rssi),
    drops: intOrNull(row.wifi_drops),
    reason: intOrNull(row.wifi_reason),
    uptimeMin: intOrNull(row.uptime_min),
    txPower: numOrNull(row.wifi_tx_power),
    txLimit: numOrNull(row.wifi_tx_limit),
    seenAt: seen instanceof Date ? seen.toISOString() : String(seen),
  };
}

function parseInteger(raw: string | null, min: number, max: number): number | null {
  if (raw === null) return null;
  const value = raw.trim();
  if (!/^-?\d{1,10}$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

// dBm with up to two decimals, 0 to 30 (an ESP32 transmits 2 to 21).
function parseDbm(raw: string | null): number | null {
  if (raw === null) return null;
  const value = raw.trim();
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(value)) return null;
  const n = Number(value);
  return n <= 30 ? n : null;
}

/**
 * The report in a poll's query, or null when it carries none of its values. A value that is missing
 * or malformed is null, never an error. `wifi_reason` alone is not a report: it means nothing
 * without the rest.
 */
export function parseWifiReport(params: URLSearchParams): WifiReport | null {
  const rssi = parseInteger(params.get("rssi"), -127, 0);
  const drops = parseInteger(params.get("wifi_drops"), 0, MAX_COUNT);
  const uptimeMin = parseInteger(params.get("uptime"), 0, MAX_COUNT);
  if (rssi === null && drops === null && uptimeMin === null) return null;
  const reason = parseInteger(params.get("wifi_reason"), 0, 255);
  const txPower = parseDbm(params.get("tx_power"));
  const txLimit = parseDbm(params.get("tx_limit"));
  return { rssi, drops, reason, uptimeMin, txPower, txLimit };
}

export type SignalLevel = "strong" | "fair" | "weak";

/** Plain-word signal level. Thresholds suit a 2.4 GHz home network and an ESP32 antenna. */
export function signalLevel(rssi: number): SignalLevel {
  if (rssi >= -67) return "strong";
  if (rssi >= -75) return "fair";
  return "weak";
}

// ESP-IDF `wifi_err_reason_t` values a home switch actually meets, in words.
const REASONS: Record<number, string> = {
  1: "unspecified",
  2: "authentication expired",
  3: "the access point ended the connection",
  4: "idle too long",
  5: "the access point is full",
  6: "the access point no longer knew it",
  7: "the access point no longer knew it",
  8: "the switch disconnected",
  15: "the password handshake timed out",
  23: "802.1X authentication failed",
  34: "too many lost packets",
  200: "lost the access point's beacon",
  201: "network not found",
  202: "sign-in to the network failed",
  203: "could not associate",
  204: "the password handshake timed out",
  205: "connection failed",
  206: "the access point restarted",
  207: "roaming",
};

export function reasonText(reason: number): string {
  return REASONS[reason] ?? `reason ${reason}`;
}

export function uptimeText(min: number): string {
  if (min < 60) return `${min} min`;
  const hr = Math.floor(min / 60);
  if (hr < 48) return `${hr} h`;
  return `${Math.floor(hr / 24)} days`;
}

export type WifiSignalRows = {
  /** "Strong · -58 dBm"; null when the report has no signal. */
  signal: string | null;
  weak: boolean;
  /** "2 in 3 days · the last: lost the access point's beacon"; null when the report has no count. */
  drops: string | null;
  /** "3 h ago" when the report is older than an idle check-in, else null. */
  stale: string | null;
  /** "8.5 dBm"; null when the report has no transmit power. */
  tx: string | null;
  /** "14 dBm" when the switch learned a lower maximum on battery, else null. */
  txLimit: string | null;
};

/** "-58 dBm", "8.5 dBm": how the console writes dBm everywhere. */
export function dbmText(dbm: number): string {
  return `${Number(dbm.toFixed(2))} dBm`;
}

const LEVEL_WORD: Record<SignalLevel, string> = { strong: "Strong", fair: "Fair", weak: "Weak" };

/** "Strong · -58 dBm". */
export function signalText(rssi: number): string {
  return `${LEVEL_WORD[signalLevel(rssi)]} · ${dbmText(rssi)}`;
}

/**
 * "3 h ago" for a report older than an idle check-in, else null. An idle switch reports every
 * 30 min; its age is said only when it is older than that.
 */
export function staleText(seenAt: string | null, nowMs: number): string | null {
  const age = minutesSince(seenAt, nowMs);
  return age !== null && age > 45 ? agoText(age) : null;
}

/**
 * The Wi-Fi report rows in a switch's details on the Switches page; null when it never sent one.
 */
export function wifiSignalRows(signal: WifiSignal | null, nowMs: number): WifiSignalRows | null {
  if (!signal) return null;
  const level = signal.rssi !== null ? signalLevel(signal.rssi) : null;
  let drops: string | null = null;
  if (signal.drops !== null) {
    const span =
      signal.uptimeMin !== null && signal.uptimeMin >= 1 ? ` in ${uptimeText(signal.uptimeMin)}` : " since it started";
    drops = signal.drops === 0 ? `None${span}` : `${signal.drops}${span}`;
    if (signal.drops > 0 && signal.reason !== null) drops += ` · the last: ${reasonText(signal.reason)}`;
  }
  if (level === null && drops === null) return null;
  return {
    signal: signal.rssi !== null ? signalText(signal.rssi) : null,
    weak: level === "weak",
    drops,
    stale: staleText(signal.seenAt, nowMs),
    tx: signal.txPower !== null ? dbmText(signal.txPower) : null,
    txLimit: signal.txLimit !== null ? dbmText(signal.txLimit) : null,
  };
}

/** The Networks page's compact report cells (contract #121, #123): the full words go in `title`. */
export type WifiSignalCompact = {
  /** Strong, fair or weak; null when the report has no signal. */
  level: SignalLevel | null;
  /** "↓-49": received, dBm. */
  rx: string | null;
  /** "↑8.5": the transmit power cap, dBm. */
  tx: string | null;
  /** "max 14": the battery limit, dBm. */
  limit: string | null;
  /** The signal cell's words, for a tooltip and screen readers. */
  signalTitle: string | null;
  /** Drops since the switch started; null when not reported. */
  drops: number | null;
  /** "11 h" since it started; null right after a start. */
  span: string | null;
  /** The drops cell's words. */
  dropsTitle: string | null;
  /** "3 h ago" when the report is older than an idle check-in, else null. */
  stale: string | null;
};

export function wifiSignalCompact(signal: WifiSignal | null, nowMs: number): WifiSignalCompact | null {
  const rows = wifiSignalRows(signal, nowMs);
  if (!signal || !rows) return null;
  const level = signal.rssi !== null ? signalLevel(signal.rssi) : null;
  const dbm = (value: number) => `${Number(value.toFixed(2))}`;
  const stale = rows.stale ? ` · reported ${rows.stale}` : "";
  const parts = [rows.signal, rows.tx ? `transmits at ${rows.tx}` : null, rows.txLimit ? `limited to ${rows.txLimit} on battery` : null];
  const signalWords = parts.filter((part): part is string => part !== null).join(" · ");
  return {
    level,
    rx: signal.rssi !== null ? `↓${signal.rssi}` : null,
    tx: signal.txPower !== null ? `↑${dbm(signal.txPower)}` : null,
    limit: signal.txLimit !== null ? `max ${dbm(signal.txLimit)}` : null,
    signalTitle: signalWords ? `${signalWords}${stale}` : null,
    drops: signal.drops,
    span: signal.uptimeMin !== null && signal.uptimeMin >= 1 ? uptimeText(signal.uptimeMin) : null,
    dropsTitle: rows.drops ? `${rows.drops}${rows.signal ? "" : stale}` : null,
    stale: rows.stale,
  };
}
