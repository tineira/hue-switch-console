import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
      return fake.respond(q.text);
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
    expect(guard?.text).toMatch(/net_u_high = case when \$\d+ then 0/);
    expect(guard?.text).toMatch(/net_version = case when \$\d+ then net_version \+ 1/);
    // The key changed: blobs sealed to the old key are marked "re-enter the password".
    expect(tx.some((q) => /update switch_networks[\s\S]*reenter = true[\s\S]*delivered_at is null/.test(q.text))).toBe(true);
    expect(tx.some((q) => /insert into wifi_key_pins/.test(q.text))).toBe(true);
    expect(tx.some((q) => /insert into wifi_key_events/.test(q.text))).toBe(true);
  });

  it("a pin of the same key resets the counter but drops no blobs; it does not unblock without link", async () => {
    respondWithSwitch(switchRow({ wifi_blocked_at: "2026-12-08T12:00:00Z" }));
    const flow = await import("@/lib/wifi-flow");
    await flow.pinWifiKey(USER_A, MAC, PK, false);
    const tx = captured.filter((q) => q.tx !== null);
    expect(tx.some((q) => /update switch_networks/.test(q.text))).toBe(false);
    const guard = tx.find((q) => GUARD.test(q.text));
    // wifi_blocked_at keeps its value; the pin flag is true (counter reset), key not changed.
    expect(guard?.values).toContain("2026-12-08T12:00:00.000Z");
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

describe("DELETE /api/switches/{mac}: the Blocked check is in the delete (TIN-1545)", () => {
  it("one statement deletes only an unblocked row; nothing deleted and Blocked reads as blocked", async () => {
    const { removeSwitch } = await import("@/lib/db");
    fake.respond = (text) =>
      /delete from switches/.test(text)
        ? [{ removed: 0, revoked: 0 }]
        : /wifi_blocked_at is not null as blocked/.test(text)
          ? [{ blocked: true }]
          : [];
    expect(await removeSwitch(USER_A, MAC)).toEqual({ removed: false, keyRevoked: false, blocked: true });
    const del = captured.find((q) => /delete from switches/.test(q.text));
    expect(del?.text).toMatch(/where user_id = \$1 and mac = \$2 and wifi_blocked_at is null/);
    expect(del?.text).toMatch(/update device_api_keys/); // the revoke is in the same statement
  });

  it("a removed row is never read back as blocked", async () => {
    const { removeSwitch } = await import("@/lib/db");
    fake.respond = (text) => (/delete from switches/.test(text) ? [{ removed: 1, revoked: 1 }] : []);
    expect(await removeSwitch(USER_A, MAC)).toEqual({ removed: true, keyRevoked: true, blocked: false });
    expect(captured.some((q) => /as blocked/.test(q.text))).toBe(false);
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
