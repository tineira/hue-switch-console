// SQL around the home Wi-Fi rules in lib/wifi.ts (docs/device-api.md, § Home Wi-Fi networks).
// Every statement is scoped by user_id (+ the switch's id, MAC or Bridge). The Neon HTTP driver
// runs only non-interactive transactions, so every read-modify-write is a compare-and-set on a
// version column (wifi_state_version for the key, net_version for the list), retried on a miss.
// Nothing here logs a row: `sealed` must never reach a log.

import { sql } from "@/lib/sql";
import { jsonError } from "@/lib/http";
import { jsonRows } from "@/lib/json-rows";
import { currentAp, type CurrentAp } from "@/lib/wifi-ap";
import { wifiSignalOfRow, type WifiSignal } from "@/lib/wifi-signal";
import {
  EMPTY_KEY_STATE,
  type ConflictKind,
  type KeyState,
  type KeyStatus,
  type NetRow,
  type WifiItem,
  type WifiRole,
  isNetId,
  isWifiRole,
} from "@/lib/wifi";

export type WifiSwitch = {
  switchId: string;
  mac: string;
  label: string | null;
  product: string;
  firmware: string | null;
  bridgeid: string;
  key: KeyState;
  stateVersion: number;
  netRev: number;
  netAppliedRev: number | null;
  netInUse: string | null;
  netInUseSince: string | null;
  netWifiList: WifiItem[] | null;
  netError: string | null;
  netVersion: number;
  uHigh: number;
  /** The switch's latest Wi-Fi report (signal, drops, up time), or null when it never sent one. */
  wifiSignal: WifiSignal | null;
  /** It has reported its access points (contract #124), so it has details to show. */
  reportsAccessPoints: boolean;
};

type Row = Record<string, unknown>;

function iso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  const text = String(value);
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? text : new Date(ms).toISOString();
}

function str(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function uuidList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string") {
    // Postgres array text: {a,b}
    const inner = value.replace(/^\{|\}$/g, "");
    return inner ? inner.split(",").map((part) => part.replace(/"/g, "")) : [];
  }
  return [];
}

function asWifiList(value: unknown): WifiItem[] | null {
  let raw = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(raw)) return null;
  return raw.filter(
    (item): item is WifiItem =>
      item && isNetId(item.id) && isWifiRole(item.role) && typeof item.next === "boolean" && typeof item.ssid === "string",
  );
}

const STATUSES: KeyStatus[] = ["none", "pending", "trusted", "confirmed"];

function mapWifiSwitch(row: Row): WifiSwitch {
  const status = STATUSES.includes(row.wifi_pk_status as KeyStatus) ? (row.wifi_pk_status as KeyStatus) : "none";
  const conflict = row.wifi_conflict === "key" || row.wifi_conflict === "firmware" ? (row.wifi_conflict as ConflictKind) : null;
  return {
    switchId: String(row.id),
    mac: String(row.mac),
    label: str(row.label),
    product: String(row.product),
    firmware: str(row.firmware),
    bridgeid: String(row.bridgeid),
    key: {
      ...EMPTY_KEY_STATE,
      wifiPk: str(row.wifi_pk),
      status,
      keyId: str(row.wifi_pk_key_id),
      pendingPk: str(row.wifi_pk_pending),
      pendingKeyId: str(row.wifi_pk_pending_key_id),
      conflict,
      conflictKeyIds: uuidList(row.wifi_conflict_key_ids),
      conflictAt: iso(row.wifi_conflict_at),
      conflictCleanAt: iso(row.wifi_conflict_clean_at),
      blockedAt: iso(row.wifi_blocked_at),
      grandfathered: row.wifi_grandfathered === true,
      grandfatherKeyId: str(row.wifi_grandfather_key_id),
    },
    stateVersion: Number(row.wifi_state_version) || 0,
    netRev: Number(row.net_rev) || 0,
    netAppliedRev: row.net_applied_rev === null || row.net_applied_rev === undefined ? null : Number(row.net_applied_rev),
    netInUse: str(row.net_in_use),
    netInUseSince: iso(row.net_in_use_since),
    netWifiList: asWifiList(row.net_wifi_list),
    netError: str(row.net_error),
    netVersion: Number(row.net_version) || 0,
    uHigh: Number(row.net_u_high) || 0,
    wifiSignal: wifiSignalOfRow(row),
    reportsAccessPoints: Boolean(row.wifi_ap_seen_at),
  };
}

