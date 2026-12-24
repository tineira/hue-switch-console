import { beforeEach, describe, expect, it, vi } from "vitest";

// Contract #124: storing a poll's access point report and transmit power (contract #123), and who
// can read the history and the names.
// The statements of lib/wifi-ap-db.ts run against an in-memory stand-in that knows only them and
// throws on any other. Their SQL itself is not executed here.

type Hour = { switch_id: string; hour: string; ap: string; seconds: number; signal_sum: number };
type Tx = { switch_id: string; hour: string; tx_power: number; tx_limit: number | null };
type Sw = Record<string, unknown> & { id: string; user_id: string; mac: string; bridgeid: string; wifi_ap_version: number };

const world = vi.hoisted(() => ({
  user: null as string | null,
  switches: [] as unknown[],
  hours: [] as unknown[],
  tx: [] as unknown[],
  /** Rows of wifi_tx_hours rewritten by a later poll of their hour. */
  txWrites: 0,
  names: [] as { user_id: string; bridgeid: string; ap: string; name: string }[],
  failPurge: false,
  purges: [] as unknown[],
  /** switch_reports (tests/switch-reports-db.test.ts): the switches cleared, and the purges. */
  reportsCleared: [] as string[],
  reportPurges: [] as unknown[],
  before: null as ((text: string) => Promise<void> | void) | null,
}));
const switches = () => world.switches as Sw[];
const hours = () => world.hours as Hour[];
const tx = () => world.tx as Tx[];

