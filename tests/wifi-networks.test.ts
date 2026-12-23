import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  EMPTY_KEY_STATE,
  addNetwork,
  addSeals,
  applyNetError,
  cancelChange,
  changeDone,
  finishChange,
  homeView,
  inUseDropped,
  isSealed,
  isWifiPk,
  keyFingerprint,
  markSent,
  mergeWifiList,
  parseNet,
  parseNetError,
  parseNetParam,
  parseWifiList,
  pollList,
  promote,
  recordReport,
  removeRole,
  servedNetRev,
  NET_PAST_MAX,
  shouldSendNetworks,
  type HomeSwitch,
  type NetRow,
} from "@/lib/wifi";
import { heldRoles, missingTargets, roleCounts, roleItem } from "@/lib/wifi-home";

const T0 = Date.parse("2026-12-08T12:00:00Z");
const AT = new Date(T0).toISOString();
const SEALED = "AQ" + "A".repeat(166);
const SEALED2 = "AQ" + "B".repeat(166);

function row(over: Partial<NetRow> & Pick<NetRow, "id" | "role">): NetRow {
  return {
    next: false,
    ssid: "Casa",
    sealed: null,
    sentRev: null,
    deliveredAt: AT,
    movedAt: null,
    reenter: false,
    ...over,
  };
}

describe("parsing", () => {
  it("wifi_list: valid lists, and malformed ones are null", () => {
    expect(parseWifiList(undefined)).toBeUndefined();
    expect(parseWifiList([{ id: "u1", role: "primary", next: false, ssid: "Casa" }])).toHaveLength(1);
    expect(parseWifiList([{ id: "U1", role: "primary", next: false, ssid: "Casa" }])).toBeNull();
    expect(parseWifiList([{ id: "u1", role: "backup", next: true, ssid: "Casa" }])).toBeNull();
    expect(
      parseWifiList([
        { id: "u1", role: "primary", next: false, ssid: "A" },
        { id: "u1", role: "secondary", next: false, ssid: "B" },
      ]),
    ).toBeNull();
    expect(parseWifiList([{ id: "u1", role: "primary", next: false, ssid: "x".repeat(33) }])).toBeNull();
    expect(parseWifiList("nope")).toBeNull();
  });

  it("every net_error form", () => {
    expect(parseNetError("open:c4")).toEqual({ kind: "open", id: "c4" });
    expect(parseNetError("missing:u2")).toEqual({ kind: "missing", id: "u2" });
    expect(parseNetError("list")).toEqual({ kind: "list" });
    expect(parseNetError("weird")).toEqual({ kind: "unknown", text: "weird" });
    expect(parseNetError(null)).toBeNull();
  });

  it("sealed and wifi_pk shapes", () => {
    expect(isSealed(SEALED)).toBe(true);
    expect(isSealed("AA" + "A".repeat(166))).toBe(false); // version byte 0x00
    expect(isSealed(SEALED.slice(1))).toBe(false);
    expect(isWifiPk("A".repeat(43))).toBe(false); // all zero
  });

  it("refuses every low-order X25519 key, with or without bit 255 set", () => {
    const lowOrder = [
      "0000000000000000000000000000000000000000000000000000000000000000",
      "0100000000000000000000000000000000000000000000000000000000000000",
      "e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800",
      "5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157",
      "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
      "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
      "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
    ];
    const sk = crypto.generateKeyPairSync("x25519").privateKey;
    for (const hex of lowOrder) {
      const bytes = Buffer.from(hex, "hex");
      expect(isWifiPk(bytes.toString("base64url")), hex).toBe(false);
      const high = Buffer.from(bytes);
      high[31] |= 0x80;
      expect(isWifiPk(high.toString("base64url")), hex + " high bit").toBe(false);
      // Each one really is low order: X25519 with it gives all zero (Node refuses it).
      let zero = true;
      try {
        const shared = crypto.diffieHellman({
          privateKey: sk,
          publicKey: crypto.createPublicKey({ key: { kty: "OKP", crv: "X25519", x: bytes.toString("base64url") }, format: "jwk" }),
        });
        zero = shared.every((b) => b === 0);
      } catch {
        zero = true;
      }
      expect(zero, hex).toBe(true);
    }
    // A real key passes.
    const pub = crypto.createPublicKey(sk).export({ format: "jwk" }).x as string;
    expect(isWifiPk(pub)).toBe(true);
  });
});

describe("when networks is sent", () => {
  const list = [row({ id: "u1", role: "primary" })];
  it("old firmware (no net) never gets networks", () => {
    expect(shouldSendNetworks({ net: null, netRev: 3, usable: true, hasList: true })).toBe(false);
  });
  it("only when the revision differs, the key is usable and the list has a primary", () => {
    expect(shouldSendNetworks({ net: 3, netRev: 3, usable: true, hasList: true })).toBe(false);
    expect(shouldSendNetworks({ net: 2, netRev: 3, usable: true, hasList: true })).toBe(true);
    expect(shouldSendNetworks({ net: 0, netRev: 3, usable: false, hasList: true })).toBe(false);
    expect(shouldSendNetworks({ net: 0, netRev: 0, usable: true, hasList: true })).toBe(false);
    expect(pollList(list)).toEqual([{ id: "u1", role: "primary", next: false, ssid: "Casa" }]);
    expect(pollList([row({ id: "u2", role: "backup" })])).toBeNull();
  });
  it("a greater net moves the console's revision past it", () => {
    expect(servedNetRev(9, 4)).toBe(10);
    expect(servedNetRev(2, 4)).toBe(4);
  });
  it("sealed goes on items that still hold a blob; markSent sets the first revision once", () => {
    const rows = [row({ id: "u1", role: "primary" }), row({ id: "c4", role: "primary", next: true, sealed: SEALED, deliveredAt: null })];
    expect(pollList(rows)?.[1]).toEqual({ id: "c4", role: "primary", next: true, ssid: "Casa", sealed: SEALED });
    const sent = markSent(rows, 5);
    expect(sent.map((r) => r.sentRev)).toEqual([5, 5]);
    expect(markSent(sent, 6).map((r) => r.sentRev)).toEqual([5, 5]);
  });
});

