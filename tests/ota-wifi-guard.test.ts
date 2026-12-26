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
  offers: [] as { ids: string[]; version: string | null }[],
  polls: [] as Record<string, unknown>[],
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
  setOtaOffer: async (_user: string, ids: string[], version: string | null) => {
    world.offers.push({ ids, version });
  },
  markSwitchEditing: async () => {},
  toSwitchPublic: (sw: Sw) => ({ mac: sw.mac, firmware: sw.firmware }),
  getBridge: async () => null,
  getPollTopology: async () => null,
  listSimpleChannels: async () => [],
  isRoundSwitch: (sw: Sw) => sw.product === "round",
  listPages: async () => [],
  listRoundRecipes: async () => [],
  persistPageGroupAndDim: async () => false,
  syncRecipeShape: async (sw: Sw) => sw.rev,
  incrementSwitchRev: async () => 1,
  bumpSwitchRevPast: async () => 1,
  recordConfigPoll: async (input: Record<string, unknown>) => {
    world.polls.push(input);
  },
}));

import { GET as poll } from "@/app/api/device/config/route";
import { POST as offerBridge } from "@/app/api/bridges/[bridgeid]/ota/route";
import { POST as offerOne } from "@/app/api/switches/[mac]/ota/route";
import { otaWifiBlockText, wifiDowngradeBlocked, WIFI_DOWNGRADE_BLOCKED } from "@/lib/ota";
import { holdsWifiKey } from "@/lib/wifi-home";
import { alignedPollSec } from "@/lib/config-sync";
import { normalizeMac } from "@/lib/mac";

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
  world.polls = [];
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
    expect(world.offers).toEqual([{ ids: ["id-simple"], version: "0.9.1" }]);
  });

  it("still offers an Update to a keyless switch below the feature version", async () => {
    world.switches = [sw("simple", "0.8.0")];
    world.latest.simple = "0.8.3";
    expect((await call()).status).toBe(200);
    expect(world.offers).toEqual([{ ids: ["id-simple"], version: "0.8.3" }]);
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

  it("stores a reported failure with the release it offers (TIN-1791)", async () => {
    world.switches = [sw("simple", "0.9.0", { ota_offered_at: OFFERED })];
    world.latest.simple = "0.9.1";
    await poll(new Request(`http://x/api/device/config?mac=${MAC}&firmware=0.9.0&rev=1&ota_error=connect`));
    expect(world.polls[0]).toMatchObject({ otaError: "connect", otaErrorVersion: "0.9.1", otaDone: false });
  });

  it("knows the release of a failure that arrives with no offer pending", async () => {
    world.switches = [sw("simple", "0.9.0")];
    world.latest.simple = "0.9.1";
    const res = await poll(
      new Request(`http://x/api/device/config?mac=${MAC}&firmware=0.9.0&rev=1&ota_error=boot`),
    );
    expect(world.polls[0]).toMatchObject({ otaError: "boot", otaErrorVersion: "0.9.1" });
    // No offer: still no `ota`.
    expect(res.status === 204 || !("ota" in (await res.json()))).toBe(true);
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
    // Each product is offered its own release, so each keeps only its own release's failure.
    expect(world.offers).toEqual([{ ids: ["d"], version: "0.8.3" }]);
  });
});

describe("the poll withdraws an offer it will not deliver (TIN-1546 item 1)", () => {
  const get = (firmware: string) =>
    poll(new Request(`http://x/api/device/config?mac=${MAC}&firmware=${firmware}&rev=1`));

  it("a guarded offer is withdrawn: recordConfigPoll clears ota_offered_at", async () => {
    world.switches = [sw("simple", "0.9.0", { ota_offered_at: OFFERED })];
    world.latest.simple = "0.8.3";
    await get("0.9.0");
    expect(world.polls[0]).toMatchObject({ otaWithdrawn: true, otaDone: false });
  });

  it("an offer that is delivered, or no offer at all, is not withdrawn", async () => {
    world.switches = [sw("simple", "0.9.2", { ota_offered_at: OFFERED })];
    world.latest.simple = "0.9.1";
    await get("0.9.2");
    world.switches = [sw("simple", "0.9.0")];
    world.latest.simple = "0.8.3";
    await get("0.9.0");
    expect(world.polls.map((p) => p.otaWithdrawn)).toEqual([false, false]);
  });

  it("the SQL clears only ota_offered_at for a withdrawn offer, and keeps the last error", async () => {
    const { readFileSync } = await import("node:fs");
    const text = readFileSync(new URL("../lib/db.ts", import.meta.url), "utf8");
    const fn = text.slice(text.indexOf("export async function recordConfigPoll"), text.indexOf("export async function setOtaOffer"));
    expect(fn).toMatch(/ota_offered_at = case\s*when \$\{input\.otaDone\} or \$\{input\.otaWithdrawn === true\} then null/);
    expect(fn).toMatch(/ota_error = case\s*when \$\{input\.otaDone\} then null/);
  });
});

