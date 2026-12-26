// The home Wi-Fi steps a request runs: read, apply a pure rule from lib/wifi.ts, compare-and-set
// through lib/wifi-db.ts, retry on a miss. Every step is scoped by the caller's user_id.

import {
  addNetwork,
  addSeals,
  applyKeyEvent,
  applyNetError,
  blockKey,
  blockKeyIds,
  cancelChange,
  changeDone,
  dismissConflict,
  canDismiss,
  finishChange,
  homeView,
  keyStateEqual,
  keyUsable,
  listKey,
  markSent,
  mergeWifiList,
  netErrorText,
  pinKey,
  pollList,
  promote,
  recordReport,
  removeRole,
  reportCounts,
  servedNetRev,
  settleKeyState,
  shouldSendNetworks,
  type HomeResult,
  type HomeSwitch,
  type KeyState,
  type NetError,
  type NetRow,
  type PollItem,
  type WifiItem,
  type WifiRole,
} from "@/lib/wifi";
import {
  getPin,
  getWifiSwitch,
  listNetRows,
  listWifiSwitchesOnBridge,
  switchesOnKeys,
  withRetry,
  writeBlock,
  writeDismiss,
  writeKeyState,
  writeNetworks,
  writePin,
  type NetChange,
  type WifiSwitch,
} from "@/lib/wifi-db";

function stripFlags(rows: (NetRow & { hasSealed?: boolean })[]): NetRow[] {
  return rows.map(({ id, role, next, ssid, sealed, sentRev, deliveredAt, movedAt, reenter }) => ({
    id,
    role,
    next,
    ssid,
    sealed,
    sentRev,
    deliveredAt,
    movedAt,
    reenter,
  }));
}

function rowsEqual(a: NetRow[], b: NetRow[]): boolean {
  const key = (rows: NetRow[]) => JSON.stringify([...rows].sort((x, y) => x.id.localeCompare(y.id)));
  return key(a) === key(b);
}

// ---------------------------------------------------------------- the switch's key

/** Applies a register or poll to the key state; returns the state after it. */
export async function applyDeviceKeyEvent(
  userId: string,
  mac: string,
  event:
    | { kind: "register"; apiKeyId: string; wifiPk: string | null; firmwareOk: boolean | null; now: number }
    | { kind: "poll"; apiKeyId: string; hasNet: boolean; firmwareOk: boolean | null; now: number },
  /** The switch as this request already read it, for the first try. A write is guarded by its version. */
  seen: WifiSwitch | null = null,
): Promise<KeyState | null> {
  let read = seen;
  return withRetry(async () => {
    const sw = read ?? (await getWifiSwitch(userId, mac));
    read = null;
    if (!sw) return null;
    const pin = event.kind === "register" && event.wifiPk && !sw.key.wifiPk ? await getPin(userId, mac) : null;
    const next = applyKeyEvent(sw.key, event.kind === "register" ? { ...event, pin } : event);
    if (keyStateEqual(next, sw.key)) return next;
    return (await writeKeyState(userId, sw.switchId, sw.stateVersion, next)) ? next : false;
  });
}

/**
 * Setup's pin (exit a), in one transaction with its audit row. Works without a switch row.
 * A pin of a different key (usually after `HUECLR`, which erases the board's networks and its key;
 * Simple 0.9.0 can also replace a key it could not read, keeping its networks) voids
 * the old identity: its `u` rows go, every console row is marked "re-enter the password", and the
 * recorded u counter resets. A pin of the same key (Detect) changes no row and keeps the counter.
 * Only `link` (Setup's Link to console) ends a Block.
 *
 * Detect keeps the pinned device key (`keyId`) when the key is the same, so it does not repair a
 * `keyId` that points at a device key rotated outside Setup; Link to console does (it clears
 * `keyId`, and the next register with the pinned key sets it).
 */
export async function pinWifiKey(userId: string, mac: string, wifiPk: string, link: boolean): Promise<void> {
  await withRetry(async () => {
    const sw = await getWifiSwitch(userId, mac);
    return writePin({
      userId,
      mac,
      wifiPk,
      link,
      sw: sw
        ? {
            switchId: sw.switchId,
            stateVersion: sw.stateVersion,
            key: pinKey(sw.key, wifiPk, link),
            keyChanged: sw.key.wifiPk !== wifiPk,
          }
        : null,
    });
  });
}