describe("list replace with u and console ids", () => {
  const base = [
    row({ id: "c3", role: "primary" }),
    row({ id: "c4", role: "primary", next: true, sealed: SEALED }),
    row({ id: "u2", role: "backup", ssid: "Phone" }),
  ];

  it("a u id above the recorded counter replaces that role's current row, never the console next", () => {
    const out = mergeWifiList(base, 2, [
      { id: "u5", role: "primary", next: false, ssid: "New" },
      { id: "c4", role: "primary", next: true, ssid: "Casa" },
      { id: "u2", role: "backup", next: false, ssid: "Phone" },
    ], T0);
    expect(out.uHigh).toBe(5);
    expect(out.rows.map((r) => r.id).sort()).toEqual(["c4", "u2", "u5"]);
    expect(out.rows.find((r) => r.id === "c4")).toEqual(base[1]);
    expect(out.bump).toBe(false);
  });

  it("a USB write that erased a delivered console next un-delivers it, keeps its blob and bumps (TIN-1532 item 1)", () => {
    const sent = [
      row({ id: "u1", role: "primary" }),
      row({ id: "c4", role: "primary", next: true, sealed: SEALED, sentRev: 3, deliveredAt: AT, movedAt: AT }),
      row({ id: "c6", role: "secondary", next: true, sealed: SEALED2, sentRev: 3, deliveredAt: AT }),
    ];
    // Setup wrote a new primary (Improv): the board's list now has u5 and c6 only.
    const out = mergeWifiList(sent, 1, [
      { id: "u5", role: "primary", next: false, ssid: "New" },
      { id: "c6", role: "secondary", next: true, ssid: "Casa" },
    ], T0);
    expect(out.bump).toBe(true);
    expect(out.rows.find((r) => r.id === "c4")).toEqual({ ...sent[1], sentRev: null, deliveredAt: null, movedAt: null });
    // The change still carried by the list is untouched.
    expect(out.rows.find((r) => r.id === "c6")).toEqual(sent[2]);
    // A promotion no longer counts this switch as holding c4.
    const h: HomeSwitch[] = [{ switchId: "s1", mac: "aaaaaaaaaaa1", netInUse: "u5", rows: out.rows }];
    expect(changeDone(h, "c4")).toBe(false);
  });

  it("a list that still carries every delivered change changes nothing on them; undelivered or re-enter rows are not touched", () => {
    const rows = [
      row({ id: "c4", role: "primary", next: true, sealed: SEALED, sentRev: 3, deliveredAt: AT }),
      row({ id: "c6", role: "secondary", next: true, sealed: SEALED2, sentRev: null, deliveredAt: null }),
      row({ id: "c7", role: "secondary", reenter: true, deliveredAt: null }),
    ];
    const out = mergeWifiList(rows, 0, [{ id: "c4", role: "primary", next: true, ssid: "Casa" }], T0);
    expect(out).toEqual({ rows, uHigh: 0, bump: false });
  });

  it("a u id at or below the recorded counter with no row is ignored (no resurrection)", () => {
    const out = mergeWifiList(base, 7, [
      { id: "u6", role: "primary", next: false, ssid: "Old" },
      { id: "u2", role: "backup", next: false, ssid: "Phone" },
    ], T0);
    expect(out.rows.map((r) => r.id).sort()).toEqual(["c3", "c4", "u2"]);
  });

  it("a u row the list no longer carries is deleted; console rows are kept", () => {
    const out = mergeWifiList(base, 2, [], T0);
    expect(out.rows.map((r) => r.id).sort()).toEqual(["c3", "c4"]);
  });
});

describe("net_error", () => {
  const rows = [
    row({ id: "u1", role: "primary" }),
    row({ id: "c4", role: "primary", next: true, sealed: SEALED, deliveredAt: null, sentRev: 3 }),
    row({ id: "c5", role: "backup", ssid: "Phone" }),
    // A prepared change already delivered: its blob stays until promotion.
    row({ id: "c6", role: "secondary", next: true, sealed: SEALED2, deliveredAt: AT, sentRev: 2 }),
    row({ id: "u2", role: "secondary" }),
  ];

  it("open:<id> drops only the named item and marks it re-enter", () => {
    const out = applyNetError(rows, { kind: "open", id: "c4" });
    expect(out.find((r) => r.id === "c4")).toMatchObject({ reenter: true, sealed: null });
    expect(out.filter((r) => r.reenter).map((r) => r.id)).toEqual(["c4"]);
    expect(out.find((r) => r.id === "c6")).toEqual(rows[3]);
  });

  it("missing:<id> drops only the named item, even without a blob", () => {
    const out = applyNetError(rows, { kind: "missing", id: "c5" });
    expect(out.filter((r) => r.reenter).map((r) => r.id)).toEqual(["c5"]);
    expect(out.find((r) => r.id === "c4")).toEqual(rows[1]);
  });

  it("list drops undelivered blobs only and keeps every other row, u rows included", () => {
    const out = applyNetError(rows, { kind: "list" });
    expect(out.find((r) => r.id === "c4")?.reenter).toBe(true);
    expect(out.filter((r) => r.reenter).map((r) => r.id)).toEqual(["c4"]);
    expect(out.find((r) => r.id === "c6")).toEqual(rows[3]);
    expect(pollList(out)?.map((i) => i.id)).toEqual(["u1", "u2", "c6", "c5"]);
  });

  it("list after a promotion keeps the console's current rows: no rebuild from a stale wifi_list (TIN-1532 item 11)", () => {
    // c4 was promoted on this switch; its last wifi_list (before the promotion) still named u1.
    const promoted = [row({ id: "c4", role: "primary" }), row({ id: "c5", role: "backup", ssid: "Phone" })];
    expect(applyNetError(promoted, { kind: "list" })).toEqual(promoted);
  });

  it("an unknown value changes nothing", () => {
    expect(applyNetError(rows, { kind: "unknown", text: "x" })).toEqual(rows);
  });

  it("dropping the only primary leaves no list to send", () => {
    const only = [row({ id: "c9", role: "primary", sealed: SEALED, deliveredAt: null })];
    expect(pollList(applyNetError(only, { kind: "open", id: "c9" }))).toBeNull();
  });
});