/** The switch's Wi-Fi state, for this account and MAC only. */
export async function getWifiSwitch(userId: string, mac: string): Promise<WifiSwitch | null> {
  const rows = await sql()`
    select row_to_json(r) as row from (
      select id, mac, label, product, firmware, bridgeid,
             wifi_pk, wifi_pk_status, wifi_pk_key_id, wifi_pk_pending, wifi_pk_pending_key_id,
             wifi_conflict, wifi_conflict_key_ids, wifi_conflict_at, wifi_conflict_clean_at,
             wifi_blocked_at, wifi_grandfathered, wifi_grandfather_key_id, wifi_state_version,
             net_rev, net_applied_rev, net_in_use, net_in_use_since, net_wifi_list, net_error,
             net_version, net_u_high, wifi_rssi, wifi_drops, wifi_reason, uptime_min, wifi_tx_power, wifi_tx_limit, wifi_seen_at,
             wifi_ap_seen_at
      from switches
      where user_id = ${userId} and mac = ${mac}
      limit 1
    ) r
  `;
  const row = jsonRows(rows)[0];
  return row ? mapWifiSwitch(row) : null;
}

/** Every switch of this account on this Bridge, with the access point it is on. */
export async function listWifiSwitchesOnBridge(
  userId: string,
  bridgeid: string,
): Promise<(WifiSwitch & { accessPoint: CurrentAp | null })[]> {
  const rows = await sql()`
    select id, mac, label, product, firmware, bridgeid,
           wifi_pk, wifi_pk_status, wifi_pk_key_id, wifi_pk_pending, wifi_pk_pending_key_id,
           wifi_conflict, wifi_conflict_key_ids, wifi_conflict_at, wifi_conflict_clean_at,
           wifi_blocked_at, wifi_grandfathered, wifi_grandfather_key_id, wifi_state_version,
           net_rev, net_applied_rev, net_in_use, net_in_use_since, net_wifi_list, net_error,
           net_version, net_u_high, wifi_rssi, wifi_drops, wifi_reason, uptime_min, wifi_tx_power, wifi_tx_limit, wifi_seen_at,
           wifi_ap,
           (select n.name from wifi_ap_names n
            where n.user_id = switches.user_id and n.bridgeid = switches.bridgeid and n.ap = switches.wifi_ap) as wifi_ap_name,
           wifi_ap_seen_at
    from switches
    where user_id = ${userId} and bridgeid = ${bridgeid}
    order by created_at
  `;
  return rows.map((raw) => {
    const row = raw as Row;
    const sw = mapWifiSwitch(row);
    const accessPoint = currentAp({
      ap: str(row.wifi_ap),
      name: str(row.wifi_ap_name),
      seenAt: iso(row.wifi_ap_seen_at),
      wifiSignal: sw.wifiSignal,
    });
    return { ...sw, accessPoint };
  });
}

export async function bridgeExists(userId: string, bridgeid: string): Promise<boolean> {
  const rows = await sql()`
    select 1 from bridges where user_id = ${userId} and bridgeid = ${bridgeid} limit 1
  `;
  return rows.length > 0;
}

function mapNetRow(row: Row, withSealed: boolean): NetRow & { switchId: string } {
  return {
    switchId: String(row.switch_id),
    id: String(row.id),
    role: row.role as WifiRole,
    next: row.next === true,
    ssid: String(row.ssid),
    sealed: withSealed ? str(row.sealed) : null,
    sentRev: row.sent_rev === null || row.sent_rev === undefined ? null : Number(row.sent_rev),
    deliveredAt: iso(row.delivered_at),
    movedAt: iso(row.moved_at),
    reenter: row.reenter === true,
  };
}

/**
 * The rows of these switches of this account. `withSealed` false (the default) never selects
 * the blob, only whether one is held; it is true only to build a poll answer or to rewrite rows.
 */
