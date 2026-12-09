import { describe, expect, it } from "vitest";
import {
  EMPTY_KEY_STATE,
  TRUSTED_CONFLICT_CLEAR_MS,
  applyKeyEvent,
  blockKey,
  blockKeyIds,
  canDismiss,
  dismissConflict,
  firmwareSupportsWifi,
  keyUsable,
  pinKey,
  reportCounts,
  settleKeyState,
  type KeyState,
} from "@/lib/wifi";

const A = "a".repeat(42) + "A"; // a valid 43-char key text (canonical base64url not needed here)
const B = "b".repeat(42) + "A";
const C = "c".repeat(42) + "A";
const BOARD_KEY = "11111111-1111-1111-1111-111111111111";
const OTHER_KEY = "22222222-2222-2222-2222-222222222222";
const THIRD_KEY = "33333333-3333-3333-3333-333333333333";
const T0 = Date.parse("2026-12-08T12:00:00Z");

function register(state: KeyState, over: Partial<{ apiKeyId: string; wifiPk: string | null; firmwareOk: boolean | null; pin: string | null; now: number }> = {}) {
  return applyKeyEvent(state, {
    kind: "register",
    apiKeyId: BOARD_KEY,
    wifiPk: A,
    firmwareOk: true,
    pin: null,
    now: T0,
    ...over,
  });
}

function poll(state: KeyState, over: Partial<{ apiKeyId: string; hasNet: boolean; firmwareOk: boolean | null; now: number }> = {}) {
  return applyKeyEvent(state, { kind: "poll", apiKeyId: BOARD_KEY, hasNet: true, firmwareOk: true, now: T0, ...over });
}

const grandfathered: KeyState = { ...EMPTY_KEY_STATE, grandfathered: true, grandfatherKeyId: BOARD_KEY };
const trusted = register(grandfathered);
const confirmed = register(EMPTY_KEY_STATE, { pin: A });

describe("pin and grandfather rules", () => {
  it("a grandfathered row trusts its first key only from the device key it had at the schema change", () => {
    expect(trusted).toMatchObject({ wifiPk: A, status: "trusted", keyId: BOARD_KEY, grandfathered: false });
    expect(keyUsable(trusted)).toBe(true);
    const other = register(grandfathered, { apiKeyId: OTHER_KEY });
    expect(other).toMatchObject({ wifiPk: null, status: "pending", pendingPk: A, pendingKeyId: OTHER_KEY, grandfathered: false });
    expect(keyUsable(other)).toBe(false);
  });

  it("the grandfather flag is consumed by the first key: a later key never becomes trusted", () => {
    const afterOther = register(grandfathered, { apiKeyId: OTHER_KEY, wifiPk: B });
    const thenBoard = register(afterOther, { wifiPk: A });
    expect(thenBoard.status).toBe("pending");
    expect(thenBoard.wifiPk).toBeNull();
  });

  it("a new row starts with no trusted key: its first key is pending until Setup pins it", () => {
    const first = register(EMPTY_KEY_STATE);
    expect(first).toMatchObject({ wifiPk: null, status: "pending", pendingPk: A, conflict: null });
    const pinned = pinKey(first, A);
    expect(pinned).toMatchObject({ wifiPk: A, status: "confirmed", keyId: null, pendingPk: null });
    expect(keyUsable(pinned)).toBe(true);
  });

  it("a pin written before the switch registered confirms a register carrying that key", () => {
    expect(confirmed).toMatchObject({ wifiPk: A, status: "confirmed", keyId: BOARD_KEY, conflict: null });
  });

  it("a pin before register with a different key holds the pin and raises a key conflict", () => {
    const s = register(EMPTY_KEY_STATE, { pin: A, wifiPk: B, apiKeyId: OTHER_KEY });
    expect(s).toMatchObject({ wifiPk: A, status: "confirmed", pendingPk: B, conflict: "key", conflictKeyIds: [OTHER_KEY] });
    expect(keyUsable(s)).toBe(false);
  });

  it("the pinned device key is set by the first register after a pin and never changed by later registers", () => {
    // Link to console: the board gets a new device key, so the pin clears the old one.
    const pinned = pinKey(trusted, A, true);
    expect(pinned.keyId).toBeNull();
    const first = register(pinned, { apiKeyId: OTHER_KEY });
    expect(first.keyId).toBe(OTHER_KEY);
    const later = register(first, { apiKeyId: THIRD_KEY });
    expect(later.keyId).toBe(OTHER_KEY);
  });

  it("register without wifi_pk on a switch with no key behaves as today", () => {
    expect(register(EMPTY_KEY_STATE, { wifiPk: null })).toEqual(EMPTY_KEY_STATE);
    expect(poll(EMPTY_KEY_STATE, { hasNet: false })).toEqual(EMPTY_KEY_STATE);
  });
});

