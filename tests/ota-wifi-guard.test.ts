import { beforeEach, describe, expect, it, vi } from "vitest";

// TIN-1535: a release below the home Wi-Fi feature version (Simple 0.9.0, Round 0.11.0) is never
// offered to a switch at or above it, or one that holds a Wi-Fi key: the older release reads only
// the driver's stored network, which the feature release erased. The routes run against fakes
// for the database, the session and the firmware store.

type Sw = {
  id: string;
  mac: string;
  product: "simple" | "round";
  firmware: string | null;
  bridgeid: string;
  channels: { id: string }[];
  rev: number;
  served_rev: number | null;
  editing_until: string | null;
  ota_offered_at: string | null;
  ota_error: string | null;
  ota_error_at: string | null;
};

const MAC = "AABBCCDDEEFF";
const world = vi.hoisted(() => ({
  switches: [] as unknown[],
  wifi: null as unknown,
  latest: { simple: "", round: "" } as Record<string, string>,
  offers: [] as { ids: string[]; on: boolean }[],
}));

vi.mock("@/lib/env", () => ({ isDbConfigured: () => true }));
vi.mock("@/lib/auth", () => ({ getSessionUser: async () => ({ id: "u1" }) }));
vi.mock("@/lib/ensure-schema", () => ({ ensureSchema: async () => {} }));
vi.mock("@/lib/device-auth", () => ({
  authenticateDevice: async () => ({ userId: "u1", keyId: "k1", suspended: false }),
}));
vi.mock("@/lib/firmware", () => ({
  currentVersion: async (product: string) => world.latest[product] || null,
  currentAppImage: async (product: string) =>
    world.latest[product]
      ? { version: world.latest[product], sha256: "ab".repeat(32), size: 1234 }
      : null,
}));
vi.mock("@/lib/wifi-db", () => ({
  getWifiSwitch: async () => world.wifi,
  logWifiError: () => {},
  wifiDatabaseError: () => new Response(null, { status: 503 }),
}));
vi.mock("@/lib/wifi-flow", () => ({ wifiOnPoll: async () => null }));
vi.mock("@/lib/db", () => ({
  getSwitchByMac: async () => world.switches[0] ?? null,
  listSwitches: async () => world.switches,
  setOtaOffer: async (_user: string, ids: string[], on: boolean) => {
    world.offers.push({ ids, on });
  },
  markSwitchEditing: async () => {},
  toSwitchPublic: (sw: Sw) => ({ mac: sw.mac, firmware: sw.firmware }),
  getBridge: async () => null,
  listSimpleChannels: async () => [],
  isRoundSwitch: (sw: Sw) => sw.product === "round",
  listPages: async () => [],
  listRoundRecipes: async () => [],
  persistPageGroupAndDim: async () => false,
  incrementSwitchRev: async () => 1,
  bumpSwitchRevPast: async () => 1,
  recordConfigPoll: async () => {},
}));

import { GET as poll } from "@/app/api/device/config/route";
import { POST as offerBridge } from "@/app/api/bridges/[bridgeid]/ota/route";
import { POST as offerOne } from "@/app/api/switches/[mac]/ota/route";
import { wifiDowngradeBlocked, WIFI_DOWNGRADE_BLOCKED } from "@/lib/ota";

function sw(product: "simple" | "round", firmware: string | null, extra: Partial<Sw> = {}): Sw {
  return {
    id: `id-${product}`,
    mac: MAC,
    product,
    firmware,
    bridgeid: "B1",
    channels: [],
    rev: 1,
    served_rev: null,
    editing_until: null,
    ota_offered_at: null,
    ota_error: null,
    ota_error_at: null,
    ...extra,
  };
}

function wifiRow(key: { wifiPk?: string | null; pendingPk?: string | null }) {
  return { key: { wifiPk: null, pendingPk: null, blockedAt: null, ...key } };
}

const OFFERED = "2026-12-01T00:00:00.000Z";

beforeEach(() => {
  world.switches = [];
  world.wifi = wifiRow({});
  world.latest = { simple: "", round: "" };
  world.offers = [];
});

describe("wifiDowngradeBlocked", () => {
  const simple = (firmware: string | null, hasWifiKey = false) => ({ product: "simple", firmware, hasWifiKey });

  it("blocks a release below the feature version for a switch at or above it", () => {
    expect(wifiDowngradeBlocked(simple("0.9.0"), "0.8.3")).toBe(true);
    expect(wifiDowngradeBlocked(simple("0.9.4"), "0.8.3")).toBe(true);
    expect(wifiDowngradeBlocked({ product: "round", firmware: "0.11.0", hasWifiKey: false }, "0.10.9")).toBe(true);
  });

  it("blocks a release below the feature version for a switch with a Wi-Fi key, whatever it runs", () => {
    expect(wifiDowngradeBlocked(simple("0.8.0", true), "0.8.3")).toBe(true);
  });

  it("allows a release at or above the feature version, and a keyless switch below it", () => {
    expect(wifiDowngradeBlocked(simple("0.9.2", true), "0.9.0")).toBe(false);
    expect(wifiDowngradeBlocked(simple("0.9.2", true), "0.9.1")).toBe(false);
    expect(wifiDowngradeBlocked(simple("0.8.0"), "0.8.3")).toBe(false);
    expect(wifiDowngradeBlocked({ product: "round", firmware: "0.10.0", hasWifiKey: false }, "0.10.1")).toBe(false);
  });

  it("fails closed on a version it cannot read", () => {
    expect(wifiDowngradeBlocked(simple("0.9.1"), "latest")).toBe(true);
    expect(wifiDowngradeBlocked(simple(null), "0.8.3")).toBe(true);
    expect(wifiDowngradeBlocked(simple("0.8.0"), "latest")).toBe(false);
  });
});