export async function listNetRows(
  userId: string,
  switchIds: string[],
  withSealed = false,
): Promise<Map<string, (NetRow & { hasSealed: boolean })[]>> {
  const out = new Map<string, (NetRow & { hasSealed: boolean })[]>();
  for (const id of switchIds) out.set(id, []);
  if (switchIds.length === 0) return out;
  const rows = withSealed
    ? jsonRows(await sql()`
        select row_to_json(r) as row from (
          select switch_id, id, role, next, ssid, sealed, sealed is not null as has_sealed,
                 sent_rev, delivered_at, moved_at, reenter
          from switch_networks
          where user_id = ${userId} and switch_id = any(${switchIds}::uuid[])
        ) r
      `)
    : await sql()`
        select switch_id, id, role, next, ssid, sealed is not null as has_sealed,
               sent_rev, delivered_at, moved_at, reenter
        from switch_networks
        where user_id = ${userId} and switch_id = any(${switchIds}::uuid[])
      `;
  for (const raw of rows) {
    const row = mapNetRow(raw as Row, withSealed);
    const { switchId, ...net } = row;
    out.get(switchId)?.push({ ...net, hasSealed: (raw as Row).has_sealed === true });
  }
  return out;
}

export async function getPin(userId: string, mac: string): Promise<string | null> {
  const rows = await sql()`
    select wifi_pk from wifi_key_pins where user_id = ${userId} and mac = ${mac} limit 1
  `;
  return rows[0] ? String((rows[0] as Row).wifi_pk) : null;
}

/** Compare-and-set of the key state. false: another request changed it first (re-read, retry). */
export async function writeKeyState(
  userId: string,
  switchId: string,
  expectedVersion: number,
  key: KeyState,
  options: { resetUHigh?: boolean } = {},
): Promise<boolean> {
  const rows = await sql()`
    update switches set
      wifi_pk = ${key.wifiPk},
      wifi_pk_status = ${key.status},
      wifi_pk_key_id = ${key.keyId}::uuid,
      wifi_pk_pending = ${key.pendingPk},
      wifi_pk_pending_key_id = ${key.pendingKeyId}::uuid,
      wifi_conflict = ${key.conflict},
      wifi_conflict_key_ids = ${key.conflictKeyIds}::uuid[],
      wifi_conflict_at = ${key.conflictAt}::timestamptz,
      wifi_conflict_clean_at = ${key.conflictCleanAt}::timestamptz,
      wifi_blocked_at = ${key.blockedAt}::timestamptz,
      wifi_grandfathered = ${key.grandfathered},
      net_u_high = case when ${options.resetUHigh === true} then 0 else net_u_high end,
      wifi_state_version = wifi_state_version + 1
    where id = ${switchId} and user_id = ${userId} and wifi_state_version = ${expectedVersion}
    returning id
  `;
  return rows.length > 0;
}

type Tag = (strings: TemplateStringsArray, ...values: unknown[]) => { text: string; values: unknown[] };

/**
 * The key-state write as its own guard (see writeNetworks). `pin`: a Setup pin also clears the
 * last `wifi_list` (kept for diagnostics; the old identity's list is never read) and moves
 * net_version (a list write that read before the pin must retry). `keyChanged` (a pin of another
 * key): the recorded u counter resets, since only `HUECLR` resets the board's counter and it also
 * erases the key; the list revision moves, since the old identity's rows are voided; and the
 * credential in use is forgotten until the board's next poll reports it again. A pin of
 * the same key keeps the counter, so a stale `wifi_list` can never bring back a dropped `u` row.
 */
function guardedKeyUpdate(
  tx: Tag,
  userId: string,
  switchId: string,
  expectedVersion: number,
  key: KeyState,
  options: { pin?: boolean; keyChanged?: boolean } = {},
) {
  const pin = options.pin === true;
  const keyChanged = options.keyChanged === true;
  return tx`
    with u as (
      update switches set
        wifi_pk = ${key.wifiPk},
        wifi_pk_status = ${key.status},
        wifi_pk_key_id = ${key.keyId}::uuid,
        wifi_pk_pending = ${key.pendingPk},
        wifi_pk_pending_key_id = ${key.pendingKeyId}::uuid,
        wifi_conflict = ${key.conflict},
        wifi_conflict_key_ids = ${key.conflictKeyIds}::uuid[],
        wifi_conflict_at = ${key.conflictAt}::timestamptz,
        wifi_conflict_clean_at = ${key.conflictCleanAt}::timestamptz,
        wifi_blocked_at = ${key.blockedAt}::timestamptz,
        wifi_grandfathered = ${key.grandfathered},
        wifi_state_version = wifi_state_version + 1,
        net_u_high = case when ${pin && keyChanged} then 0 else net_u_high end,
        net_version = case when ${pin} then net_version + 1 else net_version end,
        net_wifi_list = case when ${pin} then null else net_wifi_list end,
        net_in_use = case when ${pin && keyChanged} then null else net_in_use end,
        net_in_use_since = case when ${pin && keyChanged} then null else net_in_use_since end,
        net_rev = case when ${keyChanged} then net_rev + 1 else net_rev end
      where id = ${switchId} and user_id = ${userId} and wifi_state_version = ${expectedVersion}
      returning 1
    )
    select 1 / (case when (select count(*) from u) = 1 then 1 else 0 end) as ok
  `;
}