function home(): HomeSwitch[] {
  return [
    {
      switchId: "s1",
      mac: "aaaaaaaaaaa1",
      netInUse: "u1",
      rows: [row({ id: "u1", role: "primary" }), row({ id: "c4", role: "primary", next: true, sealed: SEALED, sentRev: 2, deliveredAt: AT })],
    },
    {
      switchId: "s2",
      mac: "aaaaaaaaaaa2",
      netInUse: "u3",
      rows: [row({ id: "u3", role: "primary" }), row({ id: "c4", role: "primary", next: true, sealed: SEALED2, deliveredAt: null })],
    },
  ];
}

describe("per-home promotion, cancel and finish", () => {
  it("promotes only when every switch that received the change moved to it", () => {
    const h = home();
    expect(changeDone(h, "c4")).toBe(false);
    h[0].rows = recordReport(h[0].rows, { net: 2, wifi: "c4", now: T0 });
    expect(h[0].rows[1].movedAt).not.toBeNull();
    // s2 never received it: it does not hold the promotion back.
    expect(changeDone(h, "c4")).toBe(true);
    const out = promote(h, "c4");
    expect(out.get("s1")).toEqual([expect.objectContaining({ id: "c4", next: false, sealed: null })]);
    // A switch that had not received it keeps its blob, now as current.
    expect(out.get("s2")).toEqual([expect.objectContaining({ id: "c4", next: false, sealed: SEALED2 })]);
    // ... until it reports wifi on it.
    const s2 = recordReport(out.get("s2") ?? [], { net: 9, wifi: "c4", now: T0 });
    expect(s2[0].sealed).toBeNull();
  });

  it("cancel only before any switch moved", () => {
    const h = home();
    const ok = cancelChange(h, "primary");
    expect(ok.ok && [...ok.rows.values()].flat().some((r) => r.id === "c4")).toBe(false);
    h[1].rows = recordReport(h[1].rows, { net: null, wifi: "c4", now: T0 });
    expect(cancelChange(h, "primary")).toEqual({ ok: false, error: "change_in_use" });
    expect(cancelChange(h, "secondary")).toEqual({ ok: false, error: "no_change" });
  });

  it("finish promotes now and names the stragglers", () => {
    const h = home();
    h[0].rows = recordReport(h[0].rows, { net: 2, wifi: "c4", now: T0 });
    const out = finishChange(h, "primary");
    expect(out.ok && out.promoted).toEqual(["aaaaaaaaaaa1", "aaaaaaaaaaa2"]);
    expect(out.ok && out.notMoved).toEqual(["aaaaaaaaaaa2"]);
  });

  it("remove: never the primary, never a network a switch is on", () => {
    const h = home();
    expect(removeRole(h, "primary")).toEqual({ ok: false, error: "primary_required" });
    h[0].rows.push(row({ id: "c8", role: "backup", ssid: "Phone" }));
    h[0].netInUse = "c8";
    expect(removeRole(h, "backup")).toEqual({ ok: false, error: "network_in_use", switches: ["aaaaaaaaaaa1"] });
    h[0].netInUse = "u1";
    const out = removeRole(h, "backup");
    expect(out.ok && out.rows.get("s1")?.some((r) => r.role === "backup")).toBe(false);
  });

  it("create: a role without a network becomes current, a primary gets a change, one change at a time", () => {
    const seals = new Map([["s1", SEALED]]);
    const backup = addNetwork(home(), { mode: "create", id: "c9", role: "backup", ssid: "Phone", seals });
    expect(backup.ok && backup.rows.get("s1")?.find((r) => r.id === "c9")?.next).toBe(false);
    expect(backup.ok && backup.rows.get("s2")?.some((r) => r.id === "c9")).toBe(false);
    expect(addNetwork(home(), { mode: "create", id: "c9", role: "primary", ssid: "X", seals })).toEqual({
      ok: false,
      error: "change_pending",
    });
    expect(addNetwork(home(), { mode: "replace", id: "c9", role: "primary", ssid: "X", seals })).toEqual({
      ok: false,
      error: "use_change",
    });
  });

  it("seals: re-enter a dropped item; a u id cannot be sealed by the console", () => {
    const h = home();
    h[1].rows = applyNetError(h[1].rows, { kind: "open", id: "c4" });
    const out = addSeals(h, "c4", new Map([["s1", SEALED], ["s2", SEALED2]]));
    expect(out.ok && out.skipped).toEqual(["aaaaaaaaaaa1"]);
    expect(out.ok && out.rows.get("s2")?.find((r) => r.id === "c4")).toMatchObject({ reenter: false, sealed: SEALED2 });
    expect(addSeals(h, "u1", new Map([["s1", SEALED]]))).toEqual({ ok: false, error: "no_network" });
  });
});

describe("home view", () => {
  const pk = "lOA59w7_o7azx_RmYCZMbnZFfvrhYtovmzI0u4XEaXM";
  const view = homeView(
    "001788FFFE123456",
    home().map((sw, i) => ({
      switchId: sw.switchId,
      mac: sw.mac,
      label: null,
      product: "simple",
      firmware: i === 0 ? "0.9.0" : "0.8.0",
      key: i === 0 ? { ...EMPTY_KEY_STATE, wifiPk: pk, status: "confirmed" } : { ...EMPTY_KEY_STATE, pendingPk: pk, status: "pending" },
      netInUse: sw.netInUse,
      netInUseSince: null,
      wifiSignal: i === 0 ? { rssi: -76, drops: 2, reason: 200, uptimeMin: 300, txPower: null, txLimit: null, seenAt: "2026-12-23T08:30:00.000Z" } : null,
      reportsAccessPoints: false, accessPoint: null,
      rows: sw.rows.map(({ sealed, ...r }) => ({ ...r, hasSealed: sealed !== null })),
    })),
    T0,
  );

  it("carries each switch's Wi-Fi report, null without one", () => {
    expect(view.switches[0].wifi_signal).toEqual({ rssi: -76, drops: 2, reason: 200, uptimeMin: 300, txPower: null, txLimit: null, seenAt: "2026-12-23T08:30:00.000Z" });
    expect(view.switches[1].wifi_signal).toBeNull();
  });

  it("never carries a blob", () => {
    expect(JSON.stringify(view)).not.toContain(SEALED.slice(0, 40));
    expect(JSON.stringify(view)).not.toContain("sealed\"");
  });

  it("gives wifi_pk only for a usable key, and fingerprints", () => {
    expect(view.switches[0]).toMatchObject({ wifi_capable: true, key: "confirmed", wifi_pk: pk, fingerprint: "39a7 3127 de6e 947d" });
    expect(view.switches[1]).toMatchObject({ wifi_capable: false, key: "pending", fingerprint: null, pending_fingerprint: "39a7 3127 de6e 947d" });
    expect(view.switches[1]).not.toHaveProperty("wifi_pk");
    expect(view.roles.primary.next).toMatchObject({ id: "c4", sealed_for: 2, received: 1, moved: 0, can_cancel: true });
  });
});

