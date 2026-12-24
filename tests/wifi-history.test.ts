import { afterEach, describe, expect, it, vi } from "vitest";
import {
  apLabel,
  apSlots,
  chartStepHours,
  chartSteps,
  clampWindow,
  homeTotals,
  hourTime,
  moveWindow,
  presetOf,
  presetWindow,
  rebaseWindow,
  resizeWindow,
  slotOf,
  switchTotals,
  timeline,
  type ApHistory,
  type ApHourRow,
  type SwitchHistory,
  type TxHourRow,
} from "@/lib/wifi-history";
import { getAccessPointHistory } from "@/lib/wifi-api";

const A = "a1b2c3";
const B = "0d0e0f";
const C = "c0c0c0";
const D = "d0d0d0";
const START = Date.parse("2026-11-23T15:00:00Z");
const HOUR = 3_600_000;

const sw = (ap_hours: ApHourRow[], tx_hours: TxHourRow[] = [], mac = "aabbccddee01"): SwitchHistory => ({ mac, ap_hours, tx_hours });
/** `seconds` on an access point at a signal. */
const on = (hour: number, ap: string, seconds = 3600, dbm = -60): ApHourRow => [hour, ap, seconds, ap === "none" ? 0 : -dbm * seconds];
const range = (from: number, to: number, ap: string, seconds = 3600, dbm = -60) =>
  Array.from({ length: to - from }, (_, i) => on(from + i, ap, seconds, dbm));
/** Answered 10 minutes into the last hour. */
const home = (...switches: SwitchHistory[]): ApHistory => ({
  bridgeid: "B1", start: new Date(START).toISOString(), hours: 720, now: new Date(START + 719 * HOUR + 600_000).toISOString(), names: {}, switches,
});

describe("the window", () => {
  it("presets end now, and are recognized", () => {
    expect(presetWindow("3h")).toEqual({ from: 717, to: 720 });
    expect(presetWindow("24h")).toEqual({ from: 696, to: 720 });
    expect(presetWindow("7d")).toEqual({ from: 552, to: 720 });
    expect(presetWindow("30d")).toEqual({ from: 0, to: 720 });
    expect(presetOf({ from: 552, to: 720 })).toBe("7d");
    expect(presetOf({ from: 551, to: 719 })).toBeNull();
    expect(presetOf({ from: 600, to: 720 })).toBeNull();
  });

  it("clamps to whole hours, in order, at least 3 of them", () => {
    expect(clampWindow({ from: 20.4, to: 10.6 })).toEqual({ from: 11, to: 20 });
    expect(clampWindow({ from: 100, to: 101 })).toEqual({ from: 100, to: 103 });
    expect(clampWindow({ from: 719, to: 720 })).toEqual({ from: 717, to: 720 });
    expect(clampWindow({ from: -50, to: 900 })).toEqual({ from: 0, to: 720 });
    expect(clampWindow({ from: -50, to: -40 })).toEqual({ from: 0, to: 3 });
  });

  it("moves without changing length, and resizes one edge", () => {
    expect(moveWindow({ from: 100, to: 124 }, 24)).toEqual({ from: 124, to: 148 });
    expect(moveWindow({ from: 100, to: 124 }, -500)).toEqual({ from: 0, to: 24 });
    expect(moveWindow({ from: 100, to: 124 }, 5000)).toEqual({ from: 696, to: 720 });
    expect(resizeWindow({ from: 100, to: 124 }, "from", 130)).toEqual({ from: 121, to: 124 });
    expect(resizeWindow({ from: 100, to: 124 }, "from", -3)).toEqual({ from: 0, to: 124 });
    expect(resizeWindow({ from: 100, to: 124 }, "to", 90)).toEqual({ from: 100, to: 103 });
    expect(resizeWindow({ from: 100, to: 124 }, "to", 130.6)).toEqual({ from: 100, to: 131 });
  });

  it("over a newer answer, one that ends now follows it and another keeps its dates", () => {
    const next = { start: new Date(START + 2 * HOUR).toISOString() };
    expect(rebaseWindow({ from: 696, to: 720 }, home(), next)).toEqual({ from: 696, to: 720 });
    expect(rebaseWindow({ from: 100, to: 124 }, home(), next)).toEqual({ from: 98, to: 122 });
    expect(rebaseWindow({ from: 1, to: 25 }, home(), next)).toEqual({ from: 0, to: 24 });
    expect(hourTime(home(), 2)).toBe(START + 2 * HOUR);
  });
});