describe("fail-closed branches of the guard (TIN-1546 item 3)", () => {
  const get = (firmware: string) =>
    poll(new Request(`http://x/api/device/config?mac=${MAC}&firmware=${firmware}&rev=1`));

  it("a poll with no Wi-Fi row counts as holding a key: no `ota` below the feature version", async () => {
    world.switches = [sw("simple", "0.8.0", { ota_offered_at: OFFERED })];
    world.latest.simple = "0.8.3";
    world.wifi = null;
    expect((await get("0.8.0")).status).toBe(204);
    expect(world.polls[0]).toMatchObject({ otaWithdrawn: true });
  });

  it("a pre-release target (0.9.0-rc1) is not read as the feature version", () => {
    expect(wifiDowngradeBlocked({ product: "simple", firmware: "0.8.0", hasWifiKey: true }, "0.9.0-rc1")).toBe(true);
    expect(wifiDowngradeBlocked({ product: "simple", firmware: "0.9.0", hasWifiKey: false }, "0.9.0-rc1")).toBe(true);
  });

  it("a Round on 0.10.x with a key gets no 0.10.x release; without a key it does", async () => {
    expect(wifiDowngradeBlocked({ product: "round", firmware: "0.10.4", hasWifiKey: true }, "0.10.9")).toBe(true);
    expect(wifiDowngradeBlocked({ product: "round", firmware: "0.10.4", hasWifiKey: false }, "0.10.9")).toBe(false);
    world.switches = [sw("round", "0.10.4", { ota_offered_at: OFFERED })];
    world.latest.round = "0.10.9";
    world.wifi = wifiRow({ pendingPk: "pk" });
    const res = await get("0.10.4");
    expect(res.status === 204 || !("ota" in (await res.json()))).toBe(true);
  });
});

describe("the Switches page's rule (wifiBlockFor) is the server's (TIN-1546 items 2 and 3)", () => {
  const summary = (fingerprint: string | null, pending: string | null) => ({ fingerprint, pending_fingerprint: pending });

  it("holdsWifiKey: a held or a pending key counts; no summary is no key", () => {
    expect(holdsWifiKey(summary("3f9a 0c21 77be 5d04", null))).toBe(true);
    expect(holdsWifiKey(summary(null, "3f9a 0c21 77be 5d04"))).toBe(true);
    expect(holdsWifiKey(summary(null, null))).toBe(false);
    expect(holdsWifiKey(null)).toBe(false);
    expect(holdsWifiKey(undefined)).toBe(false);
  });

  it("names the reason only for a release it would offer (behind or ahead) that the guard refuses", () => {
    const base = { product: "simple", firmware: "0.8.0", latest: "0.8.3", hasWifiKey: holdsWifiKey(summary(null, "ab")) };
    expect(otaWifiBlockText({ ...base, status: "behind" })).toMatch(/^Simple 0\.8\.3 is not offered over Wi-Fi/);
    expect(otaWifiBlockText({ ...base, status: "offered" })).toBeNull();
    expect(otaWifiBlockText({ ...base, status: "current" })).toBeNull();
    expect(otaWifiBlockText({ ...base, status: null })).toBeNull();
    expect(otaWifiBlockText({ ...base, status: "behind", hasWifiKey: false })).toBeNull();
    expect(otaWifiBlockText({ product: "round", firmware: "0.11.0", latest: "0.10.9", hasWifiKey: false, status: "ahead" })).toMatch(/^Round 0\.10\.9/);
    expect(otaWifiBlockText({ ...base, latest: "0.9.0-rc1", status: "behind" })).not.toBeNull();
  });

  it("the page and the server agree for every key state", () => {
    // The server: wifiPk || pendingPk (a missing row fails closed, which the page can't see).
    for (const [wifiPk, pendingPk] of [[null, null], ["pk", null], [null, "pk"], ["pk", "pk2"]] as const) {
      const server = Boolean(wifiPk || pendingPk);
      const page = holdsWifiKey(summary(wifiPk ? "fp" : null, pendingPk ? "fp2" : null));
      expect(page).toBe(server);
    }
  });
});

describe("the poll's idle delay uses the normalized MAC (TIN-1360 #3)", () => {
  it("passes normalizeMac of the query's mac to pollSecFor, so the switch keeps its slot offset", async () => {
    // Firmware below 0.3.0 always has a config, so the poll is idle and its delay comes from the MAC.
    world.switches = [sw("simple", "0.2.0")];
    const now = Date.parse("2026-12-03T10:07:13.000Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    try {
      const raw = "AA:BB:CC:DD:EE:FF";
      const normalized = normalizeMac(raw)!;
      // The two spellings fall in different seconds of the slot, so the test can tell them apart.
      expect(alignedPollSec(now, normalized)).not.toBe(alignedPollSec(now, raw));
      await poll(new Request(`http://x/api/device/config?mac=${encodeURIComponent(raw)}&firmware=0.2.0&rev=1`));
      expect(world.polls).toHaveLength(1);
      expect(world.polls[0].pollSec).toBe(alignedPollSec(now, normalized));
    } finally {
      vi.useRealTimers();
    }
  });
});