describe("conflict signals", () => {
  it("a different wifi_pk keeps the held key, holds the new one pending and raises a key conflict", () => {
    const s = register(trusted, { wifiPk: B, apiKeyId: OTHER_KEY });
    expect(s).toMatchObject({ wifiPk: A, status: "trusted", pendingPk: B, pendingKeyId: OTHER_KEY, conflict: "key" });
    expect(s.conflictKeyIds).toEqual([OTHER_KEY]);
    expect(keyUsable(s)).toBe(false);
  });

  it("a second different key while one is pending records both device keys", () => {
    const first = register(EMPTY_KEY_STATE, { apiKeyId: OTHER_KEY, wifiPk: B });
    const second = register(first, { apiKeyId: THIRD_KEY, wifiPk: C });
    expect(second.pendingPk).toBe(C);
    expect(blockKeyIds(second).sort()).toEqual([OTHER_KEY, THIRD_KEY].sort());
  });

  it("a register without wifi_pk after a key exists raises a firmware conflict", () => {
    expect(register(confirmed, { wifiPk: null })).toMatchObject({ conflict: "firmware", conflictKeyIds: [BOARD_KEY] });
  });

  it("a register or poll with firmware below the feature version raises a firmware conflict", () => {
    expect(register(confirmed, { firmwareOk: false }).conflict).toBe("firmware");
    expect(poll(confirmed, { firmwareOk: false }).conflict).toBe("firmware");
  });

  it("a poll without net after a key exists raises a firmware conflict", () => {
    expect(poll(confirmed, { hasNet: false, apiKeyId: OTHER_KEY })).toMatchObject({
      conflict: "firmware",
      conflictKeyIds: [OTHER_KEY],
    });
  });

  it("a key conflict stays a key conflict when a firmware signal follows", () => {
    const s = poll(register(confirmed, { wifiPk: B, apiKeyId: OTHER_KEY }), { hasNet: false });
    expect(s.conflict).toBe("key");
    expect(s.conflictKeyIds).toEqual([OTHER_KEY, BOARD_KEY]);
  });

  it("firmware versions: Simple 0.9.0 and Round 0.11.0", () => {
    expect(firmwareSupportsWifi("simple", "0.8.9")).toBe(false);
    expect(firmwareSupportsWifi("simple", "0.9.0")).toBe(true);
    expect(firmwareSupportsWifi("round", "0.10.0")).toBe(false);
    expect(firmwareSupportsWifi("round", "0.11.0")).toBe(true);
    expect(firmwareSupportsWifi("round", null)).toBeNull();
  });
});

describe("exits", () => {
  it("(a) Setup's pin ends any conflict and drops the pending key; only Link to console unblocks", () => {
    const conflicted = register(trusted, { wifiPk: B, apiKeyId: OTHER_KEY });
    const pinned = pinKey(conflicted, B);
    expect(pinned).toMatchObject({ wifiPk: B, status: "confirmed", conflict: null, pendingPk: null });
    const blocked = blockKey(conflicted, T0);
    const stillBlocked = pinKey(blocked, B);
    expect(stillBlocked.blockedAt).toBe(blocked.blockedAt);
    expect(keyUsable(stillBlocked)).toBe(false);
    const linked = pinKey(blocked, B, true);
    expect(linked).toMatchObject({ wifiPk: B, status: "confirmed", conflict: null, blockedAt: null });
    expect(keyUsable(linked)).toBe(true);
  });

  it("(b) Block revokes every key that raised the conflict and the pending key's sender", () => {
    const s = poll(register(confirmed, { wifiPk: B, apiKeyId: OTHER_KEY }), { hasNet: false, apiKeyId: THIRD_KEY });
    expect(blockKeyIds(s).sort()).toEqual([OTHER_KEY, THIRD_KEY].sort());
    const blocked = blockKey(s, T0);
    expect(blocked).toMatchObject({ conflict: null, pendingPk: null, wifiPk: A });
    expect(blocked.blockedAt).not.toBeNull();
    expect(keyUsable(blocked)).toBe(false);
    // A Blocked row stays Blocked whatever registers.
    expect(register(blocked, { apiKeyId: THIRD_KEY })).toEqual(blocked);
    expect(blockKeyIds(confirmed)).toEqual([]);
  });

  it("(c) a confirmed key clears a firmware conflict at once on a register from its pinned key", () => {
    const s = register(confirmed, { wifiPk: null });
    expect(register(s, { apiKeyId: OTHER_KEY }).conflict).toBe("firmware");
    expect(register(s, { firmwareOk: null }).conflict).toBe("firmware");
    expect(register(s).conflict).toBeNull();
  });

  it("(c) a trusted key clears only after 2 hours with no further conflicting signal", () => {
    const s = poll(trusted, { hasNet: false });
    const clean = register(s, { now: T0 + 60_000 });
    expect(clean.conflict).toBe("firmware");
    expect(clean.conflictCleanAt).not.toBeNull();
    expect(poll(clean, { now: T0 + TRUSTED_CONFLICT_CLEAR_MS - 1 }).conflict).toBe("firmware");
    expect(poll(clean, { now: T0 + TRUSTED_CONFLICT_CLEAR_MS }).conflict).toBeNull();
    // A read evaluates it too.
    expect(settleKeyState(clean, T0 + TRUSTED_CONFLICT_CLEAR_MS).conflict).toBeNull();
    // Another conflicting poll restarts the 2 hours and needs a new register.
    const again = poll(clean, { now: T0 + 3_600_000, hasNet: false });
    expect(again.conflictCleanAt).toBeNull();
    expect(poll(again, { now: T0 + 3_600_000 + TRUSTED_CONFLICT_CLEAR_MS }).conflict).toBe("firmware");
  });

  it("(c) never clears a key conflict", () => {
    const s = register(confirmed, { wifiPk: B, apiKeyId: OTHER_KEY });
    expect(register(s).conflict).toBe("key");
  });

  it("(d) Dismiss clears only a firmware conflict on a confirmed key", () => {
    const fw = register(confirmed, { wifiPk: null });
    expect(canDismiss(fw)).toBe(true);
    expect(dismissConflict(fw).conflict).toBeNull();
    const trustedFw = poll(trusted, { hasNet: false });
    expect(canDismiss(trustedFw)).toBe(false);
    const keyConflict = register(confirmed, { wifiPk: B, apiKeyId: OTHER_KEY });
    expect(canDismiss(keyConflict)).toBe(false);
    expect(dismissConflict(keyConflict)).toEqual(keyConflict);
  });
});