describe("switchTotals", () => {
  it("empty: nothing reported, no shares", () => {
    expect(switchTotals(sw([]), presetWindow("30d"))).toEqual({ mac: "aabbccddee01", seconds: 0, aps: [] });
    expect(switchTotals(sw(range(0, 5, A)), { from: 5, to: 11 }).aps).toEqual([]);
  });

  it("weights the signal by seconds and leaves unreported time out", () => {
    // 3 h of the window have no row at all.
    const totals = switchTotals(sw([on(0, A, 3600, -50), on(1, A, 600, -80), on(1, B, 3000, -70), on(2, "none", 1800), on(6, B)]), { from: 0, to: 6 });
    expect(totals.seconds).toBe(9000);
    expect(totals.aps).toEqual([
      { ap: A, seconds: 4200, signal: -54, share: 4200 / 9000 },
      { ap: B, seconds: 3000, signal: -70, share: 3000 / 9000 },
      { ap: "none", seconds: 1800, signal: null, share: 0.2 },
    ]);
  });

  it("orders by use with other and none last, whatever their time", () => {
    const totals = switchTotals(sw([on(0, "none", 9000), on(0, "other", 5000), on(0, B, 10), on(0, A, 20)]), presetWindow("30d"));
    expect(totals.aps.map(({ ap }) => ap)).toEqual([A, B, "other", "none"]);
    expect(totals.aps[2].signal).toBe(-60);
    expect(totals.aps.reduce((sum, { share }) => sum + share, 0)).toBeCloseTo(1);
  });
});

describe("homeTotals", () => {
  const day = presetWindow("24h");
  const switchesOn = (history: ApHistory, win = day) => Object.fromEntries(homeTotals(history, win).aps.map((t) => [t.ap, t.switches]));

  it("empty home", () => {
    expect(homeTotals(home(sw([])), day)).toMatchObject({ aps: [], reporting: 0 });
    expect(homeTotals(home(), day)).toMatchObject({ switches: [], aps: [], reporting: 0 });
  });

  it("averages switches over the finished hours: the running one doesn't pull them down", () => {
    // Running hour: one has reported 10 min of it, the other nothing yet.
    const history = home(sw([...range(696, 719, A), on(719, A, 600)]), sw([...range(696, 708, A), ...range(708, 719, B)]));
    const totals = homeTotals(history, day);
    expect(totals.coveredSeconds).toBe(23 * 3600);
    expect(totals.reporting).toBe(2);
    expect(totals.aps[0].switches).toBeCloseTo(1 + 12 / 23);
    expect(totals.aps[1].switches).toBeCloseTo(11 / 23);
    expect(totals.aps[0].shares + totals.aps[1].shares).toBeCloseTo(2);
    expect(totals.aps[0].seconds).toBe(35 * 3600 + 600);
  });

  it("an access point seen only in the running hour has no average yet, and says so", () => {
    // A day on A, then ten minutes on B in the hour that is still running.
    const moved = homeTotals(home(sw([...range(696, 719, A), on(719, B, 600)])), day);
    expect(moved.aps.map(({ ap, switches, fresh }) => [ap, switches, fresh])).toEqual([
      [A, 1, false],
      [B, 0, true],
    ]);
    expect(moved.aps[1].shares).toBeGreaterThan(0);
    // With only the running hour to go by, the average is over it: nothing is left out.
    const only = homeTotals(home(sw([on(719, B, 600)])), day);
    expect(only.aps.map(({ ap, fresh }) => [ap, fresh])).toEqual([[B, false]]);
  });

  it("hours before the first data, and hours the whole home was silent, are not covered", () => {
    expect(switchesOn(home(sw([...range(714, 716, A), ...range(717, 719, A)])))[A]).toBeCloseTo(1);
  });

  it("a switch off while others report counts for less", () => {
    const totals = homeTotals(home(sw(range(696, 719, A)), sw(range(696, 698, B))), day);
    expect(totals.aps.find(({ ap }) => ap === B)).toMatchObject({ switches: 2 / 23, shares: 1 });
  });

  it("an hour over 3600 s never makes one switch count as two", () => {
    // Its first report brought a day of time, in one hour.
    const first = home(sw([on(710, A, 64_800), on(710, B, 21_600), ...range(711, 719, A)]));
    const { [A]: a, [B]: b } = switchesOn(first);
    expect(a + b).toBeCloseTo(1);
    // 5400 s, then 1800 s: the same switch, all the time on A.
    expect(switchesOn(home(sw([on(716, A, 5400), on(717, A, 1800), on(718, A)])))[A]).toBeCloseTo(1);
  });

  it("with only the running hour, averages over the part of it that passed", () => {
    const totals = homeTotals(home(sw([on(719, A, 1800)]), sw([on(719, B, 300), on(719, "none", 150)])), day);
    expect(totals.coveredSeconds).toBe(600);
    expect(totals.aps.map(({ ap, switches }) => [ap, switches])).toEqual([[A, 1], [B, 0.5], ["none", 0.25]]);
  });

  it("averages the signal over every switch, by seconds", () => {
    const totals = homeTotals(home(sw([on(700, A, 3000, -50)]), sw([on(700, A, 1000, -70)])), day);
    expect(totals.aps[0].signal).toBe(-55);
  });
});