vi.mock("@/lib/env", () => ({ isDbConfigured: () => true }));
vi.mock("@/lib/auth", () => ({ getSessionUser: async () => (world.user ? { id: world.user } : null) }));
vi.mock("@/lib/ensure-schema", () => ({ ensureSchema: async () => {} }));
vi.mock("@/lib/sql", () => ({
  sql: () => async (strings: TemplateStringsArray, ...v: unknown[]) => {
    const text = strings.join("?").replace(/\s+/g, " ").trim();
    await world.before?.(text);
    if (text.startsWith("select 1 from bridges where user_id = ? and bridgeid = ?")) {
      return switches().some((s) => s.user_id === v[0] && s.bridgeid === v[1]) ? [{}] : [];
    }
    if (text.startsWith("select wifi_ap_boot")) {
      return switches()
        .filter((s) => s.id === v[1])
        .map((s) => structuredClone({ ...s, hour_aps: hours().filter((h) => h.switch_id === s.id && h.hour === v[0]).map((h) => h.ap) }));
    }
    if (text.startsWith("with u as ( update switches set wifi_ap = ?")) {
      const [ap, seen, boot, totals, counted, id, version, hour, added] = v as string[];
      const sw = switches().find((s) => s.id === id && s.wifi_ap_version === Number(version));
      if (!sw) return [{ n: 0 }];
      Object.assign(sw, {
        wifi_ap: ap,
        wifi_ap_seen_at: seen,
        wifi_ap_boot: boot,
        wifi_ap_totals: totals ? JSON.parse(totals) : null,
        wifi_ap_counted_at: counted,
        wifi_ap_version: sw.wifi_ap_version + 1,
      });
      for (const add of JSON.parse(added) as Hour[]) {
        const row = hours().find((h) => h.switch_id === id && h.hour === hour && h.ap === add.ap);
        if (row) Object.assign(row, { seconds: row.seconds + add.seconds, signal_sum: row.signal_sum + add.signal_sum });
        else hours().push({ ...add, switch_id: id, hour });
      }
      return [{ n: 1 }];
    }
    if (text === "delete from wifi_ap_hours where switch_id = ?") {
      world.hours = hours().filter((h) => h.switch_id !== v[0]);
      return [];
    }
    if (text === "delete from wifi_tx_hours where switch_id = ?") {
      world.tx = tx().filter((h) => h.switch_id !== v[0]);
      return [];
    }
    if (text === "delete from switch_reports where switch_id = ?") {
      world.reportsCleared.push(String(v[0]));
      return [];
    }
    if (text.startsWith("delete from switch_reports where (switch_id, at) in")) {
      world.reportPurges.push(v[0]);
      return [];
    }
    if (text.startsWith("insert into wifi_tx_hours (switch_id, hour, tx_power, tx_limit) select id,")) {
      expect(text).toContain("tx_power = greatest(wifi_tx_hours.tx_power, excluded.tx_power), tx_limit = least(wifi_tx_hours.tx_limit, excluded.tx_limit)");
      const [hour, power, limit, id] = v as [string, number, number | null, string];
      if (!switches().some((s) => s.id === id)) return [];
      const row = tx().find((h) => h.switch_id === id && h.hour === hour);
      if (!row) {
        tx().push({ switch_id: id, hour, tx_power: power, tx_limit: limit });
        return [{ first: true }];
      }
      // As in Postgres, greatest and least skip nulls.
      const limits = [row.tx_limit, limit].filter((x): x is number => x !== null);
      const next = { tx_power: Math.max(row.tx_power, power), tx_limit: limits.length ? Math.min(...limits) : null };
      // The statement's `where`: a row that would not change is not written, and returns nothing.
      expect(text).toContain(
        "where wifi_tx_hours.tx_power is distinct from greatest(wifi_tx_hours.tx_power, excluded.tx_power) or wifi_tx_hours.tx_limit is distinct from least(wifi_tx_hours.tx_limit, excluded.tx_limit) returning",
      );
      if (next.tx_power === row.tx_power && next.tx_limit === row.tx_limit) return [];
      world.txWrites++;
      Object.assign(row, next);
      return [{ first: false }];
    }
    if (text.startsWith("delete from wifi_tx_hours where (switch_id, hour) in")) {
      world.tx = tx().filter((h) => h.hour >= String(v[0]));
      return [];
    }
    if (text.startsWith("select s.mac, coalesce(") && text.endsWith("where s.user_id = ? and s.bridgeid = ? order by s.created_at")) {
      const [, start, end] = v as string[];
      const at = (hour: string) => (Date.parse(hour) - Date.parse(start)) / 3_600_000;
      const inside = (h: { hour: string }) => h.hour >= start && h.hour < end;
      return switches()
        .filter((s) => s.user_id === v.at(-2) && s.bridgeid === v.at(-1))
        .map((s) => ({
          mac: s.mac,
          ap_hours: hours().filter((h) => h.switch_id === s.id && inside(h)).map((h) => [at(h.hour), h.ap, h.seconds, h.signal_sum]),
          tx_hours: tx().filter((h) => h.switch_id === s.id && inside(h)).map((h) => [at(h.hour), h.tx_power, h.tx_limit]),
        }));
    }
    if (/^delete from (recipes|pages|simple_channels) where switch_id = \?$/.test(text)) return [];
    if (text.startsWith("select id, user_id, mac, label") && text.endsWith("where user_id = ? and mac = ? limit 1")) {
      return switches().filter((s) => s.user_id === v[0] && s.mac === v[1]).map((s) => ({ product: "simple", ...s }));
    }
    if (text.startsWith("insert into switches (") && text.includes("on conflict (user_id, mac) do update set")) {
      const row = switches().find((s) => s.user_id === v[0] && s.mac === v[1])!;
      const moved = row.bridgeid !== v[4];
      for (const column of ["wifi_ap", "wifi_ap_seen_at"]) {
        if (moved && text.includes(`${column} = case when switches.bridgeid = excluded.bridgeid then switches.${column} end`)) row[column] = null;
      }
      row.bridgeid = String(v[4]);
      return [{ product: "simple", ...row }];
    }
    if (text.startsWith("select id, mac, label, product") && text.includes("wifi_ap_seen_at from switches where user_id = ? and bridgeid = ?")) {
      return switches().filter((s) => s.user_id === v[0] && s.bridgeid === v[1]).map((s) => ({ product: "simple", firmware: "0.12.0", ...s, wifi_ap_name: world.names.find((n) => n.user_id === v[0] && n.bridgeid === v[1] && n.ap === s.wifi_ap)?.name ?? null }));
    }
    if (text.startsWith("select switch_id, id, role, next, ssid,")) return [];
    if (text.startsWith("delete from wifi_ap_names n where n.named_at < ?")) return [];
    if (text.startsWith("delete from wifi_ap_hours where (switch_id, hour, ap) in")) {
      if (world.failPurge) throw Object.assign(new Error("down"), { code: "57014" });
      world.purges.push(v[0]);
      world.hours = hours().filter((h) => h.hour >= String(v[0]));
      return [];
    }
    if (text.startsWith("select ap, name from wifi_ap_names where user_id = ? and bridgeid = ?")) {
      return world.names.filter((n) => n.user_id === v[0] && n.bridgeid === v[1]);
    }
    if (text.startsWith("delete from wifi_ap_names where user_id = ? and bridgeid = ? and ap = ?")) {
      world.names = world.names.filter((n) => !(n.user_id === v[0] && n.bridgeid === v[1] && n.ap === v[2]));
      return [];
    }
    if (text.startsWith("insert into wifi_ap_names") && text.includes("where b.user_id = ? and b.bridgeid = ? and exists")) {
      const [ap, name, user_id, bridgeid] = v as string[];
      const own = switches().filter((s) => s.user_id === user_id && s.bridgeid === bridgeid);
      if (!own.some((s) => s.wifi_ap === ap || hours().some((h) => h.switch_id === s.id && h.ap === ap))) return [];
      world.names = [...world.names.filter((n) => !(n.user_id === user_id && n.bridgeid === bridgeid && n.ap === ap)), { user_id, bridgeid, ap, name }];
      return [{ ap }];
    }
    throw new Error(`unknown statement: ${text}`);
  },
}));

