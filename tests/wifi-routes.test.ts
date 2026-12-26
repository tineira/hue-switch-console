import { beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_KEY_STATE, type KeyState } from "@/lib/wifi";

// TIN-1545: route-level paths of home Wi-Fi that the rule and statement tests don't reach:
// register-side report gating and `wifi_pk_error`, the poll's fallback when the Wi-Fi part fails,
// the poll's bounded `net`, `DELETE /api/switches/{mac}` on a Blocked switch, and withBridge's 404.
// The routes run against fakes for the database, the session and the Wi-Fi steps.

const MAC = "aabbccddeeff";
const BOARD_KEY = "11111111-1111-1111-1111-111111111111";
const OTHER_KEY = "22222222-2222-2222-2222-222222222222";
const PK = "lOA59w7_o7azx_RmYCZMbnZFfvrhYtovmzI0u4XEaXM";

const world = vi.hoisted(() => ({
  deviceKey: "",
  key: null as unknown,
  wifi: null as unknown,
  bridgeOwned: true,
  remove: { outcome: "removed", keyRevoked: false } as { outcome: string; keyRevoked: boolean },
  pollThrows: false,
  apThrows: false,
  txThrows: false,
  reportThrows: false,
  calls: {
    report: [] as unknown[],
    ap: [] as unknown[],
    merge: [] as unknown[],
    listError: [] as string[],
    tx: [] as unknown[],
    poll: [] as Record<string, unknown>[],
    homeView: 0,
    logged: 0,
    keyIds: [] as string[],
  },
}));

vi.mock("@/lib/env", () => ({ isDbConfigured: () => true }));
vi.mock("@/lib/auth", () => ({ getSessionUser: async () => ({ id: "u1" }) }));
vi.mock("@/lib/ensure-schema", () => ({ ensureSchema: async () => {} }));
vi.mock("@/lib/device-auth", () => ({
  authenticateDevice: async () => ({ userId: "u1", keyId: world.deviceKey, suspended: false }),
}));
vi.mock("@/lib/firmware", () => ({ currentAppImage: async () => null, currentVersion: async () => null }));
vi.mock("@/lib/limits", () => ({
  accountLimits: async () => ({ snapshotKb: 256 }),
  registerLimitHit: async () => null,
  recordRegisterRefused: async () => {},
}));

const storedSwitch = {
  id: "s1",
  mac: MAC,
  product: "simple",
  firmware: "0.9.0",
  bridgeid: "B1",
  channels: [],
  rev: 1,
  served_rev: null,
  editing_until: null,
  ota_offered_at: null,
  ota_error: null,
  ota_error_at: null,
};

vi.mock("@/lib/db", () => ({
  getSwitchByMac: async () => storedSwitch,
  upsertBridge: async () => ({ kept: false }),
  upsertSwitch: async () => storedSwitch,
  removeSwitch: async () => world.remove,
  isApiKeyRevoked: async () => false,
  toSwitchPublic: (sw: unknown) => sw,
  updateSwitchLabel: async () => storedSwitch,
  getBridge: async () => null,
  getPollTopology: async () => null,
  listSimpleChannels: async () => [],
  isRoundSwitch: () => false,
  listPages: async () => [],
  listRoundRecipes: async () => [],
  persistPageGroupAndDim: async () => false,
  incrementSwitchRev: async () => 1,
  bumpSwitchRevPast: async () => 1,
  recordConfigPoll: async () => {},
}));
vi.mock("@/lib/wifi-db", () => ({
  getWifiSwitch: async () => world.wifi,
  bridgeExists: async () => world.bridgeOwned,
  logWifiError: () => {
    world.calls.logged++;
  },
  wifiDatabaseError: () => new Response(JSON.stringify({ error: "database_error" }), { status: 500 }),
}));
vi.mock("@/lib/wifi-flow", () => ({
  applyDeviceKeyEvent: async () => world.key,
  mergeRegisterWifiList: async (_u: string, _m: string, keyId: string, list: unknown) => {
    world.calls.merge.push(list);
    world.calls.keyIds.push(keyId);
  },
  recordWifiListError: async (_u: string, _m: string, keyId: string, message: string) => {
    world.calls.listError.push(message);
    world.calls.keyIds.push(keyId);
  },
  wifiOnPoll: async (_u: string, _m: string, _b: string, input: Record<string, unknown>) => {
    world.calls.poll.push(input);
    if (world.pollThrows) throw Object.assign(new Error("busy"), { code: "57014" });
    return null;
  },
  loadHomeView: async () => {
    world.calls.homeView++;
    return { bridgeid: "B1", roles: {}, switches: [] };
  },
}));

