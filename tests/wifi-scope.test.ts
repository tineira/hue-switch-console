import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A recording stand-in for the SQL client: every statement the Wi-Fi helpers send, with its
// values. It answers empty results (and a sequence value for nextval).
type Captured = { text: string; values: unknown[] };
const captured: Captured[] = [];

function toQuery(strings: TemplateStringsArray, values: unknown[]): Captured {
  let text = strings[0] ?? "";
  for (let i = 1; i < strings.length; i++) text += `$${i}${strings[i]}`;
  return { text, values };
}

vi.mock("@/lib/sql", () => {
  const client = Object.assign(
    async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = toQuery(strings, values);
      captured.push(q);
      return /nextval/.test(q.text) ? [{ n: 1 }] : [];
    },
    {
      query: async (text: string, values: unknown[] = []) => {
        captured.push({ text, values });
        return [];
      },
      transaction: async (build: (tx: (s: TemplateStringsArray, ...v: unknown[]) => Captured) => Captured[]) => {
        const queries = build((s, ...v) => toQuery(s, v));
        captured.push(...queries);
        return queries.map(() => []);
      },
    },
  );
  return { sql: () => client };
});

const USER_A = "aaaaaaaa-0000-0000-0000-00000000000a";
const SWITCH = "5aaaaaaa-0000-0000-0000-000000000001";
const KEY = "11111111-1111-1111-1111-111111111111";
const MAC = "aabbccddeeff";
const SEALED = "AQ" + "Z".repeat(166);

const TABLES = /\b(switches|switch_networks|wifi_key_pins|wifi_key_events|device_api_keys|bridges)\b/;

describe("every Wi-Fi query is scoped by the caller's account", () => {
  beforeEach(() => {
    captured.length = 0;
  });

  it("each helper sends user_id = the caller with every statement on account data", async () => {
    const db = await import("@/lib/wifi-db");
    const { EMPTY_KEY_STATE } = await import("@/lib/wifi");
    await db.getWifiSwitch(USER_A, MAC);
    await db.listWifiSwitchesOnBridge(USER_A, "001788FFFE123456");
    await db.bridgeExists(USER_A, "001788FFFE123456");
    await db.listNetRows(USER_A, [SWITCH], true);
    await db.listNetRows(USER_A, [SWITCH], false);
    await db.getPin(USER_A, MAC);
    await db.upsertPin(USER_A, MAC, "A".repeat(42) + "Q");
    await db.recordKeyEvent({ userId: USER_A, mac: MAC, action: "pin" });
    await db.writeKeyState(USER_A, SWITCH, 3, EMPTY_KEY_STATE);
    await db.writeNetworks(USER_A, [
      {
        switchId: SWITCH,
        expectedVersion: 1,
        bump: true,
        rows: [
          { id: "c4", role: "primary", next: true, ssid: "Casa", sealed: SEALED, sentRev: null, deliveredAt: null, movedAt: null, reenter: false },
        ],
      },
    ]);
    await db.revokeKeys(USER_A, [KEY]);
    await db.switchesOnKeys(USER_A, [KEY]);
    await db.markBridgeSwitchesEditing(USER_A, "001788FFFE123456", 15);

    const onTables = captured.filter((q) => TABLES.test(q.text));
    expect(onTables.length).toBeGreaterThan(15);
    for (const q of onTables) {
      // A read, update or delete filters on the account; an insert writes the account's id.
      if (/^\s*insert/i.test(q.text)) expect(q.text, q.text).toMatch(/\(\s*user_id\b/);
      else expect(q.text, q.text).toMatch(/user_id\s*=\s*\$\d+/);
      expect(q.values, q.text).toContain(USER_A);
    }
    // Updates and deletes never run without the account in their WHERE.
    for (const q of captured.filter((c) => /^\s*(update|delete)/i.test(c.text))) {
      expect(q.text).toMatch(/where[\s\S]*user_id\s*=/i);
    }
  });

  it("the revoke for Block only touches keys of the caller's account", async () => {
    const db = await import("@/lib/wifi-db");
    await db.revokeKeys(USER_A, [KEY]);
    const q = captured.find((c) => /device_api_keys/.test(c.text));
    expect(q?.text).toMatch(/where user_id = \$1 and id = any\(\$2::uuid\[\]\)/);
    expect(q?.values).toEqual([USER_A, [KEY]]);
  });

  it("a register's key event reads and writes only the caller's switch row", async () => {
    const flow = await import("@/lib/wifi-flow");
    await flow.applyDeviceKeyEvent(USER_A, MAC, {
      kind: "register",
      apiKeyId: KEY,
      wifiPk: "A".repeat(42) + "Q",
      firmwareOk: true,
      now: Date.now(),
    });
    expect(captured.length).toBeGreaterThan(0);
    for (const q of captured) expect(q.values).toContain(USER_A);
  });
});

describe("sealed never reaches a log", () => {
  let spy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    spy = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => spy.mockRestore());

  it("a database error quoting a failing row is logged without its detail", async () => {
    const { wifiDatabaseError } = await import("@/lib/wifi-db");
    const err = Object.assign(new Error(`new row violates check constraint; Failing row contains (${SEALED})`), {
      code: "23514",
      constraint: "switch_networks_sealed_check",
      table: "switch_networks",
      detail: `Failing row contains (${SEALED}).`,
    });
    const res = wifiDatabaseError(err);
    expect(res.status).toBe(500);
    const logged = JSON.stringify(spy.mock.calls);
    expect(logged).not.toContain(SEALED);
    expect(logged).toContain("23514");
  });

  it("a busy compare-and-set answers 503, never revoked or blocked", async () => {
    const { wifiDatabaseError, WifiBusyError } = await import("@/lib/wifi-db");
    expect(wifiDatabaseError(new WifiBusyError()).status).toBe(503);
  });

  it("no Wi-Fi module or device route logs request data", () => {
    const root = path.resolve(__dirname, "..");
    const files = [
      "lib/wifi.ts",
      "lib/wifi-db.ts",
      "lib/wifi-flow.ts",
      "lib/wifi-http.ts",
      "app/api/device/register/route.ts",
      "app/api/device/config/route.ts",
    ];
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const p = path.join(dir, name);
        return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : [];
      });
    const routes = [
      ...walk(path.join(root, "app/api/bridges/[bridgeid]/networks")),
      ...walk(path.join(root, "app/api/switches/[mac]/wifi-key")),
      ...walk(path.join(root, "app/api/switches/[mac]/block")),
    ];
    for (const file of [...files.map((f) => path.join(root, f)), ...routes]) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(/console\.(log|info|debug|warn)/);
      const errors = text.match(/console\.error\(/g) ?? [];
      // Only wifiDatabaseError logs, and only codes and names.
      expect(errors.length, file).toBe(file.endsWith("wifi-db.ts") ? 1 : 0);
    }
  });
});
