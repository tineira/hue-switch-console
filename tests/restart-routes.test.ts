import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeRoundDb, type FakeSwitch } from "./fake-round-db";

// Contract #125: Restart, from the owner's request to the switch's polls. The real routes and
// lib/db.ts against the in-memory SQL stand-in.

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
import { DELETE as cancelRoute, POST as restartRoute } from "@/app/api/switches/[mac]/restart/route";

const MAC = "aabbccddeeff";
const A = "9f2c01ab";
const B = "00000001";
const db = new FakeRoundDb();
world.db = db;

const sw = () => db.switches[0];
const context = { params: Promise.resolve({ mac: MAC }) };
const ask = () => restartRoute(new Request("http://x", { method: "POST" }), context);
const cancel = () => cancelRoute(new Request("http://x", { method: "DELETE" }), context);

/** One poll of a switch that already has the current config. */
async function poll(boot: string | null, firmware = "0.20.0") {
  const query = new URLSearchParams({ mac: MAC, rev: "12", firmware, ...(boot ? { boot } : {}) });
  const res = await pollRoute(new Request(`http://x/api/device/config?${query}`));
  return { status: res.status, body: res.status === 200 ? ((await res.json()) as Record<string, unknown>) : null };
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

describe("Restart (contract #125)", () => {
  it("restarts the switch once: sent for the start it was asked for, never for the next", async () => {
    expect((await poll(A)).status).toBe(204);
    const asked = await ask();
    expect(asked.status).toBe(200);
    expect(await asked.json()).toMatchObject({ restart_capable: true, restarted_at: null });

    // A full answer although the config is unchanged, and again if that answer was lost.
    for (let i = 0; i < 2; i++) {
      const { status, body } = await poll(A);
      expect(status).toBe(200);
      expect(body).toMatchObject({ rev: 12, restart: { boot: A } });
    }
    expect(sw().restart_requested_at).not.toBeNull();

    expect((await poll(B)).status).toBe(204);
    expect(sw()).toMatchObject({ boot: B, restart_requested_at: null, restart_boot: null });
    expect(sw().restarted_at).not.toBeNull();
    expect((await poll(B)).status).toBe(204);
  });

  it("asking again while it waits keeps the first request", async () => {
    await poll(A);
    await ask();
    sw().restart_requested_at = "2026-12-23T10:00:00.000Z";
    expect((await ask()).status).toBe(200);
    expect(sw().restart_requested_at).toBe("2026-12-23T10:00:00.000Z");
  });

  it("Cancel before the check-in: the switch is not told", async () => {
    await poll(A);
    await ask();
    expect((await cancel()).status).toBe(200);
    expect((await poll(A)).status).toBe(204);
    await poll(B);
    expect(sw().restarted_at ?? null).toBeNull();
  });

  it("a Cancel that lands while the poll is being answered counts", async () => {
    await poll(A);
    await ask();
    db.before = async (text) => {
      if (!text.startsWith("update switches set last_seen_at")) return;
      db.before = null;
      await cancel();
    };
    expect((await poll(A)).status).toBe(204);
  });

  it("a poll without a readable boot gets no restart and settles nothing", async () => {
    await poll(A);
    await ask();
    expect((await poll(null)).status).toBe(204);
    expect((await poll("XYZ")).status).toBe(204);
    expect((await poll(A)).body).toMatchObject({ restart: { boot: A } });
  });

  it("comes with an update offered at the same time, and the update's restart settles it", async () => {
    await poll(A);
    await ask();
    world.latest = "0.20.1";
    sw().ota_offered_at = "2026-12-23T10:00:00.000Z";
    // Without a Wi-Fi row the downgrade guard blocks only releases below 0.11.0.
    expect((await poll(A)).body).toMatchObject({ ota: { version: "0.20.1" }, restart: { boot: A } });
    const after = await poll(B, "0.20.1");
    expect(after.body?.restart).toBeUndefined();
    expect(sw().restart_requested_at).toBeNull();
  });

  it("is refused for older firmware, and before the switch has reported a boot", async () => {
    const early = await ask();
    expect(early.status).toBe(409);
    expect(await early.json()).toMatchObject({ error: "not_restart_capable" });
    await poll(A, "0.19.1");
    expect((await ask()).status).toBe(409);
    expect(sw().restart_requested_at).toBeNull();
  });

  it("a downgrade to firmware that can't restart drops the request", async () => {
    await poll(A);
    await ask();
    expect((await poll(null, "0.18.2")).status).toBe(204);
    expect(sw()).toMatchObject({ restart_requested_at: null, restart_boot: null });

    // Reflashed over USB with firmware that sends neither `firmware` nor `boot`: register stored it.
    await poll(A);
    await ask();
    sw().firmware = "0.5.0";
    await pollRoute(new Request(`http://x/api/device/config?mac=${MAC}&rev=12`));
    expect(sw().restart_requested_at).toBeNull();
  });

  it("another account, and nobody signed in, can neither ask nor cancel", async () => {
    await poll(A);
    await ask();
    world.user = "u2";
    expect((await ask()).status).toBe(404);
    expect((await cancel()).status).toBe(404);
    world.user = null;
    expect((await ask()).status).toBe(401);
    expect((await cancel()).status).toBe(401);
    expect((await poll(A)).body).toMatchObject({ restart: { boot: A } });
  });
});