describe("home view counts: assigned and delivered", () => {
  function view(rowsBySwitch: NetRow[][], blocked: number[] = []) {
    return homeView(
      "001788FFFE123456",
      rowsBySwitch.map((rows, i) => ({
        switchId: `s${i}`,
        mac: `aaaaaaaaaaa${i}`,
        label: null,
        product: "simple",
        firmware: "0.9.0",
        key: { ...EMPTY_KEY_STATE, blockedAt: blocked.includes(i) ? AT : null },
        netInUse: null,
        netInUseSince: null,
        wifiSignal: null,
        reportsAccessPoints: false, accessPoint: null,
        rows: rows.map(({ sealed, ...r }) => ({ ...r, hasSealed: sealed !== null })),
      })),
      T0,
    );
  }
  const backup = (over: Partial<NetRow> = {}) => row({ id: "c1", role: "backup", ssid: "Phone", ...over });

  it("all delivered: assigned equals delivered", () => {
    expect(view([[backup()], [backup()], [backup()]]).roles.backup.current).toEqual([
      { ssid: "Phone", switches: 3, delivered: 3 },
    ]);
  });

  it("some waiting: the count of the rows the console holds is not the count received", () => {
    const v = view([[backup()], [backup({ deliveredAt: null, sealed: SEALED })], [backup({ deliveredAt: null, sealed: SEALED })]]);
    expect(v.roles.backup.current).toEqual([{ ssid: "Phone", switches: 3, delivered: 1 }]);
  });

  it("none delivered: assigned is kept and delivered is zero", () => {
    const v = view([[backup({ deliveredAt: null, sealed: SEALED })], [backup({ deliveredAt: null, sealed: SEALED })]]);
    expect(v.roles.backup.current).toEqual([{ ssid: "Phone", switches: 2, delivered: 0 }]);
  });

  it("a switch with two roles counts once in each, by that role's row", () => {
    const primary = row({ id: "u1", role: "primary", ssid: "Casa" });
    const v = view([
      [primary, backup()],
      [{ ...primary }, backup({ deliveredAt: null, sealed: SEALED })],
    ]);
    expect(v.roles.primary.current).toEqual([{ ssid: "Casa", switches: 2, delivered: 2 }]);
    expect(v.roles.backup.current).toEqual([{ ssid: "Phone", switches: 2, delivered: 1 }]);
  });

  // Three switches hold the old network delivered; s2 is not sealed, so the change skips it.
  function skipped(role: "backup" | "primary", ssid: string, mode: "replace" | "finish", oldId = "c1") {
    const old = (id: string) => row({ id, role, ssid: role === "backup" ? "Phone" : "Casa" });
    let home: HomeSwitch[] = ["s0", "s1", "s2"].map((switchId, i) => ({
      switchId,
      mac: `aaaaaaaaaaa${i}`,
      netInUse: null,
      rows: [old(oldId)],
    }));
    const seals = new Map([["s0", SEALED], ["s1", SEALED]]);
    const added = addNetwork(home, { mode: mode === "replace" ? "replace" : "create", id: "c2", role, ssid, seals });
    if (!added.ok) throw new Error(added.error);
    home = home.map((sw) => ({
      ...sw,
      rows: (added.rows.get(sw.switchId) ?? []).map((r) => (r.id === "c2" ? { ...r, deliveredAt: AT, movedAt: mode === "finish" ? AT : null } : r)),
    }));
    if (mode === "finish") {
      const done = finishChange(home, role);
      if (!done.ok) throw new Error(done.error);
      home = home.map((sw) => ({ ...sw, rows: done.rows.get(sw.switchId) ?? [] }));
    }
    return view(home.map((sw) => sw.rows));
  }

  it("Replace with a new SSID: the skipped switch is not counted as received", () => {
    expect(skipped("backup", "Phone 2", "replace").roles.backup.current).toEqual([{ ssid: "Phone 2", switches: 2, delivered: 2 }]);
  });

  it("Replace with the same SSID: the skipped switch is not counted either", () => {
    expect(skipped("backup", "Phone", "replace").roles.backup.current).toEqual([{ ssid: "Phone", switches: 2, delivered: 2 }]);
  });

  it("Finish of a primary change: the skipped switch is not counted", () => {
    expect(skipped("primary", "Casa 2", "finish").roles.primary.current).toEqual([{ ssid: "Casa 2", switches: 2, delivered: 2 }]);
  });

  it("a blocked switch that never got the network is not waiting", () => {
    const v = view([[backup()], [backup({ deliveredAt: null, sealed: SEALED })], [backup({ deliveredAt: null, sealed: SEALED })]], [2]);
    expect(v.roles.backup.current).toEqual([{ ssid: "Phone", switches: 2, delivered: 1 }]);
  });

  // Rule A: once a role has a console item, board (`u`) rows of that role count as neither
  // received nor waiting. s2 is set up over USB and the change skips it.
  it("USB origin, Replace backup with the same SSID: the skipped switch is not received", () => {
    expect(skipped("backup", "Phone", "replace", "u1").roles.backup.current).toEqual([{ ssid: "Phone", switches: 2, delivered: 2 }]);
  });

  it("USB origin, Replace backup with a new SSID: the skipped switch is not received", () => {
    expect(skipped("backup", "Phone 2", "replace", "u1").roles.backup.current).toEqual([{ ssid: "Phone 2", switches: 2, delivered: 2 }]);
  });

  it("USB origin, Finish primary with the same SSID: the skipped switch is not received", () => {
    expect(skipped("primary", "Casa", "finish", "u1").roles.primary.current).toEqual([{ ssid: "Casa", switches: 2, delivered: 2 }]);
  });

  it("a role with only USB rows counts as before, grouped by SSID", () => {
    const u = (id: string) => row({ id, role: "primary", ssid: "Casa" });
    const v = view([[u("u1")], [u("u1")], [u("u3")]]);
    expect(v.roles.primary.current).toEqual([{ ssid: "Casa", switches: 3, delivered: 3 }]);
  });

  it("a switch added over USB after a console change is not received for that role (accepted cost)", () => {
    const c5 = (over: Partial<NetRow> = {}) => row({ id: "c5", role: "primary", ssid: "Casa", ...over });
    const v = view([[c5()], [c5()], [row({ id: "u1", role: "primary", ssid: "Casa" })]]);
    expect(v.roles.primary.current).toEqual([{ ssid: "Casa", switches: 2, delivered: 2 }]);
  });

  it("mixed USB and console rows: only the console item's switches count", () => {
    const usb = row({ id: "u2", role: "backup", ssid: "USB Phone" });
    const v = view([[usb], [{ ...usb }], [backup({ id: "c7" })]]);
    expect(v.roles.backup.current).toEqual([{ ssid: "Phone", switches: 1, delivered: 1 }]);
  });

  it("ignores a prepared change and a re-enter row", () => {
    const v = view([
      [backup(), backup({ id: "c2", next: true, ssid: "New" })],
      [backup({ reenter: true, deliveredAt: null })],
    ]);
    expect(v.roles.backup.current).toEqual([{ ssid: "Phone", switches: 1, delivered: 1 }]);
  });
});

