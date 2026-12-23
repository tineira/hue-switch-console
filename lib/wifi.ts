// Home Wi-Fi networks (docs/device-api.md, § Home Wi-Fi networks). Pure rules only (server side:
// it uses Buffer and node:crypto); the SQL around them is in lib/wifi-db.ts. Nothing here logs,
// and nothing here returns `sealed` except pollList(), whose result goes only to the poll of its
// own switch.

import { createHash } from "node:crypto";
import { compareVersions } from "@/lib/web-setup/devices";
import { roleNewestId } from "@/lib/wifi-home";
import type { CurrentAp } from "@/lib/wifi-ap";
import type { WifiSignal } from "@/lib/wifi-signal";

export const SIMPLE_WIFI_MIN_FIRMWARE = "0.9.0";
export const ROUND_WIFI_MIN_FIRMWARE = "0.11.0";
/** A `trusted` key's firmware conflict clears only after this long without another signal. */
export const TRUSTED_CONFLICT_CLEAR_MS = 2 * 60 * 60 * 1000;
/** Blob length in bytes and in base64url characters (sealed format v1). */
export const SEALED_BYTES = 126;
export const SEALED_CHARS = 168;
export const WIFI_LIST_MAX = 8;

export const WIFI_ROLES = ["primary", "secondary", "backup"] as const;
export type WifiRole = (typeof WIFI_ROLES)[number];
export type KeyStatus = "none" | "pending" | "trusted" | "confirmed";
export type ConflictKind = "key" | "firmware";

export type WifiItem = { id: string; role: WifiRole; next: boolean; ssid: string };

// ---------------------------------------------------------------- parsing

const B64URL = /^[A-Za-z0-9_-]+$/;
const ID = /^[a-z0-9]{1,8}$/;

function decodeB64url(value: string): Buffer | null {
  if (!B64URL.test(value)) return null;
  const bytes = Buffer.from(value, "base64url");
  // Canonical only: re-encoding gives the same text (no stray bits in the last character).
  return bytes.toString("base64url") === value ? bytes : null;
}

/**
 * X25519 u-coordinates of small order (and their non-canonical forms below 2^255), the list
 * libsodium refuses: a key on it gives a shared secret an attacker can predict.
 */
const LOW_ORDER_KEYS = new Set([
  "0000000000000000000000000000000000000000000000000000000000000000",
  "0100000000000000000000000000000000000000000000000000000000000000",
  "e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800",
  "5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157",
  "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
]);

/** The key's 32 bytes with bit 255 cleared (X25519 ignores it), as hex. */
function canonicalKeyHex(bytes: Buffer): string {
  const copy = Buffer.from(bytes);
  copy[31] &= 0x7f;
  return copy.toString("hex");
}

/** `wifi_pk`: 43 base64url characters, 32 bytes, not a low-order point. */
export function isWifiPk(value: unknown): value is string {
  if (typeof value !== "string" || value.length !== 43) return false;
  const bytes = decodeB64url(value);
  return bytes !== null && bytes.length === 32 && !LOW_ORDER_KEYS.has(canonicalKeyHex(bytes));
}

/** First 8 bytes of SHA-256 over the 32 raw key bytes, as `3f9a 0c21 77be 5d04`. */
export function keyFingerprint(wifiPk: string): string {
  const hex = createHash("sha256").update(Buffer.from(wifiPk, "base64url")).digest("hex").slice(0, 16);
  return (hex.match(/.{4}/g) ?? []).join(" ");
}

/** A register field: undefined when absent, null when malformed. */
export function parseWifiPk(raw: unknown): string | null | undefined {
  if (raw === undefined || raw === null) return undefined;
  return isWifiPk(raw) ? raw : null;
}

/** `sealed` v1: 168 base64url characters, 126 bytes, version byte 0x01. */
export function isSealed(value: unknown): value is string {
  if (typeof value !== "string" || value.length !== SEALED_CHARS) return false;
  const bytes = decodeB64url(value);
  return bytes !== null && bytes.length === SEALED_BYTES && bytes[0] === 0x01;
}

export function isNetId(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}

/** Ids written over USB by the board start with `u`; the console's never do. */
export function isBoardId(id: string): boolean {
  return id.startsWith("u");
}

export function isWifiRole(value: unknown): value is WifiRole {
  return typeof value === "string" && (WIFI_ROLES as readonly string[]).includes(value);
}

/** An SSID: a string of 1–32 bytes of well-formed UTF-8. */
export function parseSsid(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  if (raw.isWellFormed && !raw.isWellFormed()) return null;
  const bytes = Buffer.byteLength(raw, "utf8");
  return bytes >= 1 && bytes <= 32 ? raw : null;
}

/** The item rules shared by register's `wifi_list` and the console's own lists. */
export function validList(items: WifiItem[]): boolean {
  if (items.length > WIFI_LIST_MAX) return false;
  const ids = new Set<string>();
  const slots = new Set<string>();
  for (const item of items) {
    if (ids.has(item.id)) return false;
    ids.add(item.id);
    if (item.role === "backup" && item.next) return false;
    const slot = `${item.role}:${item.next}`;
    if (slots.has(slot)) return false;
    slots.add(slot);
  }
  return true;
}