describe("timeline", () => {
  it("covers the 30 days; each switch that reported is one, split by its time", () => {
    const { steps, switches } = timeline(home(sw([on(0, A, 5400), on(1, "none", 1800)]), sw([on(5, B), on(719, "other", 60)]), sw([])));
    expect(switches).toBe(2);
    expect(steps).toHaveLength(120);
    expect(steps[0]).toEqual({ from: 0, to: 6, reporting: 2, parts: [{ ap: B, switches: 1 }, { ap: A, switches: 0.75 }, { ap: "none", switches: 0.25 }] });
    expect(steps[1]).toEqual({ from: 6, to: 12, reporting: 0, parts: [] });
    expect(steps[119]).toEqual({ from: 714, to: 720, reporting: 1, parts: [{ ap: "other", switches: 1 }] });
  });

  it("takes any step", () => {
    expect(timeline(home(), 1).steps).toHaveLength(720);
    expect(timeline(home(), 7).steps.at(-1)).toMatchObject({ from: 714, to: 720 });
  });
});

describe("chartSteps", () => {
  it("splits the window in at most 100 steps of whole hours", () => {
    expect(chartSteps(sw([]), presetWindow("24h"))).toHaveLength(24);
    expect(chartStepHours(presetWindow("7d"))).toBe(2);
    expect(chartSteps(sw([]), presetWindow("7d"))).toHaveLength(84);
    expect(chartSteps(sw([]), presetWindow("30d"))).toHaveLength(90);
    const odd = chartSteps(sw([on(110, A)]), { from: 10, to: 111 });
    expect(odd).toHaveLength(51);
    expect(odd.at(-1)).toEqual({ from: 110, to: 111, ap: A, signal: -60, power: null, limit: null });
  });

  it("empty, connected, and mostly without Wi-Fi", () => {
    const steps = chartSteps(
      sw([
        on(1, A, 2000, -50), on(1, B, 1000, -80), on(1, "none", 600),
        on(2, A, 1000), on(2, "none", 2600),
        on(3, B, 1800), on(3, A, 1800),
        on(4, "other", 7200, -71),
        on(5, A, 1000), on(5, B, 1100), on(5, "none", 1500),
      ]),
      { from: 0, to: 6 },
    );
    expect(steps.map(({ ap, signal }) => [ap, signal])).toEqual([
      [null, null], [A, -60], ["none", null], [B, -60], ["other", -71], [B, -60],
    ]);
  });

  it("takes the highest power and the lowest limit, also when the limit came later", () => {
    const steps = chartSteps(sw([], [[552, 20, null], [553, 14, 14], [554, 8.5, null], [719, 14, 11.25]]), presetWindow("7d"));
    expect(steps[0]).toMatchObject({ ap: null, power: 20, limit: 14 });
    expect(steps[1]).toMatchObject({ power: 8.5, limit: null });
    expect(steps[2]).toMatchObject({ power: null, limit: null });
    expect(steps[83]).toMatchObject({ power: 14, limit: 11.25 });
  });
});

describe("apSlots", () => {
  it("gives the three most used their slots in id order, over every switch", () => {
    const slots = apSlots(home(sw([on(0, D, 500), on(0, C, 400), on(0, "none", 9000), on(0, "other", 9000)]), sw([on(9, A, 300), on(9, B, 100), on(9, C, 400)])));
    expect([A, B, C, D, "other", "none", "ffffff"].map((ap) => slotOf(slots, ap))).toEqual([0, "neutral", 1, 2, "neutral", "neutral", "neutral"]);
  });

  it("one access point, none, and a tie", () => {
    expect([...apSlots(home(sw([on(0, B)])))]).toEqual([[B, 0]]);
    expect(apSlots(home()).size).toBe(0);
    expect([...apSlots(home(sw([on(0, D), on(0, C), on(0, B), on(0, A)]))).keys()]).toEqual([B, A, C]);
  });
});

it("apLabel: the name, else the id", () => {
  const names = { [A]: "Hall" };
  expect([A, B, "other", "none", "constructor"].map((ap) => apLabel(ap, names))).toEqual(["Hall", B, "Other access points", "No Wi-Fi", "constructor"]);
});

describe("getAccessPointHistory", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads the Bridge's history, and passes a failure on", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(home())));
    vi.stubGlobal("fetch", fetchMock);
    expect(await getAccessPointHistory("B/1")).toEqual({ ok: true, data: home() });
    expect(fetchMock).toHaveBeenCalledWith("/api/bridges/B%2F1/networks/access-points", expect.objectContaining({ method: "GET" }));
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 }));
    expect(await getAccessPointHistory("B1")).toMatchObject({ ok: false, status: 404, error: "not_found" });
  });
});