export type BlockOutcome =
  | { ok: true; revokedKeyIds: string[]; switches: { mac: string; label: string | null }[] }
  | { ok: false; error: "not_found" | "nothing_to_block" };

/**
 * Block (exit b): the Blocked state, the revocation of every recorded device key and the audit
 * row commit together; a failed attempt leaves the recorded keys in place for a retry.
 */
export async function blockSwitch(userId: string, mac: string, now: number): Promise<BlockOutcome> {
  return withRetry(async () => {
    const sw = await getWifiSwitch(userId, mac);
    if (!sw) return { ok: false as const, error: "not_found" as const };
    const keyIds = blockKeyIds(sw.key);
    if (keyIds.length === 0) return { ok: false as const, error: "nothing_to_block" as const };
    const switches = await switchesOnKeys(userId, keyIds);
    const revoked = await writeBlock({
      userId,
      mac,
      switchId: sw.switchId,
      stateVersion: sw.stateVersion,
      key: blockKey(sw.key, now),
      keyIds,
      switches: switches.map((item) => item.mac),
    });
    if (revoked === false) return false;
    return { ok: true as const, revokedKeyIds: keyIds, switches };
  });
}

/** Dismiss (exit d), with its audit row. */
export async function dismissWifiConflict(
  userId: string,
  mac: string,
): Promise<"ok" | "not_found" | "not_dismissable"> {
  return withRetry(async () => {
    const sw = await getWifiSwitch(userId, mac);
    if (!sw) return "not_found" as const;
    if (!canDismiss(sw.key)) return "not_dismissable" as const;
    const ok = await writeDismiss({
      userId,
      mac,
      switchId: sw.switchId,
      stateVersion: sw.stateVersion,
      key: dismissConflict(sw.key),
    });
    return ok ? ("ok" as const) : false;
  });
}

// ---------------------------------------------------------------- register: wifi_list

/**
 * Register's `wifi_list`, from device key `keyId`. The report check runs again inside each try,
 * on the state the write is guarded by: a pin, a Block or a conflict that lands after the route's
 * check (and a retry after it) writes nothing.
 */
export async function mergeRegisterWifiList(
  userId: string,
  mac: string,
  keyId: string,
  list: WifiItem[],
  now: number,
) {
  await withRetry(async () => {
    const sw = await getWifiSwitch(userId, mac);
    if (!sw) return true;
    if (!reportCounts(sw.key, keyId, now)) return true;
    const rows = stripFlags((await listNetRows(userId, [sw.switchId], true)).get(sw.switchId) ?? []);
    const merged = mergeWifiList(rows, sw.uHigh, list, now);
    const changed = !rowsEqual(rows, merged.rows);
    const change: NetChange = {
      switchId: sw.switchId,
      expectedVersion: sw.netVersion,
      expectedStateVersion: sw.stateVersion,
      wifiList: list,
      uHigh: merged.uHigh,
      ...(changed ? { rows: merged.rows, bump: merged.bump || listKey(rows) !== listKey(merged.rows) } : {}),
    };
    return writeNetworks(userId, [change]);
  });
}

/** A malformed `wifi_pk` or `wifi_list` on register, recorded like mergeRegisterWifiList. */
export async function recordWifiListError(userId: string, mac: string, keyId: string, message: string, now: number) {
  await withRetry(async () => {
    const sw = await getWifiSwitch(userId, mac);
    if (!sw) return true;
    if (!reportCounts(sw.key, keyId, now)) return true;
    return writeNetworks(userId, [
      {
        switchId: sw.switchId,
        expectedVersion: sw.netVersion,
        expectedStateVersion: sw.stateVersion,
        error: `wifi_list: ${message}`.slice(0, 120),
      },
    ]);
  });
}

// ---------------------------------------------------------------- poll

function homeOf(switches: WifiSwitch[], rows: Map<string, NetRow[]>): HomeSwitch[] {
  return switches.map((sw) => ({
    switchId: sw.switchId,
    mac: sw.mac,
    netInUse: sw.netInUse,
    rows: rows.get(sw.switchId) ?? [],
  }));
}