describe("POST /api/switches/{mac}/ota", () => {
  const call = () =>
    offerOne(new Request("http://x/api/switches/" + MAC + "/ota", { method: "POST" }), {
      params: Promise.resolve({ mac: MAC }),
    });

  it("refuses Downgrade below the feature version for a switch on the feature version", async () => {
    world.switches = [sw("simple", "0.9.0")];
    world.latest.simple = "0.8.3";
    const res = await call();
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe(WIFI_DOWNGRADE_BLOCKED);
    expect(body.error).toBe("wifi_downgrade_blocked");
    expect(body.details).toContain("Simple 0.8.3");
    expect(body.details).toContain("0.9.0");
    expect(world.offers).toEqual([]);
  });

  it("refuses Round the same way", async () => {
    world.switches = [sw("round", "0.11.2")];
    world.latest.round = "0.10.5";
    const res = await call();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("wifi_downgrade_blocked");
    expect(world.offers).toEqual([]);
  });

  it("refuses Update below the feature version for a switch that holds a Wi-Fi key", async () => {
    world.switches = [sw("simple", "0.8.0")];
    world.latest.simple = "0.8.3";
    world.wifi = wifiRow({ wifiPk: "pk" });
    expect((await call()).status).toBe(409);
    world.wifi = wifiRow({ pendingPk: "pk2" });
    expect((await call()).status).toBe(409);
    expect(world.offers).toEqual([]);
  });

  it("fails closed when the Wi-Fi row is missing", async () => {
    world.switches = [sw("simple", "0.8.0")];
    world.latest.simple = "0.8.3";
    world.wifi = null;
    expect((await call()).status).toBe(409);
    expect(world.offers).toEqual([]);
  });

  it("still offers a downgrade that stays at or above the feature version", async () => {
    world.switches = [sw("simple", "0.9.2")];
    world.latest.simple = "0.9.1";
    const res = await call();
    expect(res.status).toBe(200);
    expect(world.offers).toEqual([{ ids: ["id-simple"], on: true }]);
  });

  it("still offers an Update to a keyless switch below the feature version", async () => {
    world.switches = [sw("simple", "0.8.0")];
    world.latest.simple = "0.8.3";
    expect((await call()).status).toBe(200);
    expect(world.offers).toEqual([{ ids: ["id-simple"], on: true }]);
  });
});

describe("GET /api/device/config (the poll)", () => {
  const get = (firmware: string) =>
    poll(new Request(`http://x/api/device/config?mac=${MAC}&firmware=${firmware}&rev=1`));

  it("carries no `ota` for a release below the feature version, to a switch on the feature version", async () => {
    world.switches = [sw("simple", "0.9.0", { ota_offered_at: OFFERED })];
    world.latest.simple = "0.8.3";
    const res = await get("0.9.0");
    expect(res.status).toBe(204);
  });

  it("carries no `ota` to a switch that holds a Wi-Fi key", async () => {
    world.switches = [sw("simple", "0.8.0", { ota_offered_at: OFFERED })];
    world.latest.simple = "0.8.3";
    world.wifi = wifiRow({ wifiPk: "pk" });
    expect((await get("0.8.0")).status).toBe(204);
  });

  it("carries no `ota` to a Round on the feature version either", async () => {
    world.switches = [sw("round", "0.11.0", { ota_offered_at: OFFERED })];
    world.latest.round = "0.10.9";
    const res = await get("0.11.0");
    expect(res.status === 204 || !("ota" in (await res.json()))).toBe(true);
  });

  it("still carries `ota` for a release at or above the feature version", async () => {
    world.switches = [sw("simple", "0.9.2", { ota_offered_at: OFFERED })];
    world.latest.simple = "0.9.1";
    const res = await get("0.9.2");
    expect(res.status).toBe(200);
    expect((await res.json()).ota.version).toBe("0.9.1");
  });

  it("still carries `ota` for an Update to a keyless switch below the feature version", async () => {
    world.switches = [sw("simple", "0.8.0", { ota_offered_at: OFFERED })];
    world.latest.simple = "0.8.3";
    const res = await get("0.8.0");
    expect(res.status).toBe(200);
    expect((await res.json()).ota.version).toBe("0.8.3");
  });
});

describe("POST /api/bridges/{bridgeid}/ota (Update all)", () => {
  it("never offers a release older than a switch's firmware", async () => {
    world.latest = { simple: "0.8.3", round: "0.10.5" };
    world.switches = [
      sw("simple", "0.9.0", { id: "a", mac: "AA0000000001" }),
      sw("round", "0.11.0", { id: "b", mac: "AA0000000002" }),
      sw("simple", "0.8.3", { id: "c", mac: "AA0000000003" }),
      sw("simple", "0.8.1", { id: "d", mac: "AA0000000004" }),
    ];
    const res = await offerBridge(new Request("http://x", { method: "POST" }), {
      params: Promise.resolve({ bridgeid: "B1" }),
    });
    expect(await res.json()).toEqual({ offered: ["AA0000000004"] });
    expect(world.offers).toEqual([{ ids: ["d"], on: true }]);
  });
});