/** Register's `wifi_list`: undefined when absent, null when malformed. */
export function parseWifiList(raw: unknown): WifiItem[] | null | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) return null;
  const items: WifiItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") return null;
    const e = entry as Record<string, unknown>;
    const ssid = parseSsid(e.ssid);
    if (!isNetId(e.id) || !isWifiRole(e.role) || typeof e.next !== "boolean" || !ssid) return null;
    items.push({ id: e.id, role: e.role, next: e.next, ssid });
  }
  return validList(items) ? items : null;
}

/** `net`: the applied list revision, 1 to 9 digits; null when missing or invalid. */
export function parseNet(raw: string | null): number | null {
  if (raw === null || !/^\d{1,9}$/.test(raw)) return null;
  return Number(raw);
}

/**
 * The poll's `net` parameter. `present` is false only when the poll carried no `net` at all (old
 * firmware: a conflict signal once a key exists). A `net` that is present but invalid (not 1–9
 * digits, so never above 999999999 and always far below 2^31−1) gives `net: null` with `present`
 * true: it is never stored, gets no `networks`, and raises no conflict.
 */
export function parseNetParam(raw: string | null): { net: number | null; present: boolean } {
  return { net: parseNet(raw), present: raw !== null };
}

/** `wifi`: the credential in use; null when missing or malformed. */
export function parseWifiParam(raw: string | null): string | null {
  return raw !== null && ID.test(raw) ? raw : null;
}

export type NetError =
  | { kind: "open"; id: string }
  | { kind: "missing"; id: string }
  | { kind: "list" }
  | { kind: "unknown"; text: string };

/** `net_error`: `open:<id>`, `missing:<id>`, `list`; anything else is kept for display only. */
export function parseNetError(raw: string | null): NetError | null {
  if (raw === null) return null;
  const value = raw.trim();
  if (value === "") return null;
  if (value === "list") return { kind: "list" };
  const match = /^(open|missing):([a-z0-9]{1,8})$/.exec(value);
  if (match) return { kind: match[1] as "open" | "missing", id: match[2] };
  return { kind: "unknown", text: value.slice(0, 40).replace(/[^\x20-\x7e]/g, "?") };
}

export function netErrorText(error: NetError): string {
  if (error.kind === "list") return "list";
  if (error.kind === "unknown") return error.text;
  return `${error.kind}:${error.id}`;
}

// ---------------------------------------------------------------- firmware

function minFirmware(product: string): string | null {
  if (product === "simple") return SIMPLE_WIFI_MIN_FIRMWARE;
  if (product === "round") return ROUND_WIFI_MIN_FIRMWARE;
  return null;
}

/** true / false when the version is known, null when it is missing or unreadable. */
export function firmwareSupportsWifi(product: string, firmware: string | null | undefined): boolean | null {
  const min = minFirmware(product);
  if (!min || !firmware) return null;
  const cmp = compareVersions(firmware, min);
  if (cmp === null) return null;
  return cmp >= 0;
}

/** "Needs a newer firmware" when false. */
export function wifiCapable(row: { product: string; firmware: string | null }): boolean {
  return firmwareSupportsWifi(row.product, row.firmware) === true;
}

// ---------------------------------------------------------------- the switch's Wi-Fi key

export type KeyState = {
  wifiPk: string | null;
  status: KeyStatus;
  /** The device key the current `wifiPk` was accepted from (exit (c) needs it). */
  keyId: string | null;
  pendingPk: string | null;
  pendingKeyId: string | null;
  conflict: ConflictKind | null;
  /** Every device key that raised the current conflict. */
  conflictKeyIds: string[];
  /** The last conflicting register or poll (ISO). */
  conflictAt: string | null;
  /** A clean register from the key's own device key since the last conflict (ISO). */
  conflictCleanAt: string | null;
  blockedAt: string | null;
  grandfathered: boolean;
  grandfatherKeyId: string | null;
};

export const EMPTY_KEY_STATE: KeyState = {
  wifiPk: null,
  status: "none",
  keyId: null,
  pendingPk: null,
  pendingKeyId: null,
  conflict: null,
  conflictKeyIds: [],
  conflictAt: null,
  conflictCleanAt: null,
  blockedAt: null,
  grandfathered: false,
  grandfatherKeyId: null,
};

export type KeyEvent =
  | {
      kind: "register";
      apiKeyId: string;
      /** null: the register carried no `wifi_pk`. */
      wifiPk: string | null;
      /** The register's firmware against the feature version; null when not reported. */
      firmwareOk: boolean | null;
      /** The pin Setup wrote for this account and MAC, if any. */
      pin: string | null;
      now: number;
    }
  | {
      kind: "poll";
      apiKeyId: string;
      hasNet: boolean;
      firmwareOk: boolean | null;
      now: number;
    };

function raise(state: KeyState, kind: ConflictKind, apiKeyId: string, now: number): KeyState {
  const ids = state.conflictKeyIds.includes(apiKeyId)
    ? state.conflictKeyIds
    : [...state.conflictKeyIds, apiKeyId];
  return {
    ...state,
    conflict: state.conflict === "key" ? "key" : kind,
    conflictKeyIds: ids,
    conflictAt: new Date(now).toISOString(),
    conflictCleanAt: null,
  };
}