vi.mock("@/lib/wifi-ap-db", () => ({
  recordApReport: async (_id: string, report: unknown) => {
    world.calls.ap.push(report);
    if (world.apThrows) throw Object.assign(new Error("down"), { code: "57014" });
  },
  recordTxPower: async (_id: string, power: number, limit: number | null) => {
    world.calls.tx.push([power, limit]);
    if (world.txThrows) throw Object.assign(new Error("down"), { code: "57014" });
  },
}));

vi.mock("@/lib/switch-reports-db", () => ({
  recordReport: async (input: unknown) => {
    world.calls.report.push(input);
    if (world.reportThrows) throw Object.assign(new Error("down"), { code: "57014" });
  },
}));

import { POST as register } from "@/app/api/device/register/route";
import { GET as poll } from "@/app/api/device/config/route";
import { DELETE as removeOne } from "@/app/api/switches/[mac]/route";
import { GET as homeNetworks } from "@/app/api/bridges/[bridgeid]/networks/route";

/** The switch's key, confirmed and usable, pinned to BOARD_KEY. */
const usableKey: KeyState = { ...EMPTY_KEY_STATE, wifiPk: PK, status: "confirmed", keyId: BOARD_KEY };

beforeEach(() => {
  world.deviceKey = BOARD_KEY;
  world.key = usableKey;
  world.wifi = { key: usableKey };
  world.bridgeOwned = true;
  world.remove = { outcome: "removed", keyRevoked: false };
  world.pollThrows = false;
  world.apThrows = false;
  world.txThrows = false;
  world.reportThrows = false;
  world.calls = { report: [], ap: [], tx: [], merge: [], listError: [], poll: [], homeView: 0, logged: 0, keyIds: [] };
});

function registerBody(extra: Record<string, unknown> = {}) {
  return new Request("http://x/api/device/register", {
    method: "POST",
    body: JSON.stringify({
      mac: MAC,
      product: "simple",
      firmware: "0.9.0",
      bridgeid: "B1",
      lights: [],
      rooms: [],
      scenes: [],
      wifi_pk: PK,
      wifi_list: [{ id: "u1", role: "primary", next: false, ssid: "Casa" }],
      ...extra,
    }),
  });
}

describe("register: only the switch's pinned device key changes its network state", () => {
  it("the pinned key's wifi_list is merged", async () => {
    const res = await register(registerBody());
    expect(res.status).toBe(200);
    expect(world.calls.merge).toHaveLength(1);
  });

  it("another device key of the account: wifi_list and field errors are ignored", async () => {
    world.deviceKey = OTHER_KEY;
    const res = await register(registerBody({ wifi_pk: "not-a-key" }));
    expect(res.status).toBe(200);
    expect(world.calls.merge).toHaveLength(0);
    expect(world.calls.listError).toHaveLength(0);
  });

  it("a key that is not usable (a conflict) changes nothing either", async () => {
    world.key = { ...usableKey, conflict: "firmware", conflictKeyIds: [BOARD_KEY] };
    await register(registerBody());
    expect(world.calls.merge).toHaveLength(0);
  });
});