import { GET as getHome } from "@/app/api/bridges/[bridgeid]/networks/route";
import { GET as getHistory } from "@/app/api/bridges/[bridgeid]/networks/access-points/route";
import { PUT as putName } from "@/app/api/bridges/[bridgeid]/networks/access-points/[ap]/route";
import { upsertSwitch } from "@/lib/db";
import { parseApReport } from "@/lib/wifi-ap";
import { recordApReport, recordTxPower } from "@/lib/wifi-ap-db";
import type { ApHistory } from "@/lib/wifi-history";

const MAC = "aabbccddeeff";
const AP = "a1b2c3";
const HOUR = 3_600_000;
const NOW = Math.floor(Date.now() / HOUR) * HOUR;

const report = (query: string) => parseApReport(new URLSearchParams(query))!;
const sw = (id: string, user_id: string, extra: Partial<Sw> = {}): Sw => ({
  id, user_id, mac: MAC, bridgeid: "B1", wifi_ap_version: 0, ...extra,
});

beforeEach(() => {
  world.user = "u1";
  // Two accounts can hold the same board and the same Bridge (it changed hands).
  world.switches = [sw("s1", "u1"), sw("s2", "u2")];
  world.hours = [];
  world.tx = [];
  world.txWrites = 0;
  world.names = [];
  world.purges = [];
  world.reportsCleared = [];
  world.reportPurges = [];
  world.failPurge = false;
  world.before = null;
});

const name = (body: unknown, ap = AP, bridgeid = "B1") =>
  putName(new Request("http://x", { method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body) }), {
    params: Promise.resolve({ bridgeid, ap }),
  });

