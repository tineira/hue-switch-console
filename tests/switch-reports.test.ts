import { beforeEach, describe, expect, it, vi } from "vitest";

// The history of a switch's check-ins: the range a request may ask for, who may ask, and how the
// charts join it to the hourly history. Its SQL (lib/switch-reports-db.ts) is not executed here.

const world = vi.hoisted(() => ({ user: "u1" as string | null, asked: [] as unknown[][] }));
vi.mock("@/lib/env", () => ({ isDbConfigured: () => true }));
vi.mock("@/lib/auth", () => ({ getSessionUser: async () => (world.user ? { id: world.user } : null) }));
vi.mock("@/lib/ensure-schema", () => ({ ensureSchema: async () => {} }));
vi.mock("@/lib/db", () => ({ getSwitchByMac: async (user: string, mac: string) => (user === "u1" && mac === "aabbccddee01" ? { id: "s1" } : null) }));
vi.mock("@/lib/switch-reports-db", () => ({
  loadReports: async (...args: unknown[]) => {
    world.asked.push(args);
    return { mac: args[1], points: [] };
  },
}));

import { GET } from "@/app/api/switches/[mac]/reports/route";
import { chartData, parseRange, reportRange, stopAt, type SwitchReports } from "@/lib/switch-reports";
import { presetWindow, type SwitchHistory } from "@/lib/wifi-history";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-24T12:30:00.000Z");
const START = Date.parse("2026-12-24T13:00:00.000Z") - 720 * HOUR;
const history = { start: new Date(START).toISOString(), now: new Date(NOW).toISOString() };
const range = (query: string) => parseRange(new URLSearchParams(query), NOW);

describe("the range of a request", () => {
  it("is some hours up to now, or up to a date", () => {
    expect(range("hours=3")).toEqual({ from: NOW - 3 * HOUR, to: NOW });
    expect(range("hours=24&end=2026-12-20T00:00:00.000Z")).toEqual({ from: Date.parse("2026-12-19T00:00:00Z"), to: Date.parse("2026-12-20T00:00:00Z") });
    // Never in the future, nor past the 30 days.
    expect(range("hours=3&end=2027-01-01T00:00:00.000Z")).toEqual({ from: NOW - 3 * HOUR, to: NOW });
    expect(range(`hours=48&end=${new Date(NOW - 719 * HOUR).toISOString()}`)).toEqual({ from: NOW - 720 * HOUR, to: NOW - 719 * HOUR });
  });

  it("anything else is refused", () => {
    for (const query of ["", "hours=0", "hours=721", "hours=-3", "hours=3.5", "hours=9999", "hours=3&end=soon", "hours=3&end=", "hours=3&end=2026-01-01T00:00:00Z"]) {
      expect(range(query), query).toBeNull();
    }
  });

  it("comes from the page's window", () => {
    expect(reportRange(history, presetWindow("3h"))).toEqual({ hours: 3, end: null });
    expect(reportRange(history, { from: 600, to: 660 })).toEqual({ hours: 60, end: new Date(START + 660 * HOUR).toISOString() });
  });
});

describe("GET /api/switches/{mac}/reports", () => {
  const get = (mac: string, query = "hours=24") => GET(new Request(`http://x/api/switches/${mac}/reports?${query}`), { params: Promise.resolve({ mac }) });
  beforeEach(() => {
    world.user = "u1";
    world.asked = [];
  });

  it("answers the owner, for the switch's own id", async () => {
    const res = await get("aabbccddee01");
    expect(res.status).toBe(200);
    expect(world.asked).toHaveLength(1);
    const [id, mac, from, to, now] = world.asked[0] as [string, string, number, number, number];
    expect([id, mac, to - from, to]).toEqual(["s1", "aabbccddee01", 24 * HOUR, now]);
  });

  it("nobody else, and no range that makes no sense", async () => {
    expect((await get("aabbccddee02")).status).toBe(404);
    expect((await get("nope")).status).toBe(400);
    expect((await get("aabbccddee01", "hours=1000")).status).toBe(400);
    world.user = "u2";
    expect((await get("aabbccddee01")).status).toBe(404);
    world.user = null;
    expect((await get("aabbccddee01")).status).toBe(401);
    expect(world.asked).toEqual([]);
  });
});