function cleared(state: KeyState): KeyState {
  return { ...state, conflict: null, conflictKeyIds: [], conflictAt: null, conflictCleanAt: null };
}

function trustedWaitOver(state: KeyState, now: number): boolean {
  return state.conflictAt !== null && now - Date.parse(state.conflictAt) >= TRUSTED_CONFLICT_CLEAR_MS;
}

/**
 * What a register or poll does to the switch's key (invariant 2). Conflicts: a different or
 * missing `wifi_pk` on register, firmware below the feature version, a poll without `net`;
 * only once the console holds a key. Exit (c) lives here; exits (a), (b), (d) are pinKey(),
 * blockKey() and dismissConflict().
 */
export function applyKeyEvent(state: KeyState, event: KeyEvent): KeyState {
  if (state.blockedAt) return state;
  if (event.kind === "poll") {
    if (!state.wifiPk) return state;
    if (!event.hasNet || event.firmwareOk === false) {
      return raise(state, "firmware", event.apiKeyId, event.now);
    }
    return settleKeyState(state, event.now);
  }

  // register
  if (event.wifiPk === null) {
    // Firmware without the feature (or a rollback): as today until a key exists.
    if (!state.wifiPk) return state;
    return raise(state, "firmware", event.apiKeyId, event.now);
  }

  let next: KeyState = state;
  if (!state.wifiPk) {
    // No key held yet. The grandfather flag is consumed by the first key whatever happens.
    if (event.pin) {
      // Setup pinned a key before the switch row had one: that is the key the console holds.
      next = { ...state, wifiPk: event.pin, status: "confirmed", keyId: null, grandfathered: false };
      if (event.wifiPk === event.pin) {
        next = { ...next, keyId: event.apiKeyId, pendingPk: null, pendingKeyId: null };
      } else {
        next = raise(
          { ...next, pendingPk: event.wifiPk, pendingKeyId: event.apiKeyId },
          "key",
          event.apiKeyId,
          event.now,
        );
      }
    } else if (
      !state.pendingPk &&
      state.grandfathered &&
      state.grandfatherKeyId &&
      event.apiKeyId === state.grandfatherKeyId
    ) {
      next = { ...state, wifiPk: event.wifiPk, status: "trusted", keyId: event.apiKeyId, grandfathered: false };
    } else if (state.pendingPk === event.wifiPk) {
      return { ...state, grandfathered: false };
    } else {
      // A key nobody vouched for: pending until Setup. A second different one records both
      // device keys, so Block revokes all of them.
      const ids = state.pendingPk
        ? [...new Set([...state.conflictKeyIds, ...(state.pendingKeyId ? [state.pendingKeyId] : []), event.apiKeyId])]
        : state.conflictKeyIds;
      return {
        ...state,
        status: "pending",
        pendingPk: event.wifiPk,
        pendingKeyId: event.apiKeyId,
        conflictKeyIds: ids,
        grandfathered: false,
      };
    }
  } else if (event.wifiPk === state.wifiPk) {
    if (state.status === "confirmed" && state.keyId === null) {
      // The first register after a pin that carries the pinned key sets the pinned device key.
      next = { ...state, keyId: event.apiKeyId };
    }
  } else {
    // A different key never replaces the one held: it waits for Setup (a) or Block (b).
    next = raise(
      { ...state, pendingPk: event.wifiPk, pendingKeyId: event.apiKeyId },
      "key",
      event.apiKeyId,
      event.now,
    );
    return next;
  }

  if (event.firmwareOk === false) return raise(next, "firmware", event.apiKeyId, event.now);

  // Exit (c): a register from the key's own device key, same key, supported firmware.
  if (
    next.conflict === "firmware" &&
    event.firmwareOk === true &&
    event.wifiPk === next.wifiPk &&
    next.keyId !== null &&
    event.apiKeyId === next.keyId
  ) {
    if (next.status === "confirmed") return cleared(next);
    if (next.status === "trusted") {
      if (trustedWaitOver(next, event.now)) return cleared(next);
      return { ...next, conflictCleanAt: new Date(event.now).toISOString() };
    }
  }
  return next;
}

/**
 * Exit (c) for a trusted key, at the first poll or read at least 2 h after the last conflicting
 * signal, provided the qualifying register (conflictCleanAt) already happened.
 */
export function settleKeyState(state: KeyState, now: number): KeyState {
  if (
    state.conflict === "firmware" &&
    state.status === "trusted" &&
    state.conflictCleanAt !== null &&
    !state.blockedAt &&
    trustedWaitOver(state, now)
  ) {
    return cleared(state);
  }
  return state;
}

/**
 * Exit (a): Setup read this key over USB. It becomes the confirmed key; the pending key, the
 * conflict and Blocked end. A pin of the key already held (Detect) keeps the pinned device key,
 * so the switch's reports keep counting. A pin of another key, or any pin from Link to console
 * (which gives the board a new device key next), clears it; the first register that carries the
 * pinned key sets it again. So Detect does not repair a `keyId` that points at a device key
 * rotated outside Setup; only Link to console does.
 */
