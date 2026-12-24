import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeRoundDb, type FakeSwitch } from "./fake-round-db";

// Contract #126: the battery level, from the switch's polls to the Switches page. The real routes
// and lib/db.ts against the in-memory SQL stand-in.

const world = vi.hoisted(() => ({ db: null as unknown, user: "u1" as string | null, latest: null as string | null }));

vi.mock("@/lib/sql", () => ({ sql: () => (world.db as FakeRoundDb).client() }));
vi.mock("@/lib/env", () => ({ isDbConfigured: () => true }));
vi.mock("@/lib/auth", () => ({ getSessionUser: async () => (world.user ? { id: world.user } : null) }));
vi.mock("@/lib/ensure-schema", () => ({ ensureSchema: async () => {} }));
vi.mock("@/lib/device-auth", () => ({ authenticateDevice: async () => ({ userId: "u1", keyId: "k1", suspended: false }) }));
vi.mock("@/lib/firmware", () => ({
  currentAppImage: async () => (world.latest ? { version: world.latest, sha256: "ab".repeat(32), size: 1234 } : null),
}));
vi.mock("@/lib/wifi-db", () => ({
  getWifiSwitch: async () => null,
  logWifiError: () => {},
  wifiDatabaseError: (err: unknown) => {
    throw err;
  },
}));
vi.mock("@/lib/wifi-flow", () => ({ wifiOnPoll: async () => null }));
vi.mock("@/lib/wifi-ap-db", () => ({ recordApReport: async () => {}, recordTxPower: async () => {} }));
vi.mock("@/lib/switch-reports-db", () => ({ recordReport: async () => {} }));

import { GET as pollRoute } from "@/app/api/device/config/route";
import { POST as syncRoute } from "@/app/api/switches/sync/route";

const MAC = "aabbccddeeff";
const db = new FakeRoundDb();
world.db = db;

/** One poll with `extra` in the query. */
async function poll(extra = "") {
  const res = await pollRoute(new Request(`http://x/api/device/config?mac=${MAC}&rev=12&firmware=0.21.0${extra}`));
  return res.status;
}

/** The level the Switches page gets. */
async function shown() {
  const body = (await (await syncRoute()).json()) as { switches: { battery: number | null }[] };
  return body.switches[0].battery;
}

beforeEach(() => {
  db.reset();
  world.user = "u1";
  world.latest = null;
  db.switches = [
    {
      id: "s1", user_id: "u1", mac: MAC, label: null, firmware: "0.20.0", bridgeid: "B1", bridge_ip: null,
      channels: [], api_key_id: "k1", rev: 12, last_seen_at: null, created_at: "2026-12-01T00:00:00.000Z",
      product: "round", page_swipe_axis: "horizontal", page_seq: 1, screen_timeout_sec: 30, applied_rev: 12,
      served_rev: 12, apply_failed: false, editing_until: null, recipe_shape: "new",
      boot: null, restart_requested_at: null, restart_boot: null, restarted_at: null,
    } as FakeSwitch,
  ];
});

describe("battery (contract #126)", () => {
  it("each poll replaces the level", async () => {
    expect(await shown()).toBeNull();
    expect(await poll("&battery=64")).toBe(204);
    expect(await shown()).toBe(64);
    await poll("&battery=0");
    expect(await shown()).toBe(0);
    await poll("&battery=100");
    expect(await shown()).toBe(100);
    await poll();
    expect(await shown()).toBeNull();
  });

  it("a malformed level is stored as none, never a 400", async () => {
    for (const bad of ["abc", "-1", "101", ""]) {
      await poll("&battery=64");
      expect(await poll(`&battery=${bad}`), bad).toBe(204);
      expect(await shown(), bad).toBeNull();
    }
  });
});
