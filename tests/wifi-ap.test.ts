import { describe, expect, it } from "vitest";
import {
  MAX_APS_PER_HOUR,
  apDetails,
  applyApReport,
  hourStart,
  parseApName,
  parseApReport,
  shareTexts,
  type ApAmount,
  type ApReport,
  type ApState,
} from "@/lib/wifi-ap";

const A = "a1b2c3";
const B = "0d0e0f";
const C = "00000c";
const T0 = Date.parse("2026-12-23T10:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const parse = (query: string) => parseApReport(new URLSearchParams(query));

describe("parseApReport", () => {
  it("reads the four values", () => {
    expect(parse(`boot=0123abcd&ap=${A}&aps=${A}.100.6500,${B}.20.1600,other.5.400&no_wifi=7`)).toEqual({
      boot: "0123abcd",
      ap: A,
      aps: { aps: { [A]: { seconds: 100, signalSum: 6500 }, [B]: { seconds: 20, signalSum: 1600 } }, other: { seconds: 5, signalSum: 400 } },
      noWifi: 7,
    });
  });

  it("is null for a switch that sends none of it", () => {
    expect(parse("mac=aabbccddeeff&rev=1&rssi=-60&uptime=5")).toBeNull();
  });

  it("counts totals only with a valid boot, and keeps ap without one", () => {
    for (const boot of ["", "&boot=", "&boot=0123ABCD", "&boot=0123abc", "&boot=0123abcde", "&boot=0123abcg"]) {
      expect(parse(`ap=${A}&aps=${A}.100.6500&no_wifi=7${boot}`)).toEqual({ ap: A, boot: null, aps: null, noWifi: null });
      expect(parse(`aps=${A}.100.6500&no_wifi=7${boot}`)).toBeNull();
    }
  });

  it("ignores a malformed aps as a whole and keeps the rest", () => {
    const seven = Array.from({ length: 7 }, (_, i) => `00000${i}.1.50`).join(",");
    for (const aps of [
      "",
      `${A}.100`,
      `${A}.100.6500.1`,
      `${A}.-1.0`,
      `${A}.1.5.0`,
      `${A}.1e3.50`,
      `${A.toUpperCase()}.100.6500`,
      `a1b2c3d4e5f6.100.6500`,
      `${A}.100.6500,`,
      `${A}.100.6500,${A}.1.50`,
      `other.1.50,other.1.50`,
      `none.10.0`,
      `__proto__.1.1`,
      `${A}.0.50`,
      `${A}.10.1271`,
      `${A}.99999999999.50`,
      `${A}.9999999999.50`,
      seven,
      `${seven},other.1.50`,
    ]) {
      expect(parse(`boot=0123abcd&no_wifi=7&aps=${encodeURIComponent(aps)}`), aps).toEqual({ ap: null, boot: "0123abcd", aps: null, noWifi: 7 });
    }
  });

  it("a sum past 2^32 (a switch that runs for years) is read and counted exactly", () => {
    const at = (seconds: number) => parse(`boot=0123abcd&ap=${A}&aps=${A}.${seconds}.${seconds * 70}&no_wifi=0`)!;
    const year = 2 * 365 * 86_400;
    expect(year * 70).toBeGreaterThan(2 ** 32);
    const { each, state } = run([[0, at(year)], [30, at(year + 1800)]]);
    expect(state.totals?.aps[A]).toEqual({ seconds: year + 1800, signalSum: (year + 1800) * 70 });
    expect(each[1]).toEqual([{ ap: A, seconds: 1800, signalSum: 126_000 }]);
    expect(parse(`boot=0123abcd&aps=${A}.2000000000.254000000000`)?.aps?.aps[A].signalSum).toBe(254_000_000_000);
  });

  it("ignores a malformed ap or no_wifi alone", () => {
    for (const bad of ["-1", "1.5", "x", "", "99999999999"]) {
      expect(parse(`boot=0123abcd&ap=${A}&no_wifi=${bad}`)?.noWifi, bad).toBeNull();
    }
    for (const bad of ["", "A1B2C3", "a1b2c", "a1b2c3d4e5f6", "other"]) {
      expect(parse(`boot=0123abcd&ap=${bad}&no_wifi=1`)?.ap, bad).toBeNull();
    }
  });
});

const EMPTY: ApState = { boot: null, totals: null, countedAt: null, seenAt: null };

/** `{ a1b2c3: 100 }` at -60 dBm. */
function report(boot: string, aps: Record<string, number>, noWifi = 0): ApReport {
  const { other = 0, ...rest } = aps;
  const count = (seconds: number) => ({ seconds, signalSum: seconds * 60 });
  return {
    ap: Object.keys(rest)[0] ?? null,
    boot,
    aps: { aps: Object.fromEntries(Object.entries(rest).map(([ap, s]) => [ap, count(s)])), other: count(other) },
    noWifi,
  };
}

/** Feeds reports at times (minutes after T0) and adds up what was counted. */
function run(steps: [min: number, report: ApReport][], start: ApState = EMPTY) {
  let state = start;
  const total: Record<string, number> = {};
  const each: ApAmount[][] = [];
  for (const [min, next] of steps) {
    const out = applyApReport(state, next, T0 + min * MIN, []);
    if (out) state = out.state;
    each.push(out?.amounts ?? []);
    for (const a of out?.amounts ?? []) {
      expect(a.seconds).toBeGreaterThan(0);
      expect(a.signalSum).toBeGreaterThanOrEqual(0);
      total[a.ap] = (total[a.ap] ?? 0) + a.seconds;
    }
  }
  return { state, total, each };
}

describe("applyApReport", () => {
  it("counts the first report whole, then only what is new", () => {
    const { total, each } = run([
      [0, report("00000001", { [A]: 300 }, 10)],
      [30, report("00000001", { [A]: 1500, [B]: 600 }, 10)],
    ]);
    expect(each[1]).toEqual([
      { ap: A, seconds: 1200, signalSum: 72_000 },
      { ap: B, seconds: 600, signalSum: 36_000 },
    ]);
    expect(total).toEqual({ [A]: 1500, [B]: 600, none: 10 });
  });

  it("counts a repeated report once, and loses nothing with a lost poll", () => {
    const first = report("00000001", { [A]: 300 });
    const last = report("00000001", { [A]: 3900 }, 0);
    expect(run([[0, first], [0, first], [1, first], [60, last], [60, last]]).total).toEqual({ [A]: 3900 });
  });

  it("starts again after a restart", () => {
    const { total } = run([
      [0, report("00000001", { [A]: 300 }, 5)],
      [30, report("00000002", { [A]: 200 }, 20)],
      [31, report("00000002", { [A]: 260 }, 20)],
    ]);
    expect(total).toEqual({ [A]: 560, none: 25 });
  });

  it("does not count again the time of an access point that moved to other", () => {
    const { total } = run([
      [0, report("00000001", { [A]: 300, [B]: 50 })],
      // B was let go with 70 s: 50 are counted already.
      [10, report("00000001", { [A]: 800, [C]: 80, other: 70 })],
      // It came back, and C went.
      [20, report("00000001", { [A]: 1300, [B]: 100, other: 150 })],
    ]);
    expect(total).toEqual({ [A]: 1300, [B]: 150, [C]: 80, other: 20 });
    expect(Object.values(total).reduce((a, b) => a + b)).toBe(1550);
  });

  it("an access point let go and back between two reports counts from zero again", () => {
    const { total } = run([
      [0, report("00000001", { [A]: 300, [B]: 50 })],
      [10, report("00000001", { [A]: 800, [B]: 5, other: 60 })],
    ]);
    expect(total).toEqual({ [A]: 800, [B]: 55, other: 10 });
  });

  it("a counter that goes down with no such reason adds nothing", () => {
    const { total } = run([
      [0, report("00000001", { [A]: 300, [B]: 50 })],
      [10, report("00000001", { [A]: 800, [B]: 5 })],
      [11, report("00000001", { [A]: 830, [B]: 35 })],
    ]);
    expect(total).toEqual({ [A]: 830, [B]: 80 });
  });

  it("ignores an older report that arrives late, and takes lower totals later as a new base", () => {
    const steps: [number, ApReport][] = [
      [0, report("00000001", { [A]: 300 })],
      [1, report("00000001", { [A]: 360 })],
      [1.1, report("00000001", { [A]: 330 })],
      [2, report("00000001", { [A]: 420 })],
    ];
    expect(run(steps).total).toEqual({ [A]: 420 });
    const { total } = run([...steps, [32, report("00000001", { [A]: 10 })], [33, report("00000001", { [A]: 70 })]]);
    expect(total).toEqual({ [A]: 480 });
  });

  it("an implausible jump is cut to the time that passed, with the shares kept", () => {
    const { total } = run([
      [0, report("00000001", { [A]: 60 })],
      [30, report("00000001", { [A]: 1_000_060, [B]: 3_000_000 })],
    ]);
    const added = total[A] - 60 + total[B];
    expect(added).toBeLessThanOrEqual(30 * 60 + 120);
    expect(added).toBeGreaterThanOrEqual(30 * 60);
    expect(total[B] / (total[A] - 60)).toBeCloseTo(3, 1);
  });

  it("many fast reports with made-up totals and starts can't add more than the time that passed", () => {
    const steps: [number, ApReport][] = Array.from({ length: 600 }, (_, i) => [
      i / 60,
      report((i + 1).toString(16).padStart(8, "0"), { [A]: 1_000_000 }),
    ]);
    const { each } = run([[0, report("ffffffff", { [A]: 1 })], ...steps]);
    const added = each.slice(1).flat().reduce((sum, a) => sum + a.seconds, 0);
    expect(added).toBeLessThanOrEqual(10 * 60 + 120);
  });

  it("counts a day at most in a switch's first report", () => {
    const { total } = run([[0, report("00000001", { [A]: 10 * 86_400 })]]);
    expect(total).toEqual({ [A]: 86_400 });
  });

  it("network delay between reports loses nothing", () => {
    const { total } = run([
      [0.2, report("00000001", { [A]: 60 })],
      [0.5, report("00000001", { [A]: 90 })],
      [0.9, report("00000001", { [A]: 120 })],
      [1.4, report("00000001", { [A]: 150 })],
    ]);
    expect(total).toEqual({ [A]: 150 });
  });

  it("a part that was malformed is counted with the next report", () => {
    const { total } = run([
      [0, report("00000001", { [A]: 300 }, 5)],
      [10, { ap: A, boot: "00000001", aps: null, noWifi: 9 }],
      [20, report("00000001", { [A]: 1490 }, 9)],
    ]);
    expect(total).toEqual({ [A]: 1490, none: 9 });
  });

  it("boot and no_wifi without aps is a report; the access points follow when they have a second", () => {
    const early = parse("boot=00000002&ap=a1b2c3&no_wifi=9");
    expect(early).toEqual({ ap: A, boot: "00000002", aps: null, noWifi: 9 });
    const { total } = run([
      [0, report("00000001", { [A]: 300 })],
      [10, early!],
      [11, report("00000002", { [A]: 60 }, 9)],
    ]);
    expect(total).toEqual({ [A]: 360, none: 9 });
  });

  it("ap alone keeps the totals as they are", () => {
    const before = run([[0, report("00000001", { [A]: 300 })]]).state;
    const out = applyApReport(before, { ap: B, boot: null, aps: null, noWifi: null }, T0 + MIN, []);
    expect(out).toEqual({ state: { ...before, seenAt: T0 + MIN }, amounts: [] });
  });

  it("puts access points past the hour's limit under other", () => {
    const hourAps = Array.from({ length: MAX_APS_PER_HOUR - 1 }, (_, i) => `f000${i.toString(16).padStart(2, "0")}`);
    const out = applyApReport(EMPTY, report("00000001", { [A]: 300, [B]: 200, [hourAps[0]]: 100 }), T0, [...hourAps, "other", "none"]);
    expect(out?.amounts.map((a) => [a.ap, a.seconds])).toEqual([[A, 300], ["other", 200], [hourAps[0], 100]]);
  });
});

describe("apDetails", () => {
  const nowMs = T0 + 20 * MIN;
  const iso = (ms: number) => new Date(ms).toISOString();
  const base = { mac: "aabbccddeeff", bridgeid: "B1", ap: A, seenAt: iso(nowMs), wifiSignal: null, names: { [A]: "Hall" }, nowMs };
  const signal = { rssi: -71, drops: 0, reason: null, uptimeMin: 1, txPower: null, txLimit: null };

  it("gives the shares, the average signal and the time without Wi-Fi; no Wi-Fi and other last", () => {
    const first = iso(hourStart(nowMs) - 23 * HOUR);
    const row = (ap: string, seconds: number, dbm: number) => ({ period: "24h" as const, ap, seconds, signalSum: seconds * dbm, first });
    const out = apDetails({ ...base, rows: [row("none", 500, 0), row("other", 400, 80), row(B, 100, 71.4), row(A, 300, 60)] });
    expect(out.periods).toEqual([
      {
        id: "24h",
        seconds: 1300,
        since: null,
        access_points: [
          { ap: A, name: "Hall", seconds: 300, signal: -60 },
          { ap: B, name: null, seconds: 100, signal: -71 },
          { ap: "other", name: null, seconds: 400, signal: -80 },
        ],
        no_wifi_seconds: 500,
      },
    ]);
  });

  it("says since when only for a period the data does not cover", () => {
    const first = iso(hourStart(nowMs) - 23 * HOUR);
    const rows = (["24h", "7d", "30d"] as const).map((period) => ({ period, ap: A, seconds: 10, signalSum: 600, first }));
    expect(apDetails({ ...base, rows }).periods.map((p) => p.since)).toEqual([null, first, first]);
  });

  it("has no now without an access point, and its signal only from the same poll", () => {
    expect(apDetails({ ...base, ap: null, rows: [] })).toMatchObject({ now: null, periods: [] });
    expect(apDetails({ ...base, wifiSignal: { ...signal, seenAt: iso(nowMs - 300) }, rows: [] }).now?.signal).toBe(-71);
    expect(apDetails({ ...base, wifiSignal: { ...signal, seenAt: iso(nowMs + DAY) }, rows: [] }).now?.signal).toBeNull();
  });
});

describe("shareTexts and parseApName", () => {
  it("never rounds a share to nothing or to everything", () => {
    expect(shareTexts([99_999, 1, 0])).toEqual([">99%", "<1%", "0%"]);
    expect(shareTexts([10, 0])).toEqual(["100%", "0%"]);
    expect(shareTexts([0])).toEqual(["0%"]);
    expect(shareTexts([])).toEqual([]);
  });

  it("the shares shown add up to 100", () => {
    expect(shareTexts([1, 1, 1])).toEqual(["34%", "33%", "33%"]);
    expect(shareTexts([335, 335, 330])).toEqual(["34%", "33%", "33%"]);
    expect(shareTexts([405, 305, 290])).toEqual(["41%", "30%", "29%"]);
    // Four of 0.75% are 3% together.
    expect(shareTexts([97, 0.75, 0.75, 0.75, 0.75])).toEqual(["97%", "<1%", "<1%", "<1%", "<1%"]);
    for (let n = 1; n < 400; n++) {
      const parts = [n * 7, 1000 - n, (n * n) % 911, 13 * (n % 5)];
      const total = parts.reduce((a, b) => a + b);
      const tiny = parts.filter((p) => (p / total) * 100 < 1).reduce((a, b) => a + (b / total) * 100, 0);
      const shown = shareTexts(parts).filter((text) => /^\d/.test(text)).reduce((sum, text) => sum + parseInt(text), 0);
      expect(shown, String(parts)).toBe(100 - Math.round(tiny));
    }
  });

  it("trims, clears and limits a name", () => {
    expect(parseApName("  Living room ")).toEqual({ ok: true, name: "Living room" });
    expect(parseApName("   ")).toEqual({ ok: true, name: null });
    expect(parseApName(null)).toEqual({ ok: true, name: null });
    expect(parseApName("x".repeat(40)).ok).toBe(true);
    // Joined and flag emoji keep their format characters.
    for (const name of ["👨‍👩‍👧 Kids", "🏳️‍🌈", "🇨🇱 Casa"]) expect(parseApName(name)).toEqual({ ok: true, name });
    for (const bad of ["x".repeat(41), "a\u0000b", 5, undefined, {}]) expect(parseApName(bad).ok).toBe(false);
  });
});