export function pinKey(state: KeyState, pin: string, link = false): KeyState {
  return {
    ...cleared(state),
    wifiPk: pin,
    status: "confirmed",
    keyId: state.wifiPk === pin && !link ? state.keyId : null,
    pendingPk: null,
    pendingKeyId: null,
    // Only Setup's Link to console unblocks; a pin alone confirms the key and ends a conflict.
    blockedAt: link ? null : state.blockedAt,
    grandfathered: false,
  };
}

/** The caller is the switch's pinned device key and the key is usable: its report counts. */
export function reportCounts(state: KeyState | null, apiKeyId: string, now: number): boolean {
  if (!state) return false;
  const settled = settleKeyState(state, now);
  return settled.keyId !== null && settled.keyId === apiKeyId && keyUsable(settled);
}

/** The device keys Block revokes: every key that raised the conflict, and the pending key's sender. */
export function blockKeyIds(state: KeyState): string[] {
  const ids = [...state.conflictKeyIds];
  if (state.pendingKeyId) ids.push(state.pendingKeyId);
  return [...new Set(ids)];
}

/** Exit (b): Block. The conflict and the pending key go; the switch stays Blocked until a pin. */
export function blockKey(state: KeyState, now: number): KeyState {
  return {
    ...cleared(state),
    pendingPk: null,
    pendingKeyId: null,
    blockedAt: new Date(now).toISOString(),
  };
}

/** Exit (d): only a confirmed key, only a firmware-version or missing-`net` conflict. */
export function canDismiss(state: KeyState): boolean {
  return state.status === "confirmed" && state.conflict === "firmware" && !state.blockedAt;
}

export function dismissConflict(state: KeyState): KeyState {
  return canDismiss(state) ? cleared(state) : state;
}

/** The browser may seal to this key. */
export function keyUsable(state: KeyState): boolean {
  return (
    state.wifiPk !== null &&
    (state.status === "confirmed" || state.status === "trusted") &&
    state.conflict === null &&
    state.pendingPk === null &&
    state.blockedAt === null
  );
}

export function keyStateEqual(a: KeyState, b: KeyState): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// ---------------------------------------------------------------- one switch's list

export type NetRow = {
  id: string;
  role: WifiRole;
  next: boolean;
  ssid: string;
  /** The blob, or null. The home view never carries it (see hasSealed). */
  sealed: string | null;
  /** The first list revision that carried it to the switch. */
  sentRev: number | null;
  deliveredAt: string | null;
  movedAt: string | null;
  /** Dropped after a net_error: "re-enter the password". Never in a list. */
  reenter: boolean;
};

const ROLE_ORDER: Record<WifiRole, number> = { primary: 0, secondary: 1, backup: 2 };

function active(rows: NetRow[]): NetRow[] {
  return rows.filter((row) => !row.reenter);
}

function sortRows(rows: NetRow[]): NetRow[] {
  return [...rows].sort(
    (a, b) =>
      ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || Number(a.next) - Number(b.next) || a.id.localeCompare(b.id),
  );
}

/** What changes the switch's list (and so its revision): ids, roles, `next`, SSIDs. */
export function listKey(rows: NetRow[]): string {
  return sortRows(active(rows))
    .map((row) => `${row.id}|${row.role}|${row.next ? 1 : 0}|${row.ssid}`)
    .join("\n");
}

export type PollItem = WifiItem & { sealed?: string };

/**
 * The list the poll sends, or null when the console must send nothing: it never sends a list
 * without a current primary, nor one the firmware would reject.
 */
export function pollList(rows: NetRow[]): PollItem[] | null {
  const items = sortRows(active(rows));
  const list: WifiItem[] = items.map(({ id, role, next, ssid }) => ({ id, role, next, ssid }));
  if (!list.some((item) => item.role === "primary" && !item.next)) return null;
  if (!validList(list)) return null;
  return items.map(({ id, role, next, ssid, sealed }) =>
    sealed ? { id, role, next, ssid, sealed } : { id, role, next, ssid },
  );
}

/**
 * Whether this poll gets `networks`: it sent `net`, the key is usable, and the console's
 * revision differs (either way). Old firmware (no `net`) never does.
 */
export function shouldSendNetworks(input: {
  net: number | null;
  netRev: number;
  usable: boolean;
  hasList: boolean;
}): boolean {
  return input.net !== null && input.usable && input.hasList && input.netRev > 0 && input.net !== input.netRev;
}

/**
 * The highest revision the console moves past a switch's `net` to. It leaves 99,999,999 list
 * bumps below 999,999,999 (the largest `net` parseNet reads: 9 digits), so a `net` reported by a
 * device key can never push the revision to a value the switch would echo back unreadable.
 */
export const NET_PAST_MAX = 900_000_000;

/**
 * The revision to serve: past the switch's when it reports a greater one (database restore), but
 * never above NET_PAST_MAX. A greater `net` than that is answered with the console's own revision
 * (it differs, so the list is still sent and the switch applies it).
 */
export function servedNetRev(net: number | null, netRev: number): number {
  return net !== null && net > netRev && net < NET_PAST_MAX ? net + 1 : netRev;
}