describe("register: wifi_pk_error", () => {
  it("a malformed wifi_pk is answered as a field error, and recorded for the pinned key", async () => {
    const res = await register(registerBody({ wifi_pk: "short" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.wifi_pk_error).toBe("wifi_pk must be 43 base64url characters");
    expect(body.wifi_list_error).toBeUndefined();
    expect(world.calls.listError).toEqual(["wifi_pk must be 43 base64url characters"]);
    // The step re-checks the report against the caller's device key (TIN-1547 item 3).
    expect(world.calls.keyIds).toEqual([BOARD_KEY, BOARD_KEY]);
  });

  it("a well-formed wifi_pk gives no field error", async () => {
    const body = (await (await register(registerBody())).json()) as Record<string, unknown>;
    expect(body.wifi_pk_error).toBeUndefined();
  });
});

function pollReq(query: string) {
  return new Request(`http://x/api/device/config?mac=${MAC}&rev=1&firmware=0.9.0${query}`);
}

describe("poll: the Wi-Fi part never fails the poll", () => {
  it("a Wi-Fi error serves the config without networks and logs only the code", async () => {
    world.pollThrows = true;
    const res = await poll(pollReq("&net=3"));
    expect([200, 204]).toContain(res.status);
    if (res.status === 200) expect(((await res.json()) as Record<string, unknown>).networks).toBeUndefined();
    expect(world.calls.poll).toHaveLength(1);
    expect(world.calls.logged).toBe(1);
  });
});

describe("poll: access points (contract #124)", () => {
  const good = "&boot=0123abcd&ap=a1b2c3&aps=a1b2c3.100.6500&no_wifi=7";

  it("stores the report and changes nothing in the answer", async () => {
    const plain = await poll(pollReq(""));
    expect(world.calls.ap).toHaveLength(0);
    const res = await poll(pollReq(good));
    expect(world.calls.ap).toEqual([
      { boot: "0123abcd", ap: "a1b2c3", aps: { aps: { a1b2c3: { seconds: 100, signalSum: 6500 } }, other: { seconds: 0, signalSum: 0 } }, noWifi: 7 },
    ]);
    expect([res.status, await res.text()]).toEqual([plain.status, await plain.text()]);
  });

  it("a malformed report is ignored, never a 400", async () => {
    const res = await poll(pollReq("&boot=XYZ&ap=full:bssid&aps=1,2,3&no_wifi=-4"));
    expect([200, 204]).toContain(res.status);
    expect(world.calls.ap).toHaveLength(0);
  });

  it("a failure to store it never fails the poll", async () => {
    world.apThrows = true;
    const res = await poll(pollReq(good));
    expect([200, 204]).toContain(res.status);
    expect(res.headers.get("X-Poll-Sec")).toBeTruthy();
    expect(world.calls.logged).toBe(1);
  });
});

describe("poll: the history of check-ins", () => {
  it("each accepted poll adds one, with every reading it carried", async () => {
    const res = await poll(
      pollReq("&rssi=-60&wifi_drops=2&wifi_reason=200&uptime=15&tx_power=8.5&tx_limit=14&boot=0123abcd&ap=a1b2c3&aps=a1b2c3.100.6500&no_wifi=7&battery=64"),
    );
    expect(world.calls.report).toEqual([
      {
        switchId: expect.any(String), pollSec: Number(res.headers.get("X-Poll-Sec")), firmware: "0.9.0", boot: "0123abcd", battery: 64,
        wifiReport: { rssi: -60, drops: 2, reason: 200, uptimeMin: 15, txPower: 8.5, txLimit: 14 },
        apReport: { boot: "0123abcd", ap: "a1b2c3", aps: { aps: { a1b2c3: { seconds: 100, signalSum: 6500 } }, other: { seconds: 0, signalSum: 0 } }, noWifi: 7 },
      },
    ]);
  });

  it("a poll that carries none of them adds one too, with nothing made up", async () => {
    await poll(pollReq(""));
    expect(world.calls.report).toEqual([expect.objectContaining({ firmware: "0.9.0", boot: null, battery: null, wifiReport: null, apReport: null })]);
  });

  it("a failure to store it fails neither the poll nor the hourly history", async () => {
    world.reportThrows = true;
    const res = await poll(pollReq("&rssi=-60&tx_power=8.5&boot=0123abcd&no_wifi=7"));
    expect([200, 204]).toContain(res.status);
    expect(world.calls.logged).toBe(1);
    expect(world.calls.ap).toHaveLength(1);
    expect(world.calls.tx).toHaveLength(1);
  });
});

describe("poll: transmit power per hour", () => {
  it("is stored without an access point report, with the limit when there is one", async () => {
    await poll(pollReq("&rssi=-60&tx_power=8.5"));
    await poll(pollReq("&rssi=-60&tx_power=14&tx_limit=14"));
    expect(world.calls.tx).toEqual([[8.5, null], [14, 14]]);
    expect(world.calls.ap).toHaveLength(0);
  });

  it("a poll without a valid power stores nothing", async () => {
    await poll(pollReq(""));
    await poll(pollReq("&rssi=-60&wifi_drops=1&uptime=5"));
    await poll(pollReq("&rssi=-60&tx_power=99&tx_limit=14"));
    expect(world.calls.tx).toHaveLength(0);
  });

  it("a failure to store it fails neither the poll nor the access point report", async () => {
    world.txThrows = true;
    const res = await poll(pollReq("&rssi=-60&tx_power=8.5&boot=0123abcd&no_wifi=7"));
    expect([200, 204]).toContain(res.status);
    expect(world.calls.logged).toBe(1);
    expect(world.calls.ap).toHaveLength(1);
  });
});

describe("poll: bounded net", () => {
  it("9 digits is a revision", async () => {
    await poll(pollReq("&net=999999999"));
    expect(world.calls.poll[0]).toMatchObject({ net: 999999999, netPresent: true });
  });

  it("10 or more digits is ignored: no revision, and not a poll without net", async () => {
    await poll(pollReq("&net=1000000000"));
    expect(world.calls.poll[0]).toMatchObject({ net: null, netPresent: true });
  });

  it("no net at all is the old-firmware signal", async () => {
    await poll(pollReq(""));
    expect(world.calls.poll[0]).toMatchObject({ net: null, netPresent: false });
  });

  it("an invalid net is never a 400", async () => {
    const res = await poll(pollReq("&net=99999999999999999999"));
    expect(res.status).not.toBe(400);
  });
});

describe("DELETE /api/switches/{mac}", () => {
  const call = () =>
    removeOne(new Request(`http://x/api/switches/${MAC}`, { method: "DELETE" }), {
      params: Promise.resolve({ mac: MAC }),
    });

  it("a Blocked switch answers 409 switch_blocked and is kept", async () => {
    world.remove = { outcome: "blocked", keyRevoked: false };
    const res = await call();
    expect(res.status).toBe(409);
    expect(((await res.json()) as Record<string, unknown>).error).toBe("switch_blocked");
  });

  it("a switch that is not there answers 404", async () => {
    world.remove = { outcome: "not_found", keyRevoked: false };
    expect((await call()).status).toBe(404);
  });

  it("a row that changed under the delete and is neither gone nor Blocked answers 503 busy (TIN-1547 item 2)", async () => {
    world.remove = { outcome: "busy", keyRevoked: false };
    const res = await call();
    expect(res.status).toBe(503);
    expect(((await res.json()) as Record<string, unknown>).error).toBe("busy");
  });

  it("removes an unblocked switch", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ removed: true });
  });
});

describe("withBridge", () => {
  const call = (bridgeid: string) => homeNetworks(new Request("http://x"), { params: Promise.resolve({ bridgeid }) });

  it("a Bridge that is not the caller's answers 404 and reads nothing", async () => {
    world.bridgeOwned = false;
    const res = await call("B2");
    expect(res.status).toBe(404);
    expect(((await res.json()) as Record<string, unknown>).error).toBe("not_found");
    expect(world.calls.homeView).toBe(0);
  });

  it("an id that does not decode, or is blank, answers 404", async () => {
    expect((await call("%E0%A4%A")).status).toBe(404);
    expect((await call("%20")).status).toBe(404);
    expect(world.calls.homeView).toBe(0);
  });

  it("the caller's Bridge answers its networks", async () => {
    expect((await call("B1")).status).toBe(200);
    expect(world.calls.homeView).toBe(1);
  });
});