function auditInsert(
  tx: Tag,
  input: { userId: string; mac: string; action: "pin" | "block" | "dismiss"; wifiPk?: string | null; details?: Record<string, unknown> },
) {
  return tx`
    insert into wifi_key_events (user_id, mac, action, wifi_pk, details)
    values (${input.userId}, ${input.mac}, ${input.action}, ${input.wifiPk ?? null},
            ${input.details ? JSON.stringify(input.details) : null}::jsonb)
  `;
}

function isCasMiss(err: unknown): boolean {
  return (err as { code?: string })?.code === CAS_MISS;
}

/**
 * Setup's pin, all or nothing: the pin row, the audit row and, when the switch row exists, its
 * key state (guarded). A pin of a different key also voids the old identity (invariant I5): the
 * switch's `u` rows are deleted (the next register creates them fresh), the u counter resets, and
 * every console row is marked "re-enter the password" (no blob, not sent, not delivered, not
 * moved): a board that ran `HUECLR` holds none of them (a Simple 0.9.0 that replaced a key it could
 * not read still does; it gets them again when the owner re-enters them). false: the key state moved under us
 * (re-read, retry).
 */
export async function writePin(input: {
  userId: string;
  mac: string;
  wifiPk: string;
  link: boolean;
  sw: { switchId: string; stateVersion: number; key: KeyState; keyChanged: boolean } | null;
}): Promise<boolean> {
  const { userId, mac, wifiPk } = input;
  try {
    await sql().transaction((tx) => {
      const queries = [];
      if (input.sw) {
        queries.push(
          guardedKeyUpdate(tx, userId, input.sw.switchId, input.sw.stateVersion, input.sw.key, {
            pin: true,
            keyChanged: input.sw.keyChanged,
          }),
        );
        if (input.sw.keyChanged) {
          queries.push(tx`
            delete from switch_networks
            where user_id = ${userId} and switch_id = ${input.sw.switchId} and id like 'u%'
          `);
          queries.push(tx`
            update switch_networks
            set sealed = null, reenter = true, sent_rev = null, delivered_at = null, moved_at = null
            where user_id = ${userId} and switch_id = ${input.sw.switchId}
              and id not like 'u%' and not reenter
          `);
        }
      }
      queries.push(tx`
        insert into wifi_key_pins (user_id, mac, wifi_pk, pinned_at)
        values (${userId}, ${mac}, ${wifiPk}, now())
        on conflict (user_id, mac) do update set wifi_pk = excluded.wifi_pk, pinned_at = now()
      `);
      queries.push(auditInsert(tx, { userId, mac, action: "pin", wifiPk, details: { link: input.link } }));
      return queries;
    });
    return true;
  } catch (err) {
    if (isCasMiss(err)) return false;
    throw err;
  }
}

/**
 * Block, all or nothing: the Blocked key state (guarded), the revocation of every recorded
 * device key of this account, and the audit row. A failure leaves nothing done, so a retry
 * reads the same recorded keys and revokes them. Returns the ids this call revoked, or false.
 */