describe("sealed format v1: the test vector in docs/device-api.md", () => {
  const doc = readFileSync(new URL("../docs/device-api.md", import.meta.url), "utf8");
  const field = (name: string) => {
    const m = new RegExp("\\| " + name.replace(/[`()]/g, (c) => "\\" + c) + " \\| `([^`]+)`").exec(doc);
    if (!m) throw new Error(`no ${name} in the vector`);
    return m[1];
  };

  it("opens with the board key, and its fingerprint matches", () => {
    const sk = Buffer.from(field("board `sk` (X25519 private, hex)"), "hex");
    const wifiPk = field("`wifi_pk`");
    const sealed = field("`sealed`");
    expect(isWifiPk(wifiPk)).toBe(true);
    expect(isSealed(sealed)).toBe(true);
    expect(keyFingerprint(wifiPk)).toBe(/\| fingerprint \| ([0-9a-f ]+) \|/.exec(doc)?.[1]);

    const priv = crypto.createPrivateKey({
      key: Buffer.concat([Buffer.from("302e020100300506032b656e04220420", "hex"), sk]),
      format: "der",
      type: "pkcs8",
    });
    expect(Buffer.from(crypto.createPublicKey(priv).export({ format: "jwk" }).x as string, "base64url").toString("base64url")).toBe(wifiPk);
    const blob = Buffer.from(sealed, "base64url");
    const epk = blob.subarray(1, 33);
    const shared = crypto.diffieHellman({
      privateKey: priv,
      publicKey: crypto.createPublicKey({ key: { kty: "OKP", crv: "X25519", x: epk.toString("base64url") }, format: "jwk" }),
    });
    const mac = "aabbccddeeff";
    const info = Buffer.concat([Buffer.from("hue-wifi-v1"), Buffer.from(mac)]);
    const key = Buffer.from(crypto.hkdfSync("sha256", shared, Buffer.concat([epk, Buffer.from(wifiPk, "base64url")]), info, 32));
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, blob.subarray(33, 45));
    decipher.setAAD(Buffer.concat([Buffer.from(mac), Buffer.from([0]), Buffer.from("backup"), Buffer.from([0]), Buffer.from("Tomas’s iPhone")]));
    decipher.setAuthTag(blob.subarray(110, 126));
    const pt = Buffer.concat([decipher.update(blob.subarray(45, 110)), decipher.final()]);
    expect(pt.length).toBe(65);
    expect(pt[64]).toBe(8);
    expect(pt.subarray(0, 8).toString()).toBe("hunter22");
    expect(pt.subarray(8, 64).every((b) => b === 0)).toBe(true);
  });
});

describe("bounded net (TIN-1545)", () => {
  it("1 to 9 digits is a revision; 10 or more digits is present but invalid", () => {
    expect(parseNetParam("0")).toEqual({ net: 0, present: true });
    expect(parseNetParam("999999999")).toEqual({ net: 999999999, present: true });
    expect(parseNetParam("1000000000")).toEqual({ net: null, present: true });
    expect(parseNetParam("2147483648")).toEqual({ net: null, present: true });
    expect(parseNetParam("99999999999999999999")).toEqual({ net: null, present: true });
    expect(parseNetParam("-1")).toEqual({ net: null, present: true });
    expect(parseNetParam("")).toEqual({ net: null, present: true });
    expect(parseNetParam(null)).toEqual({ net: null, present: false });
    expect(parseNet("1000000000")).toBeNull();
  });
});

describe("served revisions stay readable (TIN-1545 fix round)", () => {
  it("every revision servedNetRev returns passes parseNet, with room for list bumps", () => {
    const nets = [null, 0, 1, 9, 899_999_998, 899_999_999, 900_000_000, 999_999_998, 999_999_999];
    const revs = [0, 1, 4, 899_999_999, 900_000_000];
    for (const net of nets) {
      for (const rev of revs) {
        const served = servedNetRev(net, rev);
        expect(parseNet(String(served)), `net=${net} rev=${rev}`).toBe(served);
        // Moving past a reported net never goes above NET_PAST_MAX.
        if (served !== rev) expect(served).toBeLessThanOrEqual(NET_PAST_MAX);
      }
    }
    expect(servedNetRev(999_999_999, 4)).toBe(4);
    expect(servedNetRev(899_999_999, 4)).toBe(900_000_000);
  });
});

describe("replace the backup checks the network in use (TIN-1545)", () => {
  function withBackup(): HomeSwitch[] {
    const h = home();
    h[0].rows.push(row({ id: "c8", role: "backup", ssid: "Phone" }));
    h[1].rows.push(row({ id: "c8", role: "backup", ssid: "Phone" }));
    return h;
  }

  it("refuses with network_in_use when a switch that gets the new backup is on its current backup", () => {
    const h = withBackup();
    h[1].netInUse = "c8";
    const seals = new Map([["s1", SEALED], ["s2", SEALED2]]);
    expect(addNetwork(h, { mode: "replace", id: "c9", role: "backup", ssid: "Phone 2", seals })).toEqual({
      ok: false,
      error: "network_in_use",
      switches: ["aaaaaaaaaaa2"],
    });
  });

  it("replaces when no switch is on it, or the switch on it keeps its backup (no sealed copy)", () => {
    const seals = new Map([["s1", SEALED]]);
    const free = addNetwork(withBackup(), { mode: "replace", id: "c9", role: "backup", ssid: "Phone 2", seals });
    expect(free.ok && free.rows.get("s1")?.filter((r) => r.role === "backup").map((r) => r.id)).toEqual(["c9"]);
    const h = withBackup();
    h[1].netInUse = "c8";
    const kept = addNetwork(h, { mode: "replace", id: "c9", role: "backup", ssid: "Phone 2", seals });
    expect(kept.ok).toBe(true);
    expect(kept.ok && kept.rows.get("s2")?.some((r) => r.id === "c8")).toBe(true);
  });
});

describe("Send to {n} more switches: the card count and n agree, and the seals move the count", () => {
  const PK = "lOA59w7_o7azx_RmYCZMbnZFfvrhYtovmzI0u4XEaXM";
  const primary = row({ id: "u1", role: "primary" });
  const backup = (over: Partial<NetRow> = {}) => row({ id: "c5", role: "backup", ssid: "Phone", ...over });
  function homeOf(rowsBySwitch: NetRow[][], netInUse: (string | null)[] = []): HomeSwitch[] {
    return rowsBySwitch.map((rows, i) => ({ switchId: `s${i}`, mac: `aaaaaaaaaaa${i}`, netInUse: netInUse[i] ?? "u1", rows }));
  }
  function viewOf(h: HomeSwitch[]) {
    return homeView(
      "001788FFFE123456",
      h.map((sw) => ({
        switchId: sw.switchId,
        mac: sw.mac,
        label: null,
        product: "simple",
        firmware: "0.9.0",
        key: { ...EMPTY_KEY_STATE, wifiPk: PK, status: "confirmed" as const },
        netInUse: sw.netInUse,
        netInUseSince: null,
        wifiSignal: null,
        reportsAccessPoints: false, accessPoint: null,
        rows: sw.rows.map(({ sealed, ...r }) => ({ ...r, hasSealed: sealed !== null })),
      })),
      T0,
    );
  }

  it("each switch is counted on the card, or is a target, or is named; after the seals the card counts them", () => {
    const h = homeOf(
      [
        [primary, backup()],
        [primary, backup({ deliveredAt: null, sealed: SEALED })],
        [primary],
        [primary, row({ id: "u2", role: "backup", ssid: "Phone" })],
        [primary, row({ id: "c3", role: "backup", ssid: "Old" })],
        [primary, row({ id: "u2", role: "backup", ssid: "Phone" })],
      ],
      ["u1", "u1", "u1", "u1", "u1", "u2"],
    );
    const view = viewOf(h);
    const item = roleItem(view, "backup");
    expect(item?.id).toBe("c5");
    const { targets, left } = missingTargets(view, "c5");
    const counts = roleCounts(view, "backup");
    expect(counts).toEqual({ assigned: 2, delivered: 1, waiting: 1 });
    expect(targets.map((t) => t.mac)).toEqual(["aaaaaaaaaaa2", "aaaaaaaaaaa3", "aaaaaaaaaaa4"]);
    expect(left.map((l) => [l.item.mac, l.reason])).toEqual([["aaaaaaaaaaa5", "in_use"]]);
    expect(counts.assigned + targets.length + left.length).toBe(h.length);

    // The browser sends seals for exactly these switches; the route's addSeals takes them all.
    const seals = new Map(targets.map((t) => [`s${t.mac.slice(-1)}`, SEALED2]));
    const out = addSeals(h, "c5", seals);
    expect(out.ok && out.skipped).toEqual([]);
    const after = viewOf(h.map((sw) => ({ ...sw, rows: out.ok ? (out.rows.get(sw.switchId) ?? sw.rows) : sw.rows })));
    // Waiting until each reports it; then none left to send to but the one on its own backup.
    expect(roleCounts(after, "backup")).toEqual({ assigned: 5, delivered: 1, waiting: 4 });
    expect(missingTargets(after, "c5").targets).toEqual([]);
    // The switch on its own backup kept it: it was never sent to.
    expect(after.switches[5].networks.map((n) => n.id)).toEqual(["u1", "u2"]);
  });
});

describe("seals over a credential a switch is on: role-aware (TIN-1547 item 1, TIN-1532 item 2)", () => {
  const PK = "lOA59w7_o7azx_RmYCZMbnZFfvrhYtovmzI0u4XEaXM";

  it("re-enter of a promoted primary on a switch on its own u1: it gets the item as current", () => {
    // c5 was promoted on s0; s1 could not open it (re-enter) and is still on u1.
    const h: HomeSwitch[] = [
      { switchId: "s0", mac: "aaaaaaaaaaa0", netInUse: "c5", rows: [row({ id: "c5", role: "primary", ssid: "Casa 2" })] },
      {
        switchId: "s1",
        mac: "aaaaaaaaaaa1",
        netInUse: "u1",
        rows: [row({ id: "u1", role: "primary" }), row({ id: "c5", role: "primary", next: true, ssid: "Casa 2", reenter: true, deliveredAt: null })],
      },
    ];
    const out = addSeals(h, "c5", new Map([["s1", SEALED]]));
    expect(out.ok && out.inUse).toEqual([]);
    expect(out.ok && out.rows.get("s1")).toEqual([
      expect.objectContaining({ id: "c5", role: "primary", next: false, ssid: "Casa 2", sealed: SEALED, reenter: false }),
    ]);
  });

  it("the template is the item the switches hold, not a re-enter mark of it", () => {
    // The re-enter mark comes first and still says next: the promoted row must win.
    const h: HomeSwitch[] = [
      { switchId: "s1", mac: "aaaaaaaaaaa1", netInUse: null, rows: [row({ id: "c5", role: "primary", next: true, reenter: true, deliveredAt: null })] },
      { switchId: "s0", mac: "aaaaaaaaaaa0", netInUse: null, rows: [row({ id: "c5", role: "primary" })] },
    ];
    const out = addSeals(h, "c5", new Map([["s1", SEALED]]));
    expect(out.ok && out.rows.get("s1")?.[0]).toMatchObject({ id: "c5", next: false, reenter: false });
  });

  it("with every row of the item marked re-enter, the template prefers the current one (Gemini P3-3)", () => {
    // s1 failed c5 while it was a change; s0 had it promoted, then a voiding pin marked it too.
    const h: HomeSwitch[] = [
      { switchId: "s1", mac: "aaaaaaaaaaa1", netInUse: null, rows: [row({ id: "c5", role: "primary", next: true, reenter: true, deliveredAt: null })] },
      { switchId: "s0", mac: "aaaaaaaaaaa0", netInUse: null, rows: [row({ id: "c5", role: "primary", reenter: true, deliveredAt: null })] },
    ];
    const out = addSeals(h, "c5", new Map([["s0", SEALED], ["s1", SEALED2]]));
    expect(out.ok && out.rows.get("s0")?.[0]).toMatchObject({ id: "c5", next: false, reenter: false });
    expect(out.ok && out.rows.get("s1")?.[0]).toMatchObject({ id: "c5", next: false, reenter: false });
  });

  it("a backup re-seal over the backup a switch is on: that switch is left out (in_use), the others are stored", () => {
    const h: HomeSwitch[] = [
      { switchId: "s0", mac: "aaaaaaaaaaa0", netInUse: "c1", rows: [row({ id: "c1", role: "primary" }), row({ id: "c5", role: "backup", ssid: "Phone" })] },
      { switchId: "s1", mac: "aaaaaaaaaaa1", netInUse: "u2", rows: [row({ id: "c1", role: "primary" }), row({ id: "u2", role: "backup", ssid: "Hotspot" })] },
      { switchId: "s2", mac: "aaaaaaaaaaa2", netInUse: "c1", rows: [row({ id: "c1", role: "primary" }), row({ id: "u3", role: "backup", ssid: "Hotspot" })] },
    ];
    const out = addSeals(h, "c5", new Map([["s1", SEALED], ["s2", SEALED2]]));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.inUse).toEqual(["aaaaaaaaaaa1"]);
    expect(out.skipped).toEqual(["aaaaaaaaaaa1"]);
    expect(out.rows.get("s1")).toEqual(h[1].rows);
    expect(out.rows.get("s2")?.map((r) => r.id).sort()).toEqual(["c1", "c5"]);
    // The view of that write: the switch left out keeps its own backup.
    const view = homeView(
      "001788FFFE123456",
      h.map((sw) => ({
        switchId: sw.switchId,
        mac: sw.mac,
        label: null,
        product: "simple",
        firmware: "0.9.0",
        key: { ...EMPTY_KEY_STATE, wifiPk: PK, status: "confirmed" as const },
        netInUse: sw.netInUse,
        netInUseSince: null,
        wifiSignal: null,
        reportsAccessPoints: false, accessPoint: null,
        rows: (out.rows.get(sw.switchId) ?? sw.rows).map(({ sealed, ...r }) => ({ ...r, hasSealed: sealed !== null })),
      })),
      T0,
    );
    expect(view.switches[1].networks.map((n) => n.id)).toEqual(["c1", "u2"]);
  });

  it("the only row of a role a switch is on is protected; a same-role replacement is not", () => {
    const sw: HomeSwitch = { switchId: "s0", mac: "aaaaaaaaaaa0", netInUse: "u1", rows: [row({ id: "u1", role: "secondary" })] };
    expect(inUseDropped([sw], new Map([["s0", []]]))).toEqual(["aaaaaaaaaaa0"]);
    expect(inUseDropped([sw], new Map([["s0", [row({ id: "c9", role: "secondary" })]]]))).toEqual([]);
    expect(inUseDropped([sw], new Map([["s0", [row({ id: "c9", role: "primary" })]]]))).toEqual(["aaaaaaaaaaa0"]);
    // A re-enter row of the role is not a replacement.
    expect(inUseDropped([sw], new Map([["s0", [row({ id: "c9", role: "secondary", reenter: true })]]]))).toEqual(["aaaaaaaaaaa0"]);
    // The backup is always protected, even with another backup listed.
    const onBackup: HomeSwitch = { switchId: "s0", mac: "aaaaaaaaaaa0", netInUse: "u2", rows: [row({ id: "u2", role: "backup" })] };
    expect(inUseDropped([onBackup], new Map([["s0", [row({ id: "c9", role: "backup" })]]]))).toEqual(["aaaaaaaaaaa0"]);
  });

  it("net_in_use naming a voided (re-enter) row or no row at all does not hold anything back (after a pin of a new key)", () => {
    // NEW-2: the pin voided c3 and deleted u1; net_in_use keeps the old id until the next poll.
    const voided: HomeSwitch = { switchId: "s0", mac: "aaaaaaaaaaa0", netInUse: "c3", rows: [row({ id: "c3", role: "secondary", reenter: true, deliveredAt: null })] };
    expect(removeRole([voided], "secondary")).toMatchObject({ ok: true });
    const gone: HomeSwitch = { switchId: "s0", mac: "aaaaaaaaaaa0", netInUse: "u1", rows: [row({ id: "c3", role: "secondary", reenter: true, deliveredAt: null })] };
    expect(removeRole([gone], "secondary")).toMatchObject({ ok: true });
    const out = addSeals([voided], "c3", new Map([["s0", SEALED]]));
    expect(out.ok && out.inUse).toEqual([]);
  });

  it("remove and Replace backup keep refusing the whole request", () => {
    const h = home();
    h[0].rows.push(row({ id: "c8", role: "secondary", ssid: "Up" }));
    h[0].netInUse = "c8";
    expect(removeRole(h, "secondary")).toEqual({ ok: false, error: "network_in_use", switches: ["aaaaaaaaaaa1"] });
  });
});

describe("the role's newest item counts re-enter rows and skips Blocked-only items (TIN-1549)", () => {
  function view(rowsBySwitch: NetRow[][], blocked: number[] = []) {
    return homeView(
      "001788FFFE123456",
      rowsBySwitch.map((rows, i) => ({
        switchId: `s${i}`,
        mac: `aaaaaaaaaaa${i}`,
        label: null,
        product: "simple",
        firmware: "0.9.0",
        key: { ...EMPTY_KEY_STATE, blockedAt: blocked.includes(i) ? AT : null },
        netInUse: null,
        netInUseSince: null,
        wifiSignal: null,
        reportsAccessPoints: false, accessPoint: null,
        rows: rows.map(({ sealed, ...r }) => ({ ...r, hasSealed: sealed !== null })),
      })),
      T0,
    );
  }

  it("Replace backup c3 → c7 with the same SSID, s2 skipped, s0 and s1 re-enter c7: s2's c3 is not received", () => {
    const c3 = row({ id: "c3", role: "backup", ssid: "Phone" });
    const c7 = row({ id: "c7", role: "backup", ssid: "Phone", reenter: true, deliveredAt: null });
    const v = view([[{ ...c7 }], [{ ...c7 }], [c3]]);
    // The role still has its network (the card keeps Replace and Remove), but no switch counts.
    expect(v.roles.backup.current).toEqual([{ ssid: "Phone", switches: 0, delivered: 0 }]);
    expect(roleCounts(v, "backup")).toEqual({ assigned: 0, delivered: 0, waiting: 0 });
    expect(roleItem(v, "backup")).toEqual({ id: "c7", role: "backup", ssid: "Phone" });
    // So "Send to more switches" never offers the older c3 (addSeals would swap c7 for it).
    expect(missingTargets(v, "c3").item).toBeNull();
  });

  it("Gemini P2-1: replace backup c3 → c7 (new SSID), the c7 holders re-enter: the card shows c7, Replace works, s2 is not received", () => {
    const c3 = row({ id: "c3", role: "backup", ssid: "Phone" });
    const c7 = row({ id: "c7", role: "backup", ssid: "Phone 2", reenter: true, deliveredAt: null });
    const v = view([[{ ...c7 }], [{ ...c7 }], [c3]]);
    expect(v.roles.backup.current).toEqual([{ ssid: "Phone 2", switches: 0, delivered: 0 }]);
    expect(heldRoles(v, v.switches[2])).toEqual({ held: 1, received: 0, of: 1 });
    // The card's Replace (PUT …/backup) is accepted; Add would be refused, and is not offered.
    const home: HomeSwitch[] = [[{ ...c7 }], [{ ...c7 }], [c3]].map((rows, i) => ({ switchId: `s${i}`, mac: `aaaaaaaaaaa${i}`, netInUse: null, rows }));
    const seals = new Map([["s0", SEALED], ["s1", SEALED], ["s2", SEALED2]]);
    expect(addNetwork(home, { mode: "replace", id: "c9", role: "backup", ssid: "Phone 3", seals }).ok).toBe(true);
    expect(addNetwork(home, { mode: "create", id: "c9", role: "backup", ssid: "Phone 3", seals })).toEqual({ ok: false, error: "use_replace" });
    // Remove (DELETE …/backup) is accepted too.
    expect(removeRole(home, "backup").ok).toBe(true);
  });

  it("a voided secondary (every holder re-enters, nobody else holds one) still shows its SSID with no switch", () => {
    const v = view([[row({ id: "c4", role: "secondary", ssid: "Up", reenter: true, deliveredAt: null })]]);
    expect(v.roles.secondary.current).toEqual([{ ssid: "Up", switches: 0, delivered: 0 }]);
  });

  it("a newer item only on a Blocked switch that never got it does not hide the role's network", () => {
    const c3 = row({ id: "c3", role: "backup", ssid: "Phone" });
    const v = view([[c3], [{ ...c3 }], [row({ id: "c7", role: "backup", ssid: "Phone 2", deliveredAt: null, sealed: SEALED })]], [2]);
    expect(v.roles.backup.current).toEqual([{ ssid: "Phone", switches: 2, delivered: 2 }]);
    expect(roleItem(v, "backup")).toEqual({ id: "c3", role: "backup", ssid: "Phone" });
  });

  it("a Blocked switch that did receive the newer item still makes it the newest", () => {
    const c3 = row({ id: "c3", role: "backup", ssid: "Phone" });
    const v = view([[c3], [row({ id: "c7", role: "backup", ssid: "Phone 2" })]], [1]);
    expect(v.roles.backup.current).toEqual([{ ssid: "Phone 2", switches: 1, delivered: 1 }]);
  });

  it("re-enter entries carry next, so a re-enter mark of a prepared change is not a current item", () => {
    const v = view([[row({ id: "c3", role: "primary" }), row({ id: "c9", role: "primary", next: true, reenter: true, deliveredAt: null })]]);
    expect(v.switches[0].reenter).toEqual([{ id: "c9", role: "primary", next: true, ssid: "Casa" }]);
    expect(roleItem(v, "primary")?.id).toBe("c3");
  });
});

describe("a pin and the board's identity (NEW-1, NEW-2)", () => {
  it("HUECLR, a new SSID, Link, register: u1 is the new SSID and the list is sendable (no `list` error)", () => {
    // Before: the old identity's u1 ("Old"), a delivered console backup, counter at 1.
    // The pin of the new key (writePin, tests/wifi-scope.test.ts) deletes u1, marks c3 re-enter and
    // resets the counter to 0. The board, cleared, starts its ids again at u1.
    const voided = [row({ id: "c3", role: "backup", ssid: "Phone", reenter: true, deliveredAt: null })];
    const merged = mergeWifiList(voided, 0, [{ id: "u1", role: "primary", next: false, ssid: "New" }], T0);
    expect(merged.rows.find((r) => r.id === "u1")).toMatchObject({ ssid: "New", reenter: false });
    expect(pollList(merged.rows)).toEqual([{ id: "u1", role: "primary", next: false, ssid: "New" }]);
  });

  it("without the reset (the old code kept u1 and its counter) the new u1 would be ignored", () => {
    const stale = [row({ id: "u1", role: "primary", ssid: "Old" })];
    const merged = mergeWifiList(stale, 1, [{ id: "u1", role: "primary", next: false, ssid: "New" }], T0);
    expect(merged.rows.find((r) => r.id === "u1")?.ssid).toBe("Old");
  });

  it("a same-key pin keeps the counter, so a stale wifi_list can't bring back a u row the console dropped", () => {
    // c4 was promoted over u1 (counter 1). A register still carrying u1 arrives after a Detect pin.
    const promoted = [row({ id: "c4", role: "primary" })];
    const merged = mergeWifiList(promoted, 1, [{ id: "u1", role: "primary", next: false, ssid: "Old" }], T0);
    expect(merged.rows.map((r) => r.id)).toEqual(["c4"]);
  });
});