async function loadHomeRows(userId: string, bridgeid: string) {
  const switches = await listWifiSwitchesOnBridge(userId, bridgeid);
  const raw = await listNetRows(userId, switches.map((sw) => sw.switchId), true);
  const rows = new Map([...raw].map(([id, list]) => [id, stripFlags(list)]));
  return { switches, rows };
}

/** Writes a home-level result: only the switches whose rows changed; a changed list bumps. */
function homeChanges(switches: WifiSwitch[], before: Map<string, NetRow[]>, after: Map<string, NetRow[]>): NetChange[] {
  const changes: NetChange[] = [];
  for (const sw of switches) {
    const old = before.get(sw.switchId) ?? [];
    const next = after.get(sw.switchId) ?? old;
    if (rowsEqual(old, next)) continue;
    changes.push({
      switchId: sw.switchId,
      expectedVersion: sw.netVersion,
      rows: next,
      bump: listKey(old) !== listKey(next),
    });
  }
  return changes;
}

/** Promote change `id` for the home once every switch that received it moved (invariant 6). */
export async function promoteIfDone(userId: string, bridgeid: string, id: string): Promise<boolean> {
  return withRetry(async () => {
    const { switches, rows } = await loadHomeRows(userId, bridgeid);
    const home = homeOf(switches, rows);
    if (!changeDone(home, id)) return true;
    const changes = homeChanges(switches, rows, promote(home, id));
    return writeNetworks(userId, changes);
  });
}

export type PollWifi = {
  apiKeyId: string;
  /** null when absent or invalid; see netPresent. */
  net: number | null;
  /** The poll carried `net`, valid or not. Only a poll without it is a conflict signal. */
  netPresent?: boolean;
  wifi: string | null;
  netError: NetError | null;
  firmwareOk: boolean | null;
  now: number;
  /** The switch as the poll already read it. */
  seen?: WifiSwitch | null;
};

/**
 * Everything a poll does for home Wi-Fi: the key's conflict signals, the switch's report (net,
 * wifi, net_error), promotion, and the `networks` answer (null when none is sent).
 */