/** Rows still without `sentRev` are first carried by revision `rev`. */
export function markSent(rows: NetRow[], rev: number): NetRow[] {
  return rows.map((row) => (!row.reenter && row.sentRev === null ? { ...row, sentRev: rev } : row));
}

/**
 * A poll's report: rows the switch applied (`net` ≥ their first revision) are delivered; the
 * credential it is on (`wifi`) has moved. A current item the switch now uses drops its blob.
 */
export function recordReport(
  rows: NetRow[],
  report: { net: number | null; wifi: string | null; now: number },
): NetRow[] {
  const at = new Date(report.now).toISOString();
  return rows.map((row) => {
    if (row.reenter) return row;
    let next = row;
    if (report.net !== null && row.sentRev !== null && report.net >= row.sentRev && !row.deliveredAt) {
      next = { ...next, deliveredAt: at };
    }
    if (report.wifi === row.id) {
      if (row.next && !row.movedAt) next = { ...next, movedAt: at };
      if (!row.next && row.sealed) next = { ...next, sealed: null, deliveredAt: next.deliveredAt ?? at };
    }
    return next;
  });
}

/** The counter of a board id (`u17` → 17), or null for any other id. */
export function uCounter(id: string): number | null {
  const match = /^u(\d{1,7})$/.exec(id);
  return match ? Number(match[1]) : null;
}

/**
 * Register's `wifi_list` (invariants 7 and 9, P2-1). Only `u` ids are read, plus one check on the
 * console's delivered changes.
 * - A `u` row the list no longer carries is deleted (a USB write removed or replaced it).
 * - A current `u` item creates a row only when its counter is above the highest one recorded
 *   (`uHigh`, dropped rows included), so a promotion or removal is never undone. It replaces
 *   that switch's current row of its role (invariant 9: a USB write wins).
 * - A console `next` row marked delivered that the list no longer carries was erased by a USB
 *   write (Setup rewrites the board's whole list): it is delivered again. Its delivery marks go,
 *   it keeps its blob, and `bump` says the list must be sent again. Without this a promotion
 *   would count the switch as holding the change and drop the blob it still needs.
 * - No other console row is edited.
 */
export function mergeWifiList(
  rows: NetRow[],
  uHigh: number,
  list: WifiItem[],
  now: number,
): { rows: NetRow[]; uHigh: number; bump: boolean } {
  const at = new Date(now).toISOString();
  const reported = new Set(list.filter((item) => isBoardId(item.id)).map((item) => item.id));
  const carried = new Set(list.map((item) => item.id));
  let bump = false;
  let out = rows
    .filter((row) => !isBoardId(row.id) || reported.has(row.id))
    .map((row) => {
      // A blob-less row is never sent again: nothing to deliver (a next row keeps its blob until
      // promotion, so this does not happen today).
      if (isBoardId(row.id) || row.reenter || !row.next || !row.deliveredAt || !row.sealed) return row;
      if (carried.has(row.id)) return row;
      bump = true;
      return { ...row, sentRev: null, deliveredAt: null, movedAt: null };
    });
  let high = uHigh;
  const fresh = list
    .filter((item) => !item.next && (uCounter(item.id) ?? 0) > uHigh)
    .sort((a, b) => (uCounter(a.id) ?? 0) - (uCounter(b.id) ?? 0));
  for (const item of list) high = Math.max(high, uCounter(item.id) ?? 0);
  for (const item of fresh) {
    if (out.some((row) => row.id === item.id)) continue;
    out = out.filter((row) => row.reenter || !(row.role === item.role && !row.next));
    out.push({
      id: item.id,
      role: item.role,
      next: false,
      ssid: item.ssid,
      sealed: null,
      sentRev: null,
      deliveredAt: at,
      movedAt: null,
      reenter: false,
    });
  }
  return { rows: out, uHigh: high, bump };
}

/**
 * `net_error` (invariant 9). open:<id> / missing:<id>: only the named item is dropped and marked
 * "re-enter the password" (the switch could not open it, or does not hold it). list: every
 * undelivered item with a blob is dropped the same way. Delivered items, blobs included, console
 * rows and `u` rows are kept: the board's own (`u`) rows follow register's `wifi_list` only
 * (mergeWifiList). An unknown value changes nothing.
 */
export function applyNetError(rows: NetRow[], error: NetError): NetRow[] {
  if (error.kind === "unknown") return rows;
  const drop = (row: NetRow): NetRow => ({
    ...row,
    sealed: null,
    reenter: true,
    sentRev: null,
    deliveredAt: null,
    movedAt: null,
  });
  if (error.kind !== "list") {
    return rows.map((row) => (!row.reenter && row.id === error.id ? drop(row) : row));
  }
  return rows.map((row) => (!row.reenter && row.sealed !== null && !row.deliveredAt ? drop(row) : row));
}

// ---------------------------------------------------------------- a home (the switches on one Bridge)

export type HomeSwitch = {
  switchId: string;
  mac: string;
  netInUse: string | null;
  rows: NetRow[];
};

export type HomePlan = { rows: Map<string, NetRow[]> };

