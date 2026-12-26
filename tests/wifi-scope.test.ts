import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerJsonRows } from "./fake-json-rows";

// A recording stand-in for the SQL client: every statement the Wi-Fi helpers send, with its
// values. It does not run SQL. It emulates only what the tests below need:
// - `stale`: a guarded update (`with u as (update … returning …) select 1 / (case when (select
//   count(*) from u) = N …)`) matched nothing, so Postgres raises division_by_zero (22012) and the
//   transaction aborts. A guard written any other way is not emulated and passes, which is how
//   the old two-statement guard accepted a stale write.
// - `failNextTransaction`: the next transaction throws (a dropped connection).
// - `respond`: rows to answer for a plain query.
// - `stateVersion`: the switch's wifi_state_version now. A writeNetworks guard whose control row
//   carries a `state_expected` that differs from it matches nothing, as Postgres would; a control
//   row without `state_expected` (or with null) is not compared.
type Captured = { text: string; values: unknown[]; tx: number | null };
const captured: Captured[] = [];
const fake = {
  stale: false,
  failNextTransaction: false,
  txCount: 0,
  stateVersion: null as number | null,
  respond: ((): Record<string, unknown>[] => []) as (text: string) => Record<string, unknown>[],
};

function toQuery(strings: TemplateStringsArray, values: unknown[]) {
  let text = strings[0] ?? "";
  for (let i = 1; i < strings.length; i++) text += `$${i}${strings[i]}`;
  return { text, values };
}