describe("whose report counts", () => {
  it("only the pinned device key, with a usable key", () => {
    expect(reportCounts(trusted, BOARD_KEY, T0)).toBe(true);
    expect(reportCounts(trusted, OTHER_KEY, T0)).toBe(false);
    expect(reportCounts(confirmed, BOARD_KEY, T0)).toBe(true);
    // Pinned but not registered yet: nobody's report counts.
    expect(reportCounts(pinKey(trusted, A, true), BOARD_KEY, T0)).toBe(false);
    expect(reportCounts(pinKey(trusted, B), BOARD_KEY, T0)).toBe(false);
    // A conflict, a pending key or Block stops it, for the board's own key too.
    expect(reportCounts(register(confirmed, { wifiPk: B, apiKeyId: OTHER_KEY }), BOARD_KEY, T0)).toBe(false);
    expect(reportCounts(poll(confirmed, { hasNet: false }), BOARD_KEY, T0)).toBe(false);
    expect(reportCounts(blockKey(confirmed, T0), BOARD_KEY, T0)).toBe(false);
    expect(reportCounts(register(EMPTY_KEY_STATE), BOARD_KEY, T0)).toBe(false);
    expect(reportCounts(null, BOARD_KEY, T0)).toBe(false);
  });
});

describe("re-pin (TIN-1545)", () => {
  it("a pin of the key already held keeps the pinned device key, so reports keep counting", () => {
    const withKey = register(confirmed); // keyId set by the first register after the pin
    expect(withKey.keyId).toBe(BOARD_KEY);
    const repinned = pinKey(withKey, A);
    expect(repinned).toMatchObject({ wifiPk: A, status: "confirmed", keyId: BOARD_KEY });
    expect(reportCounts(repinned, BOARD_KEY, T0)).toBe(true);
    // A trusted key confirmed by Setup keeps its device key too.
    expect(pinKey(trusted, A)).toMatchObject({ status: "confirmed", keyId: BOARD_KEY });
  });

  it("a pin of another key clears it until a register carries the new key", () => {
    const withKey = register(confirmed);
    const other = pinKey(withKey, B);
    expect(other).toMatchObject({ wifiPk: B, status: "confirmed", keyId: null });
    expect(reportCounts(other, BOARD_KEY, T0)).toBe(false);
    expect(register(other, { wifiPk: B })).toMatchObject({ keyId: BOARD_KEY });
  });

  it("a pin from Link to console clears it even for the same key: the board gets a new device key", () => {
    const withKey = register(confirmed);
    expect(pinKey(withKey, A, true).keyId).toBeNull();
    expect(register(pinKey(withKey, A, true), { apiKeyId: OTHER_KEY })).toMatchObject({ keyId: OTHER_KEY });
  });
});