describe("recordApReport", () => {
  const first = report(`boot=00000001&ap=${AP}&aps=${AP}.300.18000&no_wifi=5`);
  const second = report(`boot=00000001&ap=${AP}&aps=${AP}.360.21600&no_wifi=5`);

  it("adds a report to its hour once, also when it is repeated", async () => {
    await recordApReport("s1", first, NOW);
    await recordApReport("s1", first, NOW + 1000);
    await recordApReport("s1", second, NOW + 60_000);
    expect(hours()).toEqual([
      { switch_id: "s1", hour: new Date(NOW).toISOString(), ap: AP, seconds: 360, signal_sum: 21_600 },
      { switch_id: "s1", hour: new Date(NOW).toISOString(), ap: "none", seconds: 5, signal_sum: 0 },
    ]);
  });

  it("two polls at once: the one that writes second reads again and adds nothing twice", async () => {
    await recordApReport("s1", first, NOW);
    let raced = false;
    world.before = async (text) => {
      if (raced || !text.startsWith("with u as")) return;
      raced = true;
      await recordApReport("s1", second, NOW + 60_000);
    };
    await recordApReport("s1", second, NOW + 60_000);
    expect(raced).toBe(true);
    expect(hours().find((h) => h.ap === AP)?.seconds).toBe(360);
  });

  it("deletes hours older than 30 days, of every switch, once per hour", async () => {
    const old = (days: number): Hour => ({
      switch_id: "s2", hour: new Date(NOW - days * 24 * HOUR).toISOString(), ap: "none", seconds: 1, signal_sum: 0,
    });
    world.hours = [old(31), old(29)];
    await recordApReport("s1", first, NOW);
    expect(hours().filter((h) => h.switch_id === "s2")).toHaveLength(1);
    await recordApReport("s1", second, NOW + 60_000);
    expect(world.purges).toHaveLength(1);
    await recordApReport("s1", second, NOW + HOUR);
    expect(world.purges).toEqual([new Date(NOW - 30 * 24 * HOUR).toISOString(), new Date(NOW - 30 * 24 * HOUR + HOUR).toISOString()]);
  });

  it("a switch that was removed meanwhile is nothing to store", async () => {
    await recordApReport("gone", first, NOW);
    expect(hours()).toEqual([]);
  });
});

describe("recordTxPower", () => {
  const hour = new Date(NOW).toISOString();

  it("keeps the hour's highest power and lowest limit; a poll without a limit doesn't erase it", async () => {
    await recordTxPower("s1", 8.5, null, NOW);
    expect(tx()).toEqual([{ switch_id: "s1", hour, tx_power: 8.5, tx_limit: null }]);
    await recordTxPower("s1", 14, 14, NOW + 60_000);
    await recordTxPower("s1", 11, 11.25, NOW + 120_000);
    await recordTxPower("s1", 8.5, null, NOW + 180_000);
    expect(tx()).toEqual([{ switch_id: "s1", hour, tx_power: 14, tx_limit: 11.25 }]);
    await recordTxPower("s1", 8.5, null, NOW + HOUR);
    expect(tx()).toHaveLength(2);
  });

  it("writes nothing when a poll changes neither value, and still cleans up with the hour's first", async () => {
    const old: Tx = { switch_id: "s2", hour: new Date(NOW - 31 * 24 * HOUR).toISOString(), tx_power: 20, tx_limit: null };
    world.tx = [old];
    await recordTxPower("s1", 14, 14, NOW);
    expect(tx().some((h) => h.hour === old.hour)).toBe(false);
    world.tx.push(old);
    await recordTxPower("s1", 14, 14, NOW + 60_000);
    await recordTxPower("s1", 8.5, null, NOW + 120_000);
    await recordTxPower("s1", 14, 20, NOW + 180_000);
    expect(world.txWrites).toBe(0);
    // Not the hour's first: the old row waits for the next hour.
    expect(tx().some((h) => h.hour === old.hour)).toBe(true);
    await recordTxPower("s1", 17, 14, NOW + 240_000);
    expect(world.txWrites).toBe(1);
  });

  it("a switch that was removed meanwhile is nothing to store", async () => {
    await recordTxPower("gone", 8.5, null, NOW);
    expect(tx()).toEqual([]);
  });

  it("old rows go with the first power of an hour, and with an access point report when no switch sends power", async () => {
    const old = (days: number): Tx => ({ switch_id: "s2", hour: new Date(NOW - days * 24 * HOUR).toISOString(), tx_power: 20, tx_limit: null });
    world.tx = [old(31), old(29)];
    await recordTxPower("s1", 8.5, null, NOW);
    expect(tx().filter((h) => h.switch_id === "s2")).toEqual([old(29)]);
    world.tx = [old(31), old(29)];
    await recordApReport("s1", report(`boot=00000001&ap=${AP}&aps=${AP}.300.18000&no_wifi=5`), NOW);
    expect(tx()).toEqual([old(29)]);
  });
});