const GUARD = /with u as \(\s*update[\s\S]*select 1 \/ \(case when \(select count\(\*\) from u\)/;

vi.mock("@/lib/sql", () => {
  const client = Object.assign(
    async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = toQuery(strings, values);
      captured.push({ ...q, tx: null });
      if (/nextval/.test(q.text)) return [{ n: 1 }];
      return answerJsonRows(q.text, fake.respond);
    },
    {
      query: async (text: string, values: unknown[] = []) => {
        captured.push({ text, values, tx: null });
        return [];
      },
      transaction: async (build: (tx: (s: TemplateStringsArray, ...v: unknown[]) => { text: string; values: unknown[] }) => { text: string; values: unknown[] }[]) => {
        const id = ++fake.txCount;
        const queries = build((s, ...v) => toQuery(s, v));
        captured.push(...queries.map((q) => ({ ...q, tx: id })));
        if (fake.failNextTransaction) {
          fake.failNextTransaction = false;
          throw new Error("connection dropped");
        }
        if (fake.stale && queries.some((q) => GUARD.test(q.text))) {
          throw Object.assign(new Error("division by zero"), { code: "22012" });
        }
        if (fake.stateVersion !== null) {
          for (const q of queries.filter((x) => GUARD.test(x.text) && /jsonb_to_recordset/.test(x.text))) {
            const control = q.values.find((v) => typeof v === "string" && v.startsWith("[{")) as string | undefined;
            const rows = control ? (JSON.parse(control) as { state_expected?: number | null }[]) : [];
            if (rows.some((r) => r.state_expected != null && r.state_expected !== fake.stateVersion)) {
              throw Object.assign(new Error("division by zero"), { code: "22012" });
            }
          }
        }
        return queries.map((q) => (/returning id/.test(q.text) && /device_api_keys/.test(q.text) ? [{ id: KEY }] : []));
      },
    },
  );
  return { sql: () => client };
});

const USER_A = "aaaaaaaa-0000-0000-0000-00000000000a";
const SWITCH = "5aaaaaaa-0000-0000-0000-000000000001";
const KEY = "11111111-1111-1111-1111-111111111111";
const OTHER_KEY = "22222222-2222-2222-2222-222222222222";
const MAC = "aabbccddeeff";
const PK = "lOA59w7_o7azx_RmYCZMbnZFfvrhYtovmzI0u4XEaXM";
const SEALED = "AQ" + "Z".repeat(166);

const TABLES = /\b(switches|switch_networks|wifi_key_pins|wifi_key_events|device_api_keys|bridges)\b/;

/** A switch row as getWifiSwitch reads it. */
function switchRow(over: Record<string, unknown> = {}) {
  return {
    id: SWITCH,
    mac: MAC,
    label: null,
    product: "simple",
    firmware: "0.9.0",
    bridgeid: "001788FFFE123456",
    wifi_pk: PK,
    wifi_pk_status: "confirmed",
    wifi_pk_key_id: KEY,
    wifi_pk_pending: null,
    wifi_pk_pending_key_id: null,
    wifi_conflict: null,
    wifi_conflict_key_ids: [],
    wifi_conflict_at: null,
    wifi_conflict_clean_at: null,
    wifi_blocked_at: null,
    wifi_grandfathered: false,
    wifi_grandfather_key_id: null,
    wifi_state_version: 4,
    net_rev: 3,
    net_applied_rev: 3,
    net_in_use: "u1",
    net_in_use_since: null,
    net_wifi_list: null,
    net_error: null,
    net_version: 7,
    net_u_high: 1,
    ...over,
  };
}

function respondWithSwitch(row: Record<string, unknown> | null) {
  fake.respond = (text) => (row && /wifi_pk_status/.test(text) && /from switches/.test(text) ? [row] : []);
}

beforeEach(() => {
  captured.length = 0;
  fake.stale = false;
  fake.failNextTransaction = false;
  fake.stateVersion = null;
  fake.respond = () => [];
});

describe("every Wi-Fi query is scoped by the caller's account", () => {
  it("each helper sends user_id = the caller with every statement on account data", async () => {
    const db = await import("@/lib/wifi-db");
    const { EMPTY_KEY_STATE } = await import("@/lib/wifi");
    await db.getWifiSwitch(USER_A, MAC);
    await db.listWifiSwitchesOnBridge(USER_A, "001788FFFE123456");
    await db.bridgeExists(USER_A, "001788FFFE123456");
    await db.listNetRows(USER_A, [SWITCH], true);
    await db.listNetRows(USER_A, [SWITCH], false);
    await db.getPin(USER_A, MAC);
    await db.writeKeyState(USER_A, SWITCH, 3, EMPTY_KEY_STATE);
    await db.writePin({ userId: USER_A, mac: MAC, wifiPk: PK, link: false, sw: { switchId: SWITCH, stateVersion: 1, key: EMPTY_KEY_STATE, keyChanged: true } });
    await db.writePin({ userId: USER_A, mac: MAC, wifiPk: PK, link: false, sw: null });
    await db.writeBlock({ userId: USER_A, mac: MAC, switchId: SWITCH, stateVersion: 1, key: EMPTY_KEY_STATE, keyIds: [KEY], switches: [MAC] });
    await db.writeDismiss({ userId: USER_A, mac: MAC, switchId: SWITCH, stateVersion: 1, key: EMPTY_KEY_STATE });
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
    await db.switchesOnKeys(USER_A, [KEY]);
    await db.markBridgeSwitchesEditing(USER_A, "001788FFFE123456", 15);

    const onTables = captured.filter((q) => TABLES.test(q.text));
    expect(onTables.length).toBeGreaterThan(20);
    for (const q of onTables) {
      // A read, update or delete filters on the account; an insert writes the account's id.
      if (/^\s*insert/i.test(q.text)) expect(q.text, q.text).toMatch(/\(\s*user_id\b/);
      else expect(q.text, q.text).toMatch(/user_id\s*=\s*\$\d+/);
      expect(q.values, q.text).toContain(USER_A);
    }
    for (const q of captured.filter((c) => /^\s*(with u as \(\s*)?(update|delete)/i.test(c.text))) {
      expect(q.text).toMatch(/where[\s\S]*user_id\s*=/i);
    }
  });

  it("Block's revoke only touches keys of the caller's account", async () => {
    const db = await import("@/lib/wifi-db");
    const { EMPTY_KEY_STATE } = await import("@/lib/wifi");
    await db.writeBlock({ userId: USER_A, mac: MAC, switchId: SWITCH, stateVersion: 1, key: EMPTY_KEY_STATE, keyIds: [KEY], switches: [] });
    const q = captured.find((c) => /device_api_keys/.test(c.text));
    expect(q?.text).toMatch(/where user_id = \$1 and id = any\(\$2::uuid\[\]\)/);
    expect(q?.values).toEqual([USER_A, [KEY]]);
  });
});

describe("the networks view carries each switch's Wi-Fi report", () => {
  it("reads the report columns with the switch and returns them as wifi_signal", async () => {
    respondWithSwitch(
      switchRow({ wifi_rssi: -76, wifi_drops: 2, wifi_reason: 200, uptime_min: 300, wifi_seen_at: "2026-12-23T08:30:00.000Z" }),
    );
    const flow = await import("@/lib/wifi-flow");
    const view = await flow.loadHomeView(USER_A, "001788FFFE123456", Date.parse("2026-12-23T09:00:00Z"));
    const select = captured.find((q) => /wifi_pk_status/.test(q.text) && /bridgeid = \$2/.test(q.text));
    for (const column of ["wifi_rssi", "wifi_drops", "wifi_reason", "uptime_min", "wifi_tx_power", "wifi_tx_limit", "wifi_seen_at"]) {
      expect(select?.text, column).toContain(column);
    }
    expect(view.switches[0].wifi_signal).toEqual({ rssi: -76, drops: 2, reason: 200, uptimeMin: 300, txPower: null, txLimit: null, seenAt: "2026-12-23T08:30:00.000Z" });
  });

  it("a switch that never reported has wifi_signal null", async () => {
    respondWithSwitch(switchRow());
    const flow = await import("@/lib/wifi-flow");
    const view = await flow.loadHomeView(USER_A, "001788FFFE123456", Date.now());
    expect(view.switches[0].wifi_signal).toBeNull();
  });
});

describe("compare-and-set: a stale read never writes", () => {
  it("writeNetworks: the guard is the update itself, so a stale update aborts the delete and insert", async () => {
    const db = await import("@/lib/wifi-db");
    fake.stale = true;
    const ok = await db.writeNetworks(USER_A, [
      { switchId: SWITCH, expectedVersion: 1, rows: [], bump: true },
    ]);
    expect(ok).toBe(false);
    const tx = captured.filter((q) => q.tx !== null);
    // The guard comes first; the delete and insert are in the same (aborted) transaction.
    expect(tx[0].text).toMatch(GUARD);
    expect(tx.some((q) => /delete from switch_networks/.test(q.text))).toBe(true);
    expect(new Set(tx.map((q) => q.tx)).size).toBe(1);
  });

  it("pin, Block and Dismiss are guarded the same way", async () => {
    const db = await import("@/lib/wifi-db");
    const { EMPTY_KEY_STATE } = await import("@/lib/wifi");
    fake.stale = true;
    expect(await db.writePin({ userId: USER_A, mac: MAC, wifiPk: PK, link: false, sw: { switchId: SWITCH, stateVersion: 1, key: EMPTY_KEY_STATE, keyChanged: false } })).toBe(false);
    expect(await db.writeBlock({ userId: USER_A, mac: MAC, switchId: SWITCH, stateVersion: 1, key: EMPTY_KEY_STATE, keyIds: [KEY], switches: [] })).toBe(false);
    expect(await db.writeDismiss({ userId: USER_A, mac: MAC, switchId: SWITCH, stateVersion: 1, key: EMPTY_KEY_STATE })).toBe(false);
  });
});

describe("pin", () => {
  it("writes the pin, the key state, the counter reset and the audit row in one transaction", async () => {
    respondWithSwitch(switchRow({ wifi_pk: "x".repeat(42) + "A" }));
    const flow = await import("@/lib/wifi-flow");
    await flow.pinWifiKey(USER_A, MAC, PK, false);
    const tx = captured.filter((q) => q.tx !== null);
    expect(new Set(tx.map((q) => q.tx)).size).toBe(1);
    const guard = tx.find((q) => GUARD.test(q.text));
    const reset = /net_u_high = case when \$(\d+) then 0/.exec(guard?.text ?? "");
    expect(reset).not.toBeNull();
    // The key changed: the u counter resets (NEW-1).
    expect(guard?.values[Number(reset![1]) - 1]).toBe(true);
    expect(guard?.text).toMatch(/net_version = case when \$\d+ then net_version \+ 1/);
    // The key changed: the old identity is voided (NEW-2). Its u rows go, and every console row,
    // delivered or not, is marked "re-enter the password".
    const del = tx.find((q) => /delete from switch_networks/.test(q.text));
    expect(del?.text).toMatch(/where user_id = \$1 and switch_id = \$2 and id like 'u%'/);
    const voids = tx.find((q) => /update switch_networks/.test(q.text));
    expect(voids?.text).toMatch(/set sealed = null, reenter = true, sent_rev = null, delivered_at = null, moved_at = null/);
    expect(voids?.text).toMatch(/and id not like 'u%' and not reenter\s*$/);
    expect(voids?.text).not.toMatch(/delivered_at is null|sealed is not null/);
    // The credential in use is forgotten until the next poll (Gemini P3-4).
    for (const column of ["net_in_use", "net_in_use_since"]) {
      const m = new RegExp(`${column} = case when \\$(\\d+) then null else ${column} end`).exec(guard?.text ?? "");
      expect(m, column).not.toBeNull();
      expect(guard?.values[Number(m![1]) - 1], column).toBe(true);
    }
    expect(tx.some((q) => /insert into wifi_key_pins/.test(q.text))).toBe(true);
    expect(tx.some((q) => /insert into wifi_key_events/.test(q.text))).toBe(true);
  });

  it("a pin of the same key (Detect) keeps the counter and every row; it does not unblock without link", async () => {
    respondWithSwitch(switchRow({ wifi_blocked_at: "2026-12-08T12:00:00Z" }));
    const flow = await import("@/lib/wifi-flow");
    await flow.pinWifiKey(USER_A, MAC, PK, false);
    const tx = captured.filter((q) => q.tx !== null);
    expect(tx.some((q) => /switch_networks/.test(q.text))).toBe(false);
    const guard = tx.find((q) => GUARD.test(q.text));
    // wifi_blocked_at keeps its value.
    expect(guard?.values).toContain("2026-12-08T12:00:00.000Z");
    // NEW-1: the u counter is not reset, so a stale wifi_list can't bring back a dropped u row.
    const reset = /net_u_high = case when \$(\d+) then 0/.exec(guard?.text ?? "");
    expect(guard?.values[Number(reset![1]) - 1]).toBe(false);
    // The last wifi_list is still cleared (diagnostics only), and net_version still moves.
    const list = /net_wifi_list = case when \$(\d+) then null/.exec(guard?.text ?? "");
    expect(guard?.values[Number(list![1]) - 1]).toBe(true);
    // The credential in use is kept.
    const inUse = /net_in_use = case when \$(\d+) then null/.exec(guard?.text ?? "");
    expect(guard?.values[Number(inUse![1]) - 1]).toBe(false);
  });
});

describe("Block", () => {
  it("revokes, marks Blocked and audits together; a retry after a failure still revokes", async () => {
    respondWithSwitch(switchRow({ wifi_conflict: "key", wifi_conflict_key_ids: [OTHER_KEY], wifi_pk_pending: "y".repeat(42) + "A", wifi_pk_pending_key_id: OTHER_KEY }));
    const flow = await import("@/lib/wifi-flow");
    fake.failNextTransaction = true;
    await expect(flow.blockSwitch(USER_A, MAC, Date.now())).rejects.toThrow("connection dropped");
    captured.length = 0;
    // Nothing was committed, so the retry reads the same recorded keys.
    const out = await flow.blockSwitch(USER_A, MAC, Date.now());
    expect(out).toMatchObject({ ok: true, revokedKeyIds: [OTHER_KEY] });
    const tx = captured.filter((q) => q.tx !== null);
    expect(new Set(tx.map((q) => q.tx)).size).toBe(1);
    const revoke = tx.find((q) => /update device_api_keys set revoked_at/.test(q.text));
    expect(revoke?.values).toEqual([USER_A, [OTHER_KEY]]);
    expect(tx.some((q) => GUARD.test(q.text))).toBe(true);
    expect(tx.some((q) => /insert into wifi_key_events/.test(q.text))).toBe(true);
  });
});

describe("only the switch's pinned device key changes its network state", () => {
  it("a poll from another key of the account with net, wifi and net_error writes nothing and gets no networks", async () => {
    respondWithSwitch(switchRow());
    const flow = await import("@/lib/wifi-flow");
    const out = await flow.wifiOnPoll(USER_A, MAC, "001788FFFE123456", {
      apiKeyId: OTHER_KEY,
      net: 0,
      wifi: "c9",
      netError: { kind: "list" },
      firmwareOk: true,
      now: Date.now(),
    });
    expect(out).toBeNull();
    expect(captured.some((q) => /switch_networks/.test(q.text))).toBe(false);
    expect(captured.some((q) => q.tx !== null)).toBe(false);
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
      // Only logWifiError logs, and only codes and names.
      expect(errors.length, file).toBe(file.endsWith("wifi-db.ts") ? 1 : 0);
    }
  });
});

describe("TIN-1545 guards", () => {
  it("a pin clears the last wifi_list in the same guarded update", async () => {
    respondWithSwitch(switchRow({ net_wifi_list: [{ id: "u1", role: "primary", next: false, ssid: "Old" }] }));
    const flow = await import("@/lib/wifi-flow");
    await flow.pinWifiKey(USER_A, MAC, PK, false);
    const guard = captured.find((q) => q.tx !== null && GUARD.test(q.text));
    const match = /net_wifi_list = case when \$(\d+) then null else net_wifi_list end/.exec(guard?.text ?? "");
    expect(match).not.toBeNull();
    // The flag is the pin flag: true for a pin.
    expect(guard?.values[Number(match![1]) - 1]).toBe(true);
  });

  it("Block and Dismiss leave the last wifi_list as it is", async () => {
    const db = await import("@/lib/wifi-db");
    const { EMPTY_KEY_STATE } = await import("@/lib/wifi");
    await db.writeDismiss({ userId: USER_A, mac: MAC, switchId: SWITCH, stateVersion: 1, key: EMPTY_KEY_STATE });
    const guard = captured.find((q) => q.tx !== null && GUARD.test(q.text));
    const match = /net_wifi_list = case when \$(\d+) then null/.exec(guard?.text ?? "");
    expect(guard?.values[Number(match![1]) - 1]).toBe(false);
  });

  it("a store after checkSeals also requires the key state it checked (wifi_state_version)", async () => {
    respondWithSwitch(switchRow());
    const flow = await import("@/lib/wifi-flow");
    const out = await flow.runHomeOp(
      USER_A,
      "001788FFFE123456",
      { kind: "create", role: "backup", ssid: "Phone", seals: [{ mac: MAC, wifiPk: PK, sealed: SEALED }] },
      Date.now(),
      async () => "c9",
    );
    expect(out).toMatchObject({ ok: true });
    const guard = captured.find((q) => q.tx !== null && /update switches s set[\s\S]*net_version = s\.net_version \+ 1/.test(q.text));
    expect(guard?.text).toMatch(/and \(c\.state_expected is null or s\.wifi_state_version = c\.state_expected\)/);
    const control = JSON.parse(String(guard?.values.find((v) => typeof v === "string" && v.includes("state_expected"))));
    // The version getWifiSwitch read (switchRow: wifi_state_version 4).
    expect(control).toEqual([expect.objectContaining({ switch_id: SWITCH, expected: 7, state_expected: 4 })]);
  });

  it("a key state that moved after checkSeals stops the store (nothing written, busy after retries)", async () => {
    // Every read says version 4 (checkSeals passes); the row is at 5 by the time the store runs.
    respondWithSwitch(switchRow());
    const flow = await import("@/lib/wifi-flow");
    const { WifiBusyError } = await import("@/lib/wifi-db");
    fake.stateVersion = 5;
    await expect(
      flow.runHomeOp(
        USER_A,
        "001788FFFE123456",
        { kind: "create", role: "backup", ssid: "Phone", seals: [{ mac: MAC, wifiPk: PK, sealed: SEALED }] },
        Date.now(),
        async () => "c9",
      ),
    ).rejects.toBeInstanceOf(WifiBusyError);
  });

  it("cancel, finish and remove carry no key-state guard", async () => {
    respondWithSwitch(switchRow());
    fake.respond = (text) =>
      /wifi_pk_status/.test(text) && /from switches/.test(text)
        ? [switchRow()]
        : /from switch_networks/.test(text)
          ? [{ switch_id: SWITCH, id: "c8", role: "secondary", next: false, ssid: "Up", sealed: null, has_sealed: false, sent_rev: 1, delivered_at: null, moved_at: null, reenter: false }]
          : [];
    const flow = await import("@/lib/wifi-flow");
    const out = await flow.runHomeOp(USER_A, "001788FFFE123456", { kind: "remove", role: "secondary" }, Date.now(), async () => "c9");
    expect(out).toMatchObject({ ok: true });
    const guard = captured.find((q) => q.tx !== null && /jsonb_to_recordset/.test(q.text) && /update switches s/.test(q.text));
    const control = JSON.parse(String(guard?.values.find((v) => typeof v === "string" && v.includes("state_expected"))));
    expect(control[0].state_expected).toBeNull();
  });

  it("a poll with an invalid net raises no conflict and writes nothing; a poll without net does", async () => {
    respondWithSwitch(switchRow());
    const flow = await import("@/lib/wifi-flow");
    const base = { apiKeyId: KEY, net: null, wifi: null, netError: null, firmwareOk: true, now: Date.now() };
    expect(await flow.wifiOnPoll(USER_A, MAC, "001788FFFE123456", { ...base, netPresent: true })).toBeNull();
    expect(captured.some((q) => /^\s*(with u as \(\s*)?update/i.test(q.text))).toBe(false);
    captured.length = 0;
    // The key-state write answers its row (writeKeyState's compare-and-set holds).
    fake.respond = (text) =>
      /wifi_pk_status/.test(text) && /from switches/.test(text)
        ? [switchRow()]
        : /update switches set/.test(text)
          ? [{ id: SWITCH }]
          : [];
    expect(await flow.wifiOnPoll(USER_A, MAC, "001788FFFE123456", { ...base, netPresent: false })).toBeNull();
    const write = captured.find((q) => /update switches set[\s\S]*wifi_conflict = /.test(q.text));
    expect(write?.values).toContain("firmware");
  });
});

describe("DELETE /api/switches/{mac}: one statement reads, deletes and revokes (TIN-1545, TIN-1547 item 2)", () => {
  function answer(result: Record<string, unknown>, after: Record<string, unknown> | null = null) {
    fake.respond = (text) =>
      /delete from switches/.test(text) ? [result] : /wifi_blocked_at is not null as blocked/.test(text) && after ? [after] : [];
  }

  it("the statement: seen, the guarded delete and the revoke in one, read from one snapshot", async () => {
    const { removeSwitch } = await import("@/lib/db");
    answer({ removed: 1, revoked: 1, seen: 1, blocked: false });
    expect(await removeSwitch(USER_A, MAC)).toEqual({ outcome: "removed", keyRevoked: true });
    const del = captured.find((q) => /delete from switches/.test(q.text));
    expect(del?.text).toMatch(/with seen as \(\s*select wifi_blocked_at is not null as blocked from switches\s*where user_id = \$1 and mac = \$2/);
    expect(del?.text).toMatch(/delete from switches\s*where user_id = \$\d+ and mac = \$\d+ and wifi_blocked_at is null/);
    expect(del?.text).toMatch(/update device_api_keys/);
    expect(del?.text).toMatch(/\(select count\(\*\) from seen\)/);
    // A removed row is never read again.
    expect(captured.filter((q) => /as blocked/.test(q.text))).toHaveLength(1);
  });

  it("not there when the statement started: 404 outcome, no second read", async () => {
    const { removeSwitch } = await import("@/lib/db");
    answer({ removed: 0, revoked: 0, seen: 0, blocked: false });
    expect(await removeSwitch(USER_A, MAC)).toEqual({ outcome: "not_found", keyRevoked: false });
    expect(captured).toHaveLength(1);
  });

  it("Blocked when the statement started, even if a Link unblocks it right after: blocked, never not_found", async () => {
    const { removeSwitch } = await import("@/lib/db");
    // The Link committed after the snapshot: a later read would say "not blocked", but none runs.
    answer({ removed: 0, revoked: 0, seen: 1, blocked: true }, { blocked: false });
    expect(await removeSwitch(USER_A, MAC)).toEqual({ outcome: "blocked", keyRevoked: false });
    expect(captured).toHaveLength(1);
  });

  it("a double submit: the other request deleted it first, so this one answers removed (no key revoked here)", async () => {
    const { removeSwitch } = await import("@/lib/db");
    answer({ removed: 0, revoked: 0, seen: 1, blocked: false }, null);
    expect(await removeSwitch(USER_A, MAC)).toEqual({ outcome: "removed", keyRevoked: false });
  });

  it("a Block that committed while the delete waited: blocked; a row there and not Blocked: busy", async () => {
    const { removeSwitch } = await import("@/lib/db");
    answer({ removed: 0, revoked: 0, seen: 1, blocked: false }, { blocked: true });
    expect(await removeSwitch(USER_A, MAC)).toEqual({ outcome: "blocked", keyRevoked: false });
    captured.length = 0;
    answer({ removed: 0, revoked: 0, seen: 1, blocked: false }, { blocked: false });
    expect(await removeSwitch(USER_A, MAC)).toEqual({ outcome: "busy", keyRevoked: false });
  });
});

describe("register and poll check the report again inside each step (TIN-1547 item 3)", () => {
  const LIST = [{ id: "u5", role: "primary" as const, next: false, ssid: "Stale" }];

  /** The first `n` key reads see the usable key; every later one sees `later`. */
  function keyReads(n: number, later: Record<string, unknown>) {
    let reads = 0;
    fake.respond = (text) => {
      if (/wifi_pk_status/.test(text) && /from switches/.test(text)) return [reads++ < n ? switchRow() : switchRow(later)];
      return [];
    };
  }

  it("a register's wifi_list write carries the key state it read (wifi_state_version)", async () => {
    respondWithSwitch(switchRow());
    const flow = await import("@/lib/wifi-flow");
    await flow.mergeRegisterWifiList(USER_A, MAC, KEY, LIST, Date.now());
    const guard = captured.find((q) => q.tx !== null && /jsonb_to_recordset/.test(q.text) && /update switches s/.test(q.text));
    const control = JSON.parse(String(guard?.values.find((v) => typeof v === "string" && v.includes("state_expected"))));
    expect(control).toEqual([expect.objectContaining({ switch_id: SWITCH, expected: 7, state_expected: 4 })]);
  });

  it("a pin, a Block or a conflict seen by the step: nothing written", async () => {
    const flow = await import("@/lib/wifi-flow");
    for (const later of [
      { wifi_pk_key_id: null }, // a Link pin cleared the pinned device key
      { wifi_blocked_at: "2026-12-08T12:00:00Z" },
      { wifi_conflict: "key" },
    ]) {
      captured.length = 0;
      keyReads(0, later);
      await flow.mergeRegisterWifiList(USER_A, MAC, KEY, LIST, Date.now());
      await flow.recordWifiListError(USER_A, MAC, KEY, "wifi_list must be an array", Date.now());
      expect(captured.some((q) => q.tx !== null), JSON.stringify(later)).toBe(false);
      expect(captured.some((q) => /switch_networks/.test(q.text)), JSON.stringify(later)).toBe(false);
    }
  });

  it("another device key of the account writes nothing either", async () => {
    respondWithSwitch(switchRow());
    const flow = await import("@/lib/wifi-flow");
    await flow.mergeRegisterWifiList(USER_A, MAC, OTHER_KEY, LIST, Date.now());
    expect(captured.some((q) => q.tx !== null)).toBe(false);
  });

  it("a key state that moved between the step's read and its write stops the write (CAS on wifi_state_version)", async () => {
    respondWithSwitch(switchRow());
    const flow = await import("@/lib/wifi-flow");
    const { WifiBusyError } = await import("@/lib/wifi-db");
    fake.stateVersion = 5;
    await expect(flow.mergeRegisterWifiList(USER_A, MAC, KEY, LIST, Date.now())).rejects.toBeInstanceOf(WifiBusyError);
  });

  it("a poll whose key is Blocked after the route's check: no report written, no networks", async () => {
    // The key event reads the usable key; the report and answer steps see it Blocked.
    keyReads(1, { wifi_blocked_at: "2026-12-08T12:00:00Z" });
    const flow = await import("@/lib/wifi-flow");
    const out = await flow.wifiOnPoll(USER_A, MAC, "001788FFFE123456", {
      apiKeyId: KEY,
      net: 2,
      wifi: "c9",
      netError: { kind: "list" },
      firmwareOk: true,
      now: Date.now(),
    });
    expect(out).toBeNull();
    expect(captured.some((q) => q.tx !== null)).toBe(false);
    expect(captured.some((q) => /switch_networks/.test(q.text))).toBe(false);
  });

  it("the poll's report write carries the key state it read", async () => {
    respondWithSwitch(switchRow());
    const flow = await import("@/lib/wifi-flow");
    await flow.wifiOnPoll(USER_A, MAC, "001788FFFE123456", {
      apiKeyId: KEY,
      net: 2,
      wifi: "u1",
      netError: null,
      firmwareOk: true,
      now: Date.now(),
    });
    const guard = captured.find((q) => q.tx !== null && /jsonb_to_recordset/.test(q.text) && /update switches s/.test(q.text));
    const control = JSON.parse(String(guard?.values.find((v) => typeof v === "string" && v.includes("state_expected"))));
    expect(control[0]).toMatchObject({ applied_rev: 2, state_expected: 4 });
  });
});

describe("the session cookie is SameSite=Lax, so a cross-site POST to Block or Dismiss carries no session (TIN-1545)", () => {
  it("better-auth's session cookie defaults to lax, and lib/better-auth.ts does not override it", async () => {
    const { getCookies } = await import("better-auth/cookies");
    const cookies = getCookies({ baseURL: "https://hue.example.org", advanced: { cookiePrefix: "hsw" } } as never);
    expect(String(cookies.sessionToken.attributes.sameSite).toLowerCase()).toBe("lax");
    const text = readFileSync(path.resolve(__dirname, "..", "lib/better-auth.ts"), "utf8");
    expect(text).not.toMatch(/sameSite|defaultCookieAttributes|cookies\s*:/i);
  });
});

describe("a poll reads the switch no more often than it must (TIN-2058)", () => {
  const POLL = { apiKeyId: KEY, net: 3, netPresent: true, wifi: "u1", netError: null, firmwareOk: true };
  const NET = { switch_id: SWITCH, id: "u1", role: "primary", next: false, ssid: "Casa", sealed: null, has_sealed: false, sent_rev: 3, delivered_at: "2026-12-20T10:00:00.123456+00:00", moved_at: null, reenter: false };
  const isSwitch = (text: string) => /wifi_pk_status/.test(text) && /from switches/.test(text);
  const isRows = (text: string) => /from switch_networks/.test(text);
  const count = (match: (text: string) => boolean) => captured.filter((q) => match(q.text)).length;

  async function seenSwitch() {
    respondWithSwitch(switchRow());
    const seen = await (await import("@/lib/wifi-db")).getWifiSwitch(USER_A, MAC);
    captured.length = 0;
    return seen;
  }

  it("nothing changed: one read of the switch and one of its networks, and no write", async () => {
    const seen = await seenSwitch();
    fake.respond = (text) => (isSwitch(text) ? [switchRow()] : isRows(text) ? [NET] : []);
    const flow = await import("@/lib/wifi-flow");
    expect(await flow.wifiOnPoll(USER_A, MAC, "001788FFFE123456", { ...POLL, now: Date.now(), seen })).toBeNull();
    expect([count(isSwitch), count(isRows), captured.length]).toEqual([1, 1, 2]); // so no write either
  });

  it("a Block, a conflict or a pin since the poll's first read: no networks and no write", async () => {
    const seen = await seenSwitch();
    const flow = await import("@/lib/wifi-flow");
    for (const later of [{ wifi_blocked_at: "2026-12-08T12:00:00Z" }, { wifi_conflict: "key" }, { wifi_pk_key_id: null }]) {
      captured.length = 0;
      fake.respond = (text) => (isSwitch(text) ? [switchRow(later)] : isRows(text) ? [NET] : []);
      // `net` 1 is behind the list's revision: it would be sent.
      expect(await flow.wifiOnPoll(USER_A, MAC, "001788FFFE123456", { ...POLL, net: 1, now: Date.now(), seen })).toBeNull();
      expect(captured.some((q) => q.tx !== null), JSON.stringify(later)).toBe(false);
    }
  });

  it("after a write the switch is read again before it is answered", async () => {
    const seen = await seenSwitch();
    const flow = await import("@/lib/wifi-flow");
    const answerWith = async (afterWrite: Record<string, unknown>) => {
      captured.length = 0;
      fake.respond = (text) =>
        isSwitch(text) ? [switchRow(captured.some((q) => q.tx !== null) ? afterWrite : {})] : isRows(text) ? [NET] : [];
      return flow.wifiOnPoll(USER_A, MAC, "001788FFFE123456", { ...POLL, net: 1, now: Date.now(), seen });
    };
    expect((await answerWith({}))?.items.map((item) => item.id)).toEqual(["u1"]);
    const write = captured.findIndex((q) => q.tx !== null);
    expect(write).toBeGreaterThan(-1);
    expect(captured.slice(write).some((q) => isSwitch(q.text) && q.tx === null)).toBe(true);
    expect(await answerWith({ wifi_blocked_at: "2026-12-08T12:00:00Z" })).toBeNull();
  });

  it("a conflict dismissed since the poll's first read: its one-time net_error is still stored", async () => {
    respondWithSwitch(switchRow({ wifi_conflict: "firmware", wifi_conflict_key_ids: [KEY], wifi_conflict_at: new Date().toISOString() }));
    const seen = await (await import("@/lib/wifi-db")).getWifiSwitch(USER_A, MAC);
    expect(seen?.key.conflict).toBe("firmware");
    captured.length = 0;
    fake.respond = (text) => (isSwitch(text) ? [switchRow({ net_rev: 4 })] : isRows(text) ? [NET] : []);
    const flow = await import("@/lib/wifi-flow");
    await flow.wifiOnPoll(USER_A, MAC, "001788FFFE123456", { ...POLL, netError: { kind: "list" }, now: Date.now(), seen });
    const guard = captured.find((q) => q.tx !== null && /jsonb_to_recordset/.test(q.text) && /update switches s/.test(q.text));
    const control = JSON.parse(String(guard?.values.find((v) => typeof v === "string" && v.includes("state_expected"))));
    expect(control).toEqual([expect.objectContaining({ applied_rev: 3, set_error: true, error: "list", bump: true })]);
  });

  it("a list that needs no write is sent on a fresh reading: a change since the report withholds it", async () => {
    const seen = await seenSwitch();
    const flow = await import("@/lib/wifi-flow");
    const behind = { net_rev: 4, net_applied_rev: 3 };
    const sent = { ...NET, sent_rev: 4 };
    const answerWith = async (later: Record<string, unknown>) => {
      let reads = 0;
      captured.length = 0;
      fake.respond = (text) =>
        isSwitch(text) ? [switchRow({ ...behind, ...(reads++ ? later : {}) })] : isRows(text) ? [sent] : [];
      return flow.wifiOnPoll(USER_A, MAC, "001788FFFE123456", { ...POLL, now: Date.now(), seen });
    };
    expect((await answerWith({}))?.items.map((item) => item.id)).toEqual(["u1"]);
    expect([count(isSwitch), captured.some((q) => q.tx !== null)]).toEqual([2, false]);
    for (const later of [{ wifi_pk_key_id: null }, { wifi_conflict: "key" }, { wifi_blocked_at: "2026-12-08T12:00:00Z" }]) {
      expect(await answerWith(later), JSON.stringify(later)).toBeNull();
    }
  });

  it("a key pinned since the poll's first read still raises the firmware conflict", async () => {
    respondWithSwitch(switchRow({ wifi_pk: null, wifi_pk_status: null, wifi_pk_key_id: null, wifi_pk_pending: PK, wifi_pk_pending_key_id: KEY }));
    const seen = await (await import("@/lib/wifi-db")).getWifiSwitch(USER_A, MAC);
    expect(seen?.key.wifiPk).toBeNull();
    captured.length = 0;
    fake.respond = (text) => (/^\s*update switches/.test(text) ? [{ id: SWITCH }] : isSwitch(text) ? [switchRow()] : []);
    const flow = await import("@/lib/wifi-flow");
    await flow.wifiOnPoll(USER_A, MAC, "001788FFFE123456", { ...POLL, net: 0, firmwareOk: false, now: Date.now(), seen });
    const write = captured.find((q) => /update switches/.test(q.text) && /wifi_conflict/.test(q.text));
    expect(write?.values).toContain("firmware");
  });
});
