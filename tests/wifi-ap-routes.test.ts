import { beforeEach, describe, expect, it, vi } from "vitest";

// Contract #124: storing a poll's access point report, and who can read the history and the names.
// The statements of lib/wifi-ap-db.ts run against an in-memory stand-in that knows only them and
// throws on any other. Their SQL itself is not executed here.

type Hour = { switch_id: string; hour: string; ap: string; seconds: number; signal_sum: number };
type Sw = Record<string, unknown> & { id: string; user_id: string; mac: string; bridgeid: string; wifi_ap_version: number };

const world = vi.hoisted(() => ({
  user: null as string | null,
  switches: [] as unknown[],
  hours: [] as unknown[],
  names: [] as { user_id: string; bridgeid: string; ap: string; name: string }[],
  failPurge: false,
  purges: [] as unknown[],
  before: null as ((text: string) => Promise<void> | void) | null,
}));
const switches = () => world.switches as Sw[];
const hours = () => world.hours as Hour[];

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
      return switches().filter((s) => s.user_id === v[0] && s.bridgeid === v[1]).map((s) => ({ product: "simple", firmware: "0.12.0", ...s }));
    }
    if (text.startsWith("select switch_id, id, role, next, ssid,")) return [];
    if (text.startsWith("delete from wifi_ap_names n where n.named_at < ?")) return [];
    if (text.startsWith("delete from wifi_ap_hours where (switch_id, hour, ap) in")) {
      if (world.failPurge) throw Object.assign(new Error("down"), { code: "57014" });
      world.purges.push(v[0]);
      world.hours = hours().filter((h) => h.hour >= String(v[0]));
      return [];
    }
    if (text.startsWith("select id, bridgeid, wifi_ap,") && text.includes("where user_id = ? and mac = ?")) {
      return switches().filter((s) => s.user_id === v[0] && s.mac === v[1]);
    }
    if (text.startsWith("select p.id as period")) {
      return (JSON.parse(String(v[0])) as { id: string; start: string }[]).flatMap((p) => {
        const rows = hours().filter((h) => h.switch_id === v[1] && h.hour > p.start);
        return [...new Set(rows.map((h) => h.ap))].map((ap) => {
          const own = rows.filter((h) => h.ap === ap);
          return {
            period: p.id,
            ap,
            seconds: own.reduce((n, h) => n + h.seconds, 0),
            signal_sum: own.reduce((n, h) => n + h.signal_sum, 0),
            first: own.map((h) => h.hour).sort()[0],
          };
        });
      });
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
import { PUT as putName } from "@/app/api/bridges/[bridgeid]/networks/access-points/[ap]/route";
import { GET as getDetails } from "@/app/api/switches/[mac]/access-points/route";
import { upsertSwitch } from "@/lib/db";
import { parseApReport, type ApDetails } from "@/lib/wifi-ap";
import { recordApReport } from "@/lib/wifi-ap-db";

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
  world.names = [];
  world.purges = [];
  world.failPurge = false;
  world.before = null;
});

const details = (mac = MAC) => getDetails(new Request("http://x"), { params: Promise.resolve({ mac }) });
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

  it("moving to another Bridge clears its history, and does not count the old time again", async () => {
    await recordApReport("s1", first, NOW);
    await recordApReport("s2", first, NOW);
    await register("B1");
    expect(hours().filter((h) => h.switch_id === "s1")).toHaveLength(2);
    await register("B2");
    expect(hours().filter((h) => h.switch_id === "s1")).toEqual([]);
    expect(hours().filter((h) => h.switch_id === "s2")).toHaveLength(2);
    expect(await reports("B2")).toEqual([false]);
    expect(await (await details()).json()).toEqual({ mac: MAC, bridgeid: "B2", now: null, periods: [] });
    await recordApReport("s1", report(`boot=00000001&ap=0d0e0f&aps=${AP}.300.18000,0d0e0f.60.3600&no_wifi=5`), NOW + 60_000);
    expect(hours().filter((h) => h.switch_id === "s1").map((h) => [h.ap, h.seconds])).toEqual([["0d0e0f", 60]]);
    expect(await reports("B2")).toEqual([true]);
  });
});

describe("GET /api/switches/{mac}/access-points", () => {
  beforeEach(async () => {
    await recordApReport("s1", report(`boot=00000001&ap=${AP}&aps=${AP}.300.18000&no_wifi=100`), Date.now());
    world.names = [{ user_id: "u1", bridgeid: "B1", ap: AP, name: "Hall" }];
  });

  it("answers the owner", async () => {
    const res = await details();
    expect(res.status).toBe(200);
    const body = (await res.json()) as ApDetails;
    expect(body.now).toMatchObject({ ap: AP, name: "Hall" });
    expect(body.periods.map((p) => p.id)).toEqual(["24h", "7d", "30d"]);
    expect(body.periods[0]).toMatchObject({
      seconds: 400, no_wifi_seconds: 100, access_points: [{ ap: AP, name: "Hall", seconds: 300, signal: -60 }],
    });
  });

  it("deletes old hours too, and answers when that fails", async () => {
    const old = new Date(Date.now() - 31 * 24 * HOUR).toISOString();
    hours().push({ switch_id: "s2", hour: old, ap: "none", seconds: 1, signal_sum: 0 });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    world.failPurge = true;
    expect((await details()).status).toBe(200);
    expect(quiet).toHaveBeenCalledTimes(1);
    expect(hours().some((h) => h.hour === old)).toBe(true);
    world.failPurge = false;
    expect((await details()).status).toBe(200);
    expect(hours().some((h) => h.hour === old)).toBe(false);
    quiet.mockRestore();
  });

  it("gives another account with the same MAC and Bridge neither the history nor the names", async () => {
    world.user = "u2";
    const body = await (await details()).text();
    expect(JSON.parse(body)).toEqual({ mac: MAC, bridgeid: "B1", now: null, periods: [] });
  });

  it("answers 404 for a MAC that is not the account's, 400 for none, 401 without a session", async () => {
    world.user = "u3";
    expect((await details()).status).toBe(404);
    expect((await details("nope")).status).toBe(400);
    world.user = null;
    expect((await details()).status).toBe(401);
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