describe("GET /api/bridges/{bridgeid}/networks/access-points", () => {
  const history = (bridgeid = "B1") => getHistory(new Request("http://x"), { params: Promise.resolve({ bridgeid }) });

  beforeEach(async () => {
    switches().push(sw("s3", "u1", { mac: "aabbccddee03" }), sw("s4", "u1", { mac: "aabbccddee04", bridgeid: "B2" }));
    const now = Date.now();
    await recordApReport("s1", report(`boot=00000001&ap=${AP}&aps=${AP}.300.18000&no_wifi=100`), now);
    await recordTxPower("s1", 14, 14, now);
    await recordApReport("s4", report(`boot=00000001&ap=${AP}&aps=${AP}.7.420&no_wifi=0`), now);
    world.names = [{ user_id: "u1", bridgeid: "B1", ap: AP, name: "Hall" }, { user_id: "u2", bridgeid: "B1", ap: AP, name: "Theirs" }];
  });

  it("answers the owner every switch on the Bridge, by hour, and the range it covers", async () => {
    const row = (back: number): Hour => ({ switch_id: "s1", hour: new Date(NOW - back * HOUR).toISOString(), ap: "none", seconds: 60, signal_sum: 0 });
    hours().push(row(719), row(720));
    const res = await history();
    expect(res.status).toBe(200);
    const body = (await res.json()) as ApHistory;
    expect(body).toMatchObject({ bridgeid: "B1", hours: 720, names: { [AP]: "Hall" } });
    // Opening it also deletes check-ins past the 30 days.
    expect(world.reportPurges).toEqual([new Date(Date.parse(body.now) - 720 * HOUR).toISOString()]);
    const last = (Date.parse(body.now) - Date.parse(body.start)) / HOUR;
    expect(Math.floor(last)).toBe(719);
    expect(body.switches).toEqual([
      { mac: MAC, ap_hours: [[719, AP, 300, 18_000], [719, "none", 100, 0], [0, "none", 60, 0]], tx_hours: [[719, 14, 14]] },
      { mac: "aabbccddee03", ap_hours: [], tx_hours: [] },
    ]);
  });

  it("another account with the same Bridge gets only its own; no Bridge 404, no session 401", async () => {
    world.user = "u2";
    const body = (await (await history()).json()) as ApHistory;
    expect(body.switches).toEqual([{ mac: MAC, ap_hours: [], tx_hours: [] }]);
    expect(body.names).toEqual({ [AP]: "Theirs" });
    expect((await history("B2")).status).toBe(404);
    world.user = "u3";
    expect((await history()).status).toBe(404);
    world.user = null;
    expect((await history()).status).toBe(401);
  });

  it("deletes old hours too, and answers when that fails", async () => {
    const hour = new Date(Date.now() - 31 * 24 * HOUR).toISOString();
    tx().push({ switch_id: "s2", hour, tx_power: 20, tx_limit: null });
    await history();
    expect(tx().some((h) => h.hour === hour)).toBe(false);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    world.failPurge = true;
    expect((await history()).status).toBe(200);
    expect(quiet).toHaveBeenCalledTimes(1);
    quiet.mockRestore();
  });
});