function cloneHome(home: HomeSwitch[]): Map<string, NetRow[]> {
  return new Map(home.map((sw) => [sw.switchId, sw.rows.map((row) => ({ ...row }))]));
}

/** The home's prepared change for a role: its console id, or null. */
export function changeIdFor(home: HomeSwitch[], role: WifiRole): string | null {
  for (const sw of home) {
    const row = sw.rows.find((r) => !r.reenter && r.role === role && r.next);
    if (row) return row.id;
  }
  return null;
}

function rowsOf(home: HomeSwitch[], id: string): { sw: HomeSwitch; row: NetRow }[] {
  const out: { sw: HomeSwitch; row: NetRow }[] = [];
  for (const sw of home) {
    const row = sw.rows.find((r) => r.id === id && !r.reenter);
    if (row) out.push({ sw, row });
  }
  return out;
}

/** Invariant 6: promote once every switch that received the change reports `wifi` on it. */
export function changeDone(home: HomeSwitch[], id: string): boolean {
  const receivers = rowsOf(home, id).filter(({ row }) => row.next && row.deliveredAt);
  return receivers.length > 0 && receivers.every(({ row }) => row.movedAt);
}

/**
 * Promotion of change `id` on every switch that has it: it becomes current, the switch's old
 * current of that role goes, a switch that received it drops its blob. A switch that has not
 * received it keeps the blob until it reports `wifi` on it (recordReport).
 */
export function promote(home: HomeSwitch[], id: string): Map<string, NetRow[]> {
  const out = cloneHome(home);
  for (const sw of home) {
    const row = sw.rows.find((r) => r.id === id && r.next && !r.reenter);
    if (!row) continue;
    const rows = (out.get(sw.switchId) ?? [])
      .filter((r) => r.reenter || r.id === id || !(r.role === row.role && !r.next))
      .map((r) =>
        r.id === id ? { ...r, next: false, sealed: r.deliveredAt ? null : r.sealed } : r,
      );
    out.set(sw.switchId, rows);
  }
  return out;
}

export type HomeError =
  | "no_change"
  | "change_in_use"
  | "change_pending"
  | "use_replace"
  | "use_change"
  | "primary_required"
  | "network_in_use"
  | "no_network";

export type HomeResult =
  | { ok: true; rows: Map<string, NetRow[]>; promoted?: string[]; notMoved?: string[] }
  | { ok: false; error: HomeError; switches?: string[] };

/** Cancel a prepared change: only while no switch has reported `wifi` on it. */
export function cancelChange(home: HomeSwitch[], role: WifiRole): HomeResult {
  const id = changeIdFor(home, role);
  if (!id) return { ok: false, error: "no_change" };
  if (rowsOf(home, id).some(({ row }) => row.movedAt)) return { ok: false, error: "change_in_use" };
  const out = cloneHome(home);
  for (const [switchId, rows] of out) out.set(switchId, rows.filter((r) => r.id !== id));
  // Re-enter marks for that change go too: there is nothing left to re-enter.
  for (const [switchId, rows] of out) out.set(switchId, rows.filter((r) => !(r.reenter && r.id === id)));
  return { ok: true, rows: out };
}

/** Finish: promote now, naming the switches that have not moved. */
export function finishChange(home: HomeSwitch[], role: WifiRole): HomeResult {
  const id = changeIdFor(home, role);
  if (!id) return { ok: false, error: "no_change" };
  const holders = rowsOf(home, id).filter(({ row }) => row.next);
  return {
    ok: true,
    rows: promote(home, id),
    promoted: holders.map(({ sw }) => sw.mac),
    notMoved: holders.filter(({ row }) => !row.movedAt).map(({ sw }) => sw.mac),
  };
}

/**
 * The switches (MACs) a change would leave without the credential they report in `wifi`
 * (contract §6, invariant I1). A switch is listed when its in-use row is gone from `after` and
 * either that row is the backup, or `after` gives the switch no other row of the same role. A
 * `primary` or `secondary` replaced by another row of its role is not listed: the firmware keeps
 * the dropped credential until it joins the listed one (device-api.md, firmware invariant 5).
 *
 * A switch whose `wifi` names no row, or a row marked "re-enter the password", is not listed:
 * the board does not hold that credential (it could not open it, never received it, or the key
 * it was sealed to was replaced by a pin; `net_in_use` keeps the old id until the next poll).
 */
export function inUseDropped(home: HomeSwitch[], after: Map<string, NetRow[]>): string[] {
  const out: string[] = [];
  for (const sw of home) {
    if (sw.netInUse === null) continue;
    const used = sw.rows.find((r) => r.id === sw.netInUse);
    if (!used || used.reenter) continue;
    const rows = (after.get(sw.switchId) ?? sw.rows).filter((r) => !r.reenter);
    if (rows.some((r) => r.id === used.id)) continue;
    const replaced = used.role !== "backup" && rows.some((r) => r.role === used.role);
    if (!replaced) out.push(sw.mac);
  }
  return out;
}