describe("the charts' data", () => {
  const hours: SwitchHistory = {
    mac: "m",
    ap_hours: Array.from({ length: 48 }, (_, i) => [672 + i, "a1b2c3", 3600, 3600 * 60]),
    tx_hours: [[700, 20, null]],
  };
  const reports = (extra: Partial<SwitchReports>): SwitchReports => ({
    mac: "m", from: new Date(NOW - 3 * HOUR).toISOString(), to: history.now, now: history.now, since: null, points: [], drops: [], restarts: [],
    has_battery: false, battery_full_at: null, ...extra,
  });

  it("covers the range without holes, in order", () => {
    const data = chartData(history, hours, presetWindow("3h"), reports({ since: new Date(NOW - 2 * HOUR).toISOString(), points: [[3600, 5400, -50, "a1b2c3", null, null, 90], [9000, 9030, -51, "a1b2c3", null, null, 89]] }));
    expect(data.stops.map((stop) => [(stop.from - data.from) / 60_000, (stop.to - data.from) / 60_000, stop.signal])).toEqual([
      [0, 30, -60], [30, 60, -60], [60, 90, -50], [90, 150, null], [150, 150.5, -51], [150.5, 180, null],
    ]);
    expect(data.hourlyUntil).toBe(NOW - 2 * HOUR);
    expect(stopAt(data.stops, NOW - 3 * HOUR - 5)).toBe(0);
    expect(stopAt(data.stops, NOW - 2 * HOUR)).toBe(2);
    expect(stopAt(data.stops, NOW + 5)).toBe(5);
  });

  it("once check-ins reach the start, no hour is drawn", () => {
    const data = chartData(history, hours, presetWindow("3h"), reports({ since: new Date(NOW - 90 * HOUR).toISOString(), points: [[0, 10800, -50, "a1b2c3", 14, 14, 90]] }));
    expect(data.stops).toHaveLength(1);
    expect(data.hourlyUntil).toBeNull();
  });

  it("puts each mark in the stretch it starts", () => {
    const data = chartData(history, undefined, presetWindow("3h"), reports({ points: [[0, 60, -50, null, null, null, null], [7200, 7230, -50, null, null, null, null]], drops: [[7200, 3, 8]], restarts: [[7200, 1, null]] }));
    expect(data.stops.map((stop) => stop.marks.map((mark) => mark.kind))).toEqual([[], [], ["drop", "restart"], []]);
  });

  it("fills both sides of an answer of another time with the hours", () => {
    const since = new Date(NOW - 90 * HOUR).toISOString();
    const past = (fromHours: number, toHours: number, now = NOW) =>
      reports({ since, from: new Date(NOW - fromHours * HOUR).toISOString(), to: new Date(NOW - toHours * HOUR).toISOString(), now: new Date(now).toISOString(), points: [[0, (fromHours - toHours) * 3600, -50, "a1b2c3", null, null, 90]] });
    const drawn = (answer: SwitchReports) => {
      const data = chartData(history, hours, presetWindow("24h"), answer);
      // In order and without holes, whatever the answer covers.
      data.stops.forEach((stop, i) => {
        expect(stop.to).toBeGreaterThan(stop.from);
        expect(stop.from).toBe(i === 0 ? data.from : data.stops[i - 1].to);
      });
      expect([data.from, data.stops.at(-1)?.to, data.to]).toEqual([NOW - 24 * HOUR, NOW, NOW]);
      const total = (signal: number | null) => data.stops.filter((stop) => stop.signal === signal).reduce((sum, stop) => sum + stop.to - stop.from, 0) / HOUR;
      return { checkIns: total(-50), hours: total(-60), nothing: total(null), until: data.hourlyUntil };
    };
    // Before it, across its start, inside it, and an answer asked for two hours ago.
    expect(drawn(past(48, 45))).toEqual({ checkIns: 0, hours: 24, nothing: 0, until: NOW });
    expect(drawn(past(30, 20))).toEqual({ checkIns: 4, hours: 20, nothing: 0, until: NOW });
    expect(drawn(past(10, 5))).toEqual({ checkIns: 5, hours: 19, nothing: 0, until: NOW });
    expect(drawn(past(10, 5, NOW - 2 * HOUR))).toEqual({ checkIns: 5, hours: 19, nothing: 0, until: NOW });
    expect(drawn(past(72, 0))).toEqual({ checkIns: 24, hours: 0, nothing: 0, until: null });
  });

  it("is empty, not broken, without any history", () => {
    const data = chartData(history, undefined, presetWindow("24h"), null);
    expect(data.stops).toEqual([{ from: NOW - 24 * HOUR, to: NOW, ap: null, signal: null, power: null, limit: null, battery: null, marks: [] }]);
  });
});