export async function wifiOnPoll(
  userId: string,
  mac: string,
  bridgeid: string,
  input: PollWifi,
): Promise<{ rev: number; items: PollItem[] } | null> {
  // The poll's own reading saves one here only when this report counts on it: every later step reads
  // again. One on which it doesn't count may be out of date (Setup pinned the key or the owner
  // dismissed a conflict since), and a `net_error`, which a switch reports once, would be lost.
  const seen = input.seen && reportCounts(input.seen.key, input.apiKeyId, input.now) ? input.seen : null;
  const key = await applyDeviceKeyEvent(userId, mac, {
    kind: "poll",
    apiKeyId: input.apiKeyId,
    hasNet: input.net !== null || input.netPresent === true,
    firmwareOk: input.firmwareOk,
    now: input.now,
  }, seen);
  if (input.net === null) return null;
  // Only the switch's pinned device key, with a usable key, reports `net`, `wifi` and
  // `net_error` and gets `networks`; another key of the account changes nothing here.
  if (!reportCounts(key, input.apiKeyId, input.now)) return null;
  const net = input.net;

  // The report. The report check runs again on the state the write is guarded by.
  type Reading = { sw: WifiSwitch; rows: NetRow[] };
  const movedTo = await withRetry<{ next: string | null; unchanged?: Reading }>(async () => {
    const sw = await getWifiSwitch(userId, mac);
    if (!sw) return { next: null as string | null };
    if (!reportCounts(sw.key, input.apiKeyId, input.now)) return { next: null as string | null };
    const rows = stripFlags((await listNetRows(userId, [sw.switchId], true)).get(sw.switchId) ?? []);
    let after = input.netError ? applyNetError(rows, input.netError) : rows;
    after = recordReport(after, { net, wifi: input.wifi, now: input.now });
    const nextRow = input.wifi ? rows.find((r) => r.id === input.wifi && r.next && !r.reenter) : undefined;
    const rowsChanged = !rowsEqual(rows, after);
    const inUseChanged = input.wifi !== null && input.wifi !== sw.netInUse;
    if (!rowsChanged && !inUseChanged && sw.netAppliedRev === net && !input.netError) {
      return { next: nextRow ? nextRow.id : null, unchanged: { sw, rows } };
    }
    const ok = await writeNetworks(userId, [
      {
        switchId: sw.switchId,
        expectedVersion: sw.netVersion,
        expectedStateVersion: sw.stateVersion,
        appliedRev: net,
        ...(input.wifi !== null ? { inUse: input.wifi } : {}),
        ...(input.netError ? { error: netErrorText(input.netError) } : {}),
        ...(rowsChanged ? { rows: after } : {}),
        // A failed list is never tried again at the same revision: always bump on one.
        bump:
          listKey(rows) !== listKey(after) ||
          Boolean(input.netError && input.netError.kind !== "unknown"),
      },
    ]);
    return ok ? { next: nextRow ? nextRow.id : null } : false;
  });
  if (movedTo.next) await promoteIfDone(userId, bridgeid, movedTo.next);

  // Nothing changed and no list is due: the report's reading answers. A list goes out only on the
  // fresh reading below, so a Block, a conflict or a new pin since the report still withholds it.
  if (movedTo.unchanged && !movedTo.next) {
    const { sw, rows } = movedTo.unchanged;
    const due = shouldSendNetworks({
      net,
      netRev: servedNetRev(net, sw.netRev),
      usable: keyUsable(settleKeyState(sw.key, input.now)),
      hasList: pollList(rows) !== null,
    });
    if (!due) return null;
  }

  // The answer.
  return withRetry(async () => {
    const sw = await getWifiSwitch(userId, mac);
    if (!sw) return null;
    if (!reportCounts(sw.key, input.apiKeyId, input.now)) return null;
    const key = settleKeyState(sw.key, input.now);
    const rows = stripFlags((await listNetRows(userId, [sw.switchId], true)).get(sw.switchId) ?? []);
    const list = pollList(rows);
    const served = servedNetRev(net, sw.netRev);
    if (!shouldSendNetworks({ net, netRev: served, usable: keyUsable(key), hasList: list !== null })) return null;
    const marked = markSent(rows, served);
    if (served !== sw.netRev || !rowsEqual(rows, marked)) {
      const ok = await writeNetworks(userId, [
        {
          switchId: sw.switchId,
          expectedVersion: sw.netVersion,
          expectedStateVersion: sw.stateVersion,
          rows: marked,
          ...(served !== sw.netRev ? { past: served } : {}),
        },
      ]);
      if (!ok) return false;
    }
    return { rev: served, items: pollList(marked) ?? [] };
  });
}

// ---------------------------------------------------------------- the owner's operations

export type SealInput = { mac: string; wifiPk: string; sealed: string };

export type HomeOp =
  | { kind: "create"; role: WifiRole; ssid: string; seals: SealInput[] }
  | { kind: "replace"; ssid: string; seals: SealInput[] }
  | { kind: "seals"; id: string; seals: SealInput[] }
  | { kind: "cancel"; role: WifiRole }
  | { kind: "finish"; role: WifiRole }
  | { kind: "remove"; role: WifiRole };

export type HomeOpOutcome =
  | { ok: true; skipped?: string[]; inUse?: string[]; promoted?: string[]; notMoved?: string[] }
  | { ok: false; error: string; switches?: string[]; status: number };

/**
 * Seals checked against fresh state: every mac a switch of this account on this Bridge, its key
 * usable and the one the browser sealed to. Returns the blobs by switch id, or the error.
 */
export function checkSeals(
  switches: WifiSwitch[],
  seals: SealInput[],
  now: number,
): { ok: true; byId: Map<string, string>; skipped: string[] } | { ok: false; error: string; status: number; switches?: string[] } {
  const byMac = new Map(switches.map((sw) => [sw.mac, sw]));
  const byId = new Map<string, string>();
  const changed: string[] = [];
  for (const seal of seals) {
    const sw = byMac.get(seal.mac);
    if (!sw) return { ok: false, error: "not_found", status: 404, switches: [seal.mac] };
    const key = settleKeyState(sw.key, now);
    if (!keyUsable(key) || key.wifiPk !== seal.wifiPk) {
      changed.push(seal.mac);
      continue;
    }
    byId.set(sw.switchId, seal.sealed);
  }
  if (changed.length > 0) return { ok: false, error: "key_changed", status: 409, switches: changed };
  const skipped = switches.filter((sw) => !byId.has(sw.switchId)).map((sw) => sw.mac);
  return { ok: true, byId, skipped };
}