/** Remove the secondary or the backup (current and change) from every switch. */
export function removeRole(home: HomeSwitch[], role: WifiRole): HomeResult {
  if (role === "primary") return { ok: false, error: "primary_required" };
  const ids = new Set<string>();
  for (const sw of home) for (const r of sw.rows) if (r.role === role) ids.add(r.id);
  if (ids.size === 0) return { ok: false, error: "no_network" };
  const out = cloneHome(home);
  for (const [switchId, rows] of out) out.set(switchId, rows.filter((r) => r.role !== role));
  const inUse = inUseDropped(home, out);
  if (inUse.length > 0) return { ok: false, error: "network_in_use", switches: inUse };
  return { ok: true, rows: out };
}

function newRow(id: string, role: WifiRole, next: boolean, ssid: string, sealed: string): NetRow {
  return { id, role, next, ssid, sealed, sentRev: null, deliveredAt: null, movedAt: null, reenter: false };
}

/**
 * Create (POST): a role the home has no network for becomes current on the sealed switches;
 * `primary` or `secondary` that has one gets a prepared change. Replace (PUT backup): the new
 * backup replaces each sealed switch's backup.
 */
export function addNetwork(
  home: HomeSwitch[],
  input: { mode: "create" | "replace"; id: string; role: WifiRole; ssid: string; seals: Map<string, string> },
): HomeResult {
  const hasCurrent = home.some((sw) => sw.rows.some((r) => !r.reenter && r.role === input.role && !r.next));
  let next = false;
  if (input.mode === "replace") {
    if (input.role !== "backup") return { ok: false, error: "use_change" };
  } else if (hasCurrent) {
    if (input.role === "backup") return { ok: false, error: "use_replace" };
    if (changeIdFor(home, input.role)) return { ok: false, error: "change_pending" };
    next = true;
  }
  const out = cloneHome(home);
  for (const sw of home) {
    const sealed = input.seals.get(sw.switchId);
    if (!sealed) continue;
    let rows = out.get(sw.switchId) ?? [];
    if (!next) rows = rows.filter((r) => !(r.role === input.role && !r.next && !r.reenter));
    rows.push(newRow(input.id, input.role, next, input.ssid, sealed));
    out.set(sw.switchId, rows);
  }
  // As removeRole: never drop the credential a switch reports in `wifi` (contract §6). Replace
  // drops the current backup of each switch that gets a sealed copy.
  const inUse = inUseDropped(home, out);
  if (inUse.length > 0) return { ok: false, error: "network_in_use", switches: inUse };
  return { ok: true, rows: out };
}

/**
 * New blobs for an existing network `id`: a switch that had it marked "re-enter the password", or
 * one that never had it (its key became usable later). A switch that holds it delivered is
 * skipped. A switch whose new row would drop the credential it reports in `wifi` (inUseDropped:
 * its backup, or its only row of the role) gets nothing either and is named in `inUse` (and in
 * `skipped`); the others are stored. Returns the macs it skipped.
 */
export function addSeals(
  home: HomeSwitch[],
  id: string,
  seals: Map<string, string>,
): (HomeResult & { skipped?: string[]; inUse?: string[] }) {
  // A `u` credential lives only on its board: the console has no password to seal for it. The
  // role and SSID come from a row the switches hold, before a re-enter mark of the same item.
  const all = home.flatMap((sw) => sw.rows);
  const template = isBoardId(id)
    ? undefined
    : (all.find((r) => r.id === id && !r.reenter) ??
      all.find((r) => r.id === id && !r.next) ??
      all.find((r) => r.id === id));
  if (!template) return { ok: false, error: "no_network" };
  const out = cloneHome(home);
  const skipped: string[] = [];
  const inUse: string[] = [];
  for (const sw of home) {
    const sealed = seals.get(sw.switchId);
    if (!sealed) continue;
    const existing = sw.rows.find((r) => r.id === id);
    if (existing && !existing.reenter && (existing.deliveredAt || existing.sealed)) {
      skipped.push(sw.mac);
      continue;
    }
    let rows = (out.get(sw.switchId) ?? []).filter((r) => r.id !== id);
    if (!template.next) rows = rows.filter((r) => !(r.role === template.role && !r.next && !r.reenter));
    else rows = rows.filter((r) => !(r.role === template.role && r.next && !r.reenter));
    rows.push(newRow(id, template.role, template.next, template.ssid, sealed));
    if (inUseDropped([sw], new Map([[sw.switchId, rows]])).length > 0) {
      inUse.push(sw.mac);
      skipped.push(sw.mac);
      continue;
    }
    out.set(sw.switchId, rows);
  }
  return { ok: true, rows: out, skipped, inUse };
}

// ---------------------------------------------------------------- what the owner sees

export type HomeViewSwitch = {
  switchId: string;
  mac: string;
  label: string | null;
  product: string;
  firmware: string | null;
  key: KeyState;
  netInUse: string | null;
  netInUseSince: string | null;
  /** The switch's latest Wi-Fi report; the Networks table shows it. */
  wifiSignal: WifiSignal | null;
  /** It has reported its access points: the page offers Details, which load on their own. */
  reportsAccessPoints: boolean;
  /** The access point of its last report, with that report's signal; null when it never named one. */
  accessPoint: CurrentAp | null;
  /** Rows without blobs: `hasSealed` says whether one is held. */
  rows: (Omit<NetRow, "sealed"> & { hasSealed: boolean })[];
};