describe("a switch in its home", () => {
  const first = report(`boot=00000001&ap=${AP}&aps=${AP}.300.18000&no_wifi=5`);
  const reports = async (bridgeid: string) => {
    const res = await getHome(new Request("http://x"), { params: Promise.resolve({ bridgeid }) });
    return ((await res.json()) as { switches: { reports_access_points: boolean }[] }).switches.map((s) => s.reports_access_points);
  };
  const register = (bridgeid: string) =>
    upsertSwitch({ userId: "u1", mac: MAC, bridgeid, channels: [], apiKeyId: "k1", product: "simple" });

  it("reports_access_points turns true with its first report", async () => {
    expect(await reports("B1")).toEqual([false]);
    await recordApReport("s1", first, NOW);
    expect(await reports("B1")).toEqual([true]);
  });

  it("access_point is the last report's, with its name and only that report's signal", async () => {
    const current = async () => {
      const res = await getHome(new Request("http://x"), { params: Promise.resolve({ bridgeid: "B1" }) });
      return ((await res.json()) as { switches: { access_point: unknown }[] }).switches[0].access_point;
    };
    expect(await current()).toBeNull();
    await recordApReport("s1", first, NOW);
    const seen_at = new Date(NOW).toISOString();
    expect(await current()).toEqual({ ap: AP, name: null, signal: null, seen_at });
    world.names = [{ user_id: "u2", bridgeid: "B1", ap: AP, name: "Theirs" }, { user_id: "u1", bridgeid: "B1", ap: AP, name: "Hall" }];
    Object.assign(switches()[0], { wifi_rssi: -58, wifi_seen_at: new Date(NOW + 500) });
    expect(await current()).toEqual({ ap: AP, name: "Hall", signal: -58, seen_at });
    // A later poll brought a signal but no access point.
    switches()[0].wifi_seen_at = new Date(NOW + HOUR);
    expect(await current()).toEqual({ ap: AP, name: "Hall", signal: null, seen_at });
  });

  it("moving to another Bridge clears its history, and does not count the old time again", async () => {
    await recordApReport("s1", first, NOW);
    await recordApReport("s2", first, NOW);
    await recordTxPower("s1", 8.5, null, NOW);
    await recordTxPower("s2", 8.5, null, NOW);
    await register("B1");
    expect(tx()).toHaveLength(2);
    expect(hours().filter((h) => h.switch_id === "s1")).toHaveLength(2);
    expect(world.reportsCleared).toEqual([]);
    await register("B2");
    expect(world.reportsCleared).toEqual(["s1"]);
    expect(tx().map((h) => h.switch_id)).toEqual(["s2"]);
    expect(hours().filter((h) => h.switch_id === "s1")).toEqual([]);
    expect(hours().filter((h) => h.switch_id === "s2")).toHaveLength(2);
    expect(await reports("B2")).toEqual([false]);
    await recordApReport("s1", report(`boot=00000001&ap=0d0e0f&aps=${AP}.300.18000,0d0e0f.60.3600&no_wifi=5`), NOW + 60_000);
    expect(hours().filter((h) => h.switch_id === "s1").map((h) => [h.ap, h.seconds])).toEqual([["0d0e0f", 60]]);
    expect(await reports("B2")).toEqual([true]);
  });
});

describe("PUT /api/bridges/{bridgeid}/networks/access-points/{ap}", () => {
  beforeEach(() => {
    switches()[0].wifi_ap = AP;
  });

  it("names, renames and clears", async () => {
    expect(await (await name({ name: "  Hall " })).json()).toEqual({ ap: AP, name: "Hall" });
    await name({ name: "Attic" });
    expect(world.names).toEqual([{ user_id: "u1", bridgeid: "B1", ap: AP, name: "Attic" }]);
    expect(await (await name({ name: "" })).json()).toEqual({ ap: AP, name: null });
    expect(world.names).toEqual([]);
  });

  it("another account can't name it, and touches only its own names", async () => {
    await name({ name: "Hall" });
    world.user = "u2";
    expect((await name({ name: "Mine" })).status).toBe(404);
    expect((await name({ name: null })).status).toBe(200);
    world.user = "u3";
    expect((await name({ name: "Mine" })).status).toBe(404);
    world.user = null;
    expect((await name({ name: "Mine" })).status).toBe(401);
    expect(world.names).toEqual([{ user_id: "u1", bridgeid: "B1", ap: AP, name: "Hall" }]);
  });

  it("refuses an access point no switch reported, and a name that is not one", async () => {
    expect((await name({ name: "x" }, "ffffff")).status).toBe(404);
    expect((await name({ name: "x" }, "A1B2C3")).status).toBe(404);
    expect((await name({ name: "x" }, AP, "B9")).status).toBe(404);
    expect((await name("{")).status).toBe(400);
    for (const bad of [{}, { name: 5 }, { name: "x".repeat(41) }]) {
      const res = await name(bad);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe("validation_error");
    }
    expect(world.names).toEqual([]);
  });
});