export async function writeBlock(input: {
  userId: string;
  mac: string;
  switchId: string;
  stateVersion: number;
  key: KeyState;
  keyIds: string[];
  switches: string[];
}): Promise<string[] | false> {
  const { userId } = input;
  try {
    const results = await sql().transaction((tx) => [
      guardedKeyUpdate(tx, userId, input.switchId, input.stateVersion, input.key),
      tx`
        update device_api_keys set revoked_at = now()
        where user_id = ${userId} and id = any(${input.keyIds}::uuid[]) and revoked_at is null
        returning id
      `,
      auditInsert(tx, {
        userId,
        mac: input.mac,
        action: "block",
        details: { revoked_key_ids: input.keyIds, switches: input.switches },
      }),
    ]);
    return (results[1] ?? []).map((row) => String((row as Row).id));
  } catch (err) {
    if (isCasMiss(err)) return false;
    throw err;
  }
}

/** Dismiss with its audit row, all or nothing. */
export async function writeDismiss(input: {
  userId: string;
  mac: string;
  switchId: string;
  stateVersion: number;
  key: KeyState;
}): Promise<boolean> {
  try {
    await sql().transaction((tx) => [
      guardedKeyUpdate(tx, input.userId, input.switchId, input.stateVersion, input.key),
      auditInsert(tx, { userId: input.userId, mac: input.mac, action: "dismiss" }),
    ]);
    return true;
  } catch (err) {
    if (isCasMiss(err)) return false;
    throw err;
  }
}

export type NetChange = {
  switchId: string;
  expectedVersion: number;
  /**
   * Also require the key state to be at this wifi_state_version: the one the seals were checked
   * against (checkSeals). A conflict, a pending key or a Block raised since then stops the write.
   */
  expectedStateVersion?: number;
  /** The switch's whole row set after the change; undefined keeps the rows as they are. */
  rows?: NetRow[];
  /** The list the switch gets changed: bump its revision. */
  bump?: boolean;
  /** Serve at least this revision (a switch reported a greater one). */
  past?: number | null;
  appliedRev?: number | null;
  inUse?: string | null;
  wifiList?: WifiItem[] | null;
  uHigh?: number | null;
  error?: string | null;
};

const CAS_MISS = "22012"; // division_by_zero: the guard below

/**
 * Compare-and-set of one or more switches' lists, all or nothing: every switch must still be at
 * its expected net_version (and wifi_state_version, when given), or nothing is written and false
 * is returned.
 */
export async function writeNetworks(userId: string, changes: NetChange[]): Promise<boolean> {
  if (changes.length === 0) return true;
  const control = changes.map((c) => ({
    switch_id: c.switchId,
    expected: c.expectedVersion,
    state_expected: c.expectedStateVersion ?? null,
    bump: c.bump === true,
    past: c.past ?? null,
    set_applied: c.appliedRev !== undefined,
    applied_rev: c.appliedRev ?? null,
    set_in_use: c.inUse !== undefined,
    in_use: c.inUse ?? null,
    set_list: c.wifiList !== undefined,
    wifi_list: c.wifiList ?? null,
    u_high: c.uHigh ?? null,
    set_error: c.error !== undefined,
    error: c.error ?? null,
  }));
  const replaced = changes.filter((c) => c.rows !== undefined).map((c) => c.switchId);
  const rows = changes.flatMap((c) =>
    (c.rows ?? []).map((r) => ({
      switch_id: c.switchId,
      id: r.id,
      role: r.role,
      next: r.next,
      ssid: r.ssid,
      sealed: r.sealed,
      sent_rev: r.sentRev,
      delivered_at: r.deliveredAt,
      moved_at: r.movedAt,
      reenter: r.reenter,
    })),
  );
  const controlJson = JSON.stringify(control);
  const rowsJson = JSON.stringify(rows);
  try {
    await sql().transaction((tx) => [
      // The update is its own guard: unless it moved every switch from its expected version,
      // the division by zero aborts the transaction, so the delete and insert never run.
      tx`
        with u as (
          update switches s set
            net_version = s.net_version + 1,
            net_rev = case
              when c.bump then greatest(s.net_rev + 1, coalesce(c.past, 0))
              when c.past is not null then greatest(s.net_rev, c.past)
              else s.net_rev
            end,
            net_applied_rev = case when c.set_applied then c.applied_rev else s.net_applied_rev end,
            net_in_use_since = case
              when c.set_in_use and c.in_use is distinct from s.net_in_use then now()
              else s.net_in_use_since
            end,
            net_in_use = case when c.set_in_use then c.in_use else s.net_in_use end,
            net_wifi_list = case when c.set_list then c.wifi_list else s.net_wifi_list end,
            net_u_high = greatest(s.net_u_high, coalesce(c.u_high, 0)),
            net_error = case when c.set_error then c.error else s.net_error end,
            net_error_at = case when c.set_error then now() else s.net_error_at end
          from jsonb_to_recordset(${controlJson}::jsonb) as c(
            switch_id uuid, expected integer, state_expected integer, bump boolean, past integer,
            set_applied boolean, applied_rev integer, set_in_use boolean, in_use text,
            set_list boolean, wifi_list jsonb, u_high integer, set_error boolean, error text
          )
          where s.id = c.switch_id and s.user_id = ${userId} and s.net_version = c.expected
            and (c.state_expected is null or s.wifi_state_version = c.state_expected)
          returning s.id
        )
        select 1 / (case when (select count(*) from u) = ${changes.length} then 1 else 0 end) as ok
      `,
      tx`
        delete from switch_networks
        where user_id = ${userId} and switch_id = any(${replaced}::uuid[])
      `,
      tx`
        insert into switch_networks (
          user_id, switch_id, id, role, next, ssid, sealed, sent_rev, delivered_at, moved_at, reenter
        )
        select ${userId}, r.switch_id, r.id, r.role, r.next, r.ssid, r.sealed, r.sent_rev,
               r.delivered_at, r.moved_at, r.reenter
        from jsonb_to_recordset(${rowsJson}::jsonb) as r(
          switch_id uuid, id text, role text, next boolean, ssid text, sealed text,
          sent_rev integer, delivered_at timestamptz, moved_at timestamptz, reenter boolean
        )
        where exists (select 1 from switches s where s.id = r.switch_id and s.user_id = ${userId})
      `,
    ]);
    return true;
  } catch (err) {
    if ((err as { code?: string })?.code === CAS_MISS) return false;
    throw err;
  }
}