export type RoleView = {
  /**
   * The role's newest network. `switches`: how many switches the console assigned it to (not
   * counting a blocked switch that never got it). `delivered`: how many of them have it (their
   * row is delivered); the rest wait for their next check-in.
   */
  current: { ssid: string; switches: number; delivered: number }[];
  next: {
    id: string;
    ssid: string;
    sealed_for: number;
    received: number;
    moved: number;
    can_cancel: boolean;
    not_moved: string[];
  } | null;
};

export function homeView(bridgeid: string, switches: HomeViewSwitch[], now: number) {
  const roles = {} as Record<WifiRole, RoleView>;
  for (const role of WIFI_ROLES) {
    // The role's current network is its newest console item (a Replace or a Finish leaves older
    // rows on the switches it skipped), re-enter rows included, and not one that only Blocked
    // switches that never got it hold (roleNewestId). Only switches that hold that item count; a
    // switch that holds just an older one, or a board's own (`u`) row, is neither received nor
    // waiting. Without a console item (boards set over USB) the current networks group by SSID.
    const current = switches.map((sw) => ({
      sw,
      rows: sw.rows.filter((r) => !r.reenter && r.role === role && !r.next),
    }));
    const newest = roleNewestId(
      switches.map((sw) => ({
        blocked: sw.key.blockedAt !== null,
        rows: sw.rows.map((r) => ({ ...r, delivered: r.deliveredAt !== null })),
      })),
      role,
    );
    const bySsid = new Map<string, { switches: number; delivered: number }>();
    for (const { sw, rows } of current) {
      // One count per switch and network: it has it delivered when any of its rows for it is.
      const held = new Map<string, boolean>();
      for (const r of rows) {
        if (newest !== null && r.id !== newest) continue;
        held.set(r.ssid, (held.get(r.ssid) ?? false) || r.deliveredAt !== null);
      }
      for (const [ssid, delivered] of held) {
        // A blocked switch gets nothing more: it is not "waiting".
        if (!delivered && sw.key.blockedAt !== null) continue;
        const count = bySsid.get(ssid) ?? { switches: 0, delivered: 0 };
        bySsid.set(ssid, { switches: count.switches + 1, delivered: count.delivered + (delivered ? 1 : 0) });
      }
    }
    // The newest item exists but no switch holds it now (every holder must re-enter its password,
    // or a pin voided it): the role still has that network. It is listed with its SSID and no
    // switch, so the card keeps offering Replace and Remove and nothing counts as received.
    if (newest !== null && bySsid.size === 0) {
      const named = switches.flatMap((sw) => sw.rows).find((r) => r.id === newest);
      if (named) bySsid.set(named.ssid, { switches: 0, delivered: 0 });
    }
    const holders = switches
      .map((sw) => ({ sw, row: sw.rows.find((r) => !r.reenter && r.role === role && r.next) }))
      .filter((x): x is { sw: HomeViewSwitch; row: HomeViewSwitch["rows"][number] } => Boolean(x.row));
    const first = holders[0]?.row;
    roles[role] = {
      current: [...bySsid].map(([ssid, count]) => ({ ssid, ...count })),
      next: first
        ? {
            id: first.id,
            ssid: first.ssid,
            sealed_for: holders.length,
            received: holders.filter((h) => h.row.deliveredAt).length,
            moved: holders.filter((h) => h.row.movedAt).length,
            can_cancel: !holders.some((h) => h.row.movedAt),
            not_moved: holders.filter((h) => !h.row.movedAt).map((h) => h.sw.mac),
          }
        : null,
    };
  }
  return {
    bridgeid,
    roles,
    switches: switches.map((sw) => {
      const key = settleKeyState(sw.key, now);
      const usable = keyUsable(key);
      const inUse = sw.netInUse ? sw.rows.find((r) => r.id === sw.netInUse && !r.reenter) : undefined;
      return {
        mac: sw.mac,
        label: sw.label,
        product: sw.product,
        firmware: sw.firmware,
        wifi_capable: wifiCapable(sw),
        key: key.status,
        ...(usable && key.wifiPk ? { wifi_pk: key.wifiPk } : {}),
        fingerprint: key.wifiPk ? keyFingerprint(key.wifiPk) : null,
        pending_fingerprint: key.pendingPk ? keyFingerprint(key.pendingPk) : null,
        conflict: key.conflict,
        blocked: key.blockedAt !== null,
        net_in_use: inUse ? { id: inUse.id, role: inUse.role, next: inUse.next, ssid: inUse.ssid } : null,
        net_in_use_since: sw.netInUseSince,
        wifi_signal: sw.wifiSignal,
        reports_access_points: sw.reportsAccessPoints,
        access_point: sw.accessPoint,
        networks: sortRows(
          sw.rows.filter((r) => !r.reenter).map((r) => ({ ...r, sealed: null })),
        ).map((r) => ({
          id: r.id,
          role: r.role,
          next: r.next,
          ssid: r.ssid,
          delivered: r.deliveredAt !== null,
        })),
        reenter: sw.rows.filter((r) => r.reenter).map((r) => ({ id: r.id, role: r.role, next: r.next, ssid: r.ssid })),
      };
    }),
  };
}