const HOME_STATUS: Record<string, number> = {
  no_change: 409,
  change_in_use: 409,
  change_pending: 409,
  use_replace: 409,
  use_change: 409,
  primary_required: 409,
  network_in_use: 409,
  no_network: 404,
};

export async function runHomeOp(
  userId: string,
  bridgeid: string,
  op: HomeOp,
  now: number,
  newId: () => Promise<string>,
): Promise<HomeOpOutcome> {
  // One id per created network, taken once, outside the retry loop.
  const createdId = op.kind === "create" || op.kind === "replace" ? await newId() : null;
  return withRetry(async () => {
    const { switches, rows } = await loadHomeRows(userId, bridgeid);
    const home = homeOf(switches, rows);
    let result: HomeResult & { skipped?: string[]; inUse?: string[] };
    let skipped: string[] | undefined;
    // The key state each sealed switch was checked at: the store requires it unchanged.
    const checkedState = new Map<string, number>();
    if (op.kind === "create" || op.kind === "replace" || op.kind === "seals") {
      const checked = checkSeals(switches, op.seals, now);
      if (!checked.ok) return { ok: false, error: checked.error, status: checked.status, switches: checked.switches };
      skipped = checked.skipped;
      for (const sw of switches) if (checked.byId.has(sw.switchId)) checkedState.set(sw.switchId, sw.stateVersion);
      if (op.kind === "seals") {
        result = addSeals(home, op.id, checked.byId);
        if (result.ok) skipped = [...new Set([...(skipped ?? []), ...(result.skipped ?? [])])];
      } else {
        result = addNetwork(home, {
          mode: op.kind,
          id: createdId as string,
          role: op.kind === "create" ? op.role : "backup",
          ssid: op.ssid,
          seals: checked.byId,
        });
      }
    } else if (op.kind === "cancel") {
      result = cancelChange(home, op.role);
    } else if (op.kind === "finish") {
      result = finishChange(home, op.role);
    } else {
      result = removeRole(home, op.role);
    }
    if (!result.ok) {
      return { ok: false, error: result.error, status: HOME_STATUS[result.error] ?? 409, switches: result.switches };
    }
    const changes = homeChanges(switches, rows, result.rows).map((change) =>
      checkedState.has(change.switchId)
        ? { ...change, expectedStateVersion: checkedState.get(change.switchId) }
        : change,
    );
    if (!(await writeNetworks(userId, changes))) return false;
    return {
      ok: true,
      skipped,
      ...(op.kind === "seals" ? { inUse: result.inUse ?? [] } : {}),
      promoted: result.promoted,
      notMoved: result.notMoved,
    };
  });
}

/** The GET body: never a blob. */
export async function loadHomeView(userId: string, bridgeid: string, now: number) {
  const switches = await listWifiSwitchesOnBridge(userId, bridgeid);
  const rows = await listNetRows(userId, switches.map((sw) => sw.switchId), false);
  return homeView(
    bridgeid,
    switches.map((sw) => ({
      switchId: sw.switchId,
      mac: sw.mac,
      label: sw.label,
      product: sw.product,
      firmware: sw.firmware,
      key: sw.key,
      netInUse: sw.netInUse,
      netInUseSince: sw.netInUseSince,
      wifiSignal: sw.wifiSignal,
      reportsAccessPoints: sw.reportsAccessPoints,
      accessPoint: sw.accessPoint,
      rows: (rows.get(sw.switchId) ?? []).map((row) => ({
        id: row.id,
        role: row.role,
        next: row.next,
        ssid: row.ssid,
        sentRev: row.sentRev,
        deliveredAt: row.deliveredAt,
        movedAt: row.movedAt,
        reenter: row.reenter,
        hasSealed: row.hasSealed,
      })),
    })),
    now,
  );
}