/** A console network id: "c" + base 36 of a sequence; never starts with `u`, never reused. */
export async function nextNetworkId(): Promise<string> {
  const rows = await sql()`select nextval('wifi_network_seq') as n`;
  return `c${Number((rows[0] as Row).n).toString(36)}`;
}

/** Every switch of this account that last used one of these device keys. */
export async function switchesOnKeys(
  userId: string,
  keyIds: string[],
): Promise<{ mac: string; label: string | null }[]> {
  if (keyIds.length === 0) return [];
  const rows = await sql()`
    select mac, label from switches
    where user_id = ${userId} and api_key_id = any(${keyIds}::uuid[])
    order by mac
  `;
  return rows.map((row) => ({ mac: String((row as Row).mac), label: str((row as Row).label) }));
}

/** The Wi-Fi networks page is open: that Bridge's switches poll fast (same window as sync). */
export async function markBridgeSwitchesEditing(userId: string, bridgeid: string, minutes: number) {
  await sql()`
    update switches
    set editing_until = now() + make_interval(mins => ${minutes})
    where user_id = ${userId} and bridgeid = ${bridgeid}
  `;
}

export class WifiBusyError extends Error {
  constructor() {
    super("wifi state changed during the request");
  }
}

/** Runs a read-compute-write step until its compare-and-set holds (at most 4 tries). */
export async function withRetry<T>(step: () => Promise<T | false>): Promise<T> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const result = await step();
    if (result !== false) return result;
  }
  throw new WifiBusyError();
}

/**
 * The error answer for routes that touch Wi-Fi rows. It logs the error's code and name only:
 * a Postgres error's detail can quote a failing row, and a row may hold `sealed`. A store error
 * is never read as "revoked" or "blocked": 503 when busy, else 500 database_error.
 */
export function wifiDatabaseError(err: unknown) {
  if (err instanceof WifiBusyError) return jsonError(503, "busy");
  logWifiError(err);
  return jsonError(500, "database_error");
}

/** Logs a Wi-Fi store error by code and name only (never a row, never a detail). */
export function logWifiError(err: unknown) {
  const e = (err ?? {}) as { code?: unknown; constraint?: unknown; table?: unknown; name?: unknown };
  console.error("wifi database error", {
    code: typeof e.code === "string" ? e.code : undefined,
    constraint: typeof e.constraint === "string" ? e.constraint : undefined,
    table: typeof e.table === "string" ? e.table : undefined,
    name: typeof e.name === "string" ? e.name : undefined,
  });
}
