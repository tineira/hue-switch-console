import { describe, expect, it } from "vitest";
import { tasks } from "@/lib/how-to";
import type { HomeNetworks, HomeSwitch, RoleNext } from "@/lib/wifi-api";
import {
  changeStage,
  changeStateOf,
  finishShown,
  firmwareLine,
  firmwareNeed,
  heldRoles,
  keyAlert,
  firmwareFact,
  changeReplaces,
  currentSsids,
  freezeTargets,
  heldSsids,
  lateEligible,
  lateKept,
  narrowTargets,
  newTargets,
  roleDivergence,
  visibleSsid,
  missingTargets,
  missingText,
  newestConsoleId,
  onBackup,
  receivedCell,
  reenterGroups,
  roleCounts,
  roleItem,
  sealTargets,
  skipReason,
  wasPromoted,
} from "@/lib/wifi-home";

function sw(mac: string, extra: Partial<HomeSwitch> = {}): HomeSwitch {
  return {
    mac,
    label: null,
    product: "simple",
    firmware: "0.9.0",
    wifi_capable: true,
    key: "confirmed",
    wifi_pk: "k".repeat(43),
    fingerprint: null,
    pending_fingerprint: null,
    conflict: null,
    blocked: false,
    net_in_use: { id: "u1", role: "primary", next: false, ssid: "Casa" },
    net_in_use_since: null,
    wifi_signal: null,
    reports_access_points: false, access_point: null,
    networks: [{ id: "u1", role: "primary", next: false, ssid: "Casa", delivered: true }],
    reenter: [],
    ...extra,
  };
}

function home(switches: HomeSwitch[], next: RoleNext | null = null): HomeNetworks {
  return {
    bridgeid: "001788FFFE123456",
    roles: {
      primary: { current: [{ ssid: "Casa", switches: switches.length, delivered: switches.filter((item) => item.networks.some((n) => n.delivered && !n.next)).length }], next },
      secondary: { current: [], next: null },
      backup: { current: [], next: null },
    },
    switches,
  };
}

const NEXT: RoleNext = { id: "c4", ssid: "Casa", sealed_for: 3, received: 1, moved: 0, can_cancel: true, not_moved: [] };

describe("who gets a sealed copy", () => {
  it("seals only to confirmed or trusted keys without a conflict, and names the others", () => {
    const list = [
      sw("000000000001"),
      sw("000000000002", { key: "trusted" }),
      sw("000000000003", { wifi_capable: false, key: "none", wifi_pk: undefined, firmware: "0.8.1" }),
      sw("000000000004", { conflict: "key", wifi_pk: undefined }),
      sw("000000000005", { key: "pending", wifi_pk: undefined }),
      sw("000000000006", { key: "none", wifi_pk: undefined }),
      sw("000000000007", { blocked: true }),
      // A usable status but no key in the answer: never sealed.
      sw("000000000008", { wifi_pk: undefined }),
    ];
    const { targets, left } = sealTargets(list);
    expect(targets.map((t) => t.mac)).toEqual(["000000000001", "000000000002"]);
    expect(left.map((l) => [l.item.mac, l.reason])).toEqual([
      ["000000000003", "firmware"],
      ["000000000004", "unconfirmed"],
      ["000000000005", "unconfirmed"],
      ["000000000006", "no_key"],
      ["000000000007", "blocked"],
      ["000000000008", "unconfirmed"],
    ]);
    expect(skipReason(sw("x", { conflict: "firmware", key: "confirmed" }))).toBe("unconfirmed");
  });
});

describe("a prepared change", () => {
  it("goes sending → ready → moving", () => {
    expect(changeStage(NEXT, false)).toBe("sending");
    expect(changeStage({ ...NEXT, received: 3 }, false)).toBe("ready");
    expect(changeStage({ ...NEXT, received: 3 }, true)).toBe("moving");
    expect(changeStage({ ...NEXT, received: 3, moved: 1, can_cancel: false }, false)).toBe("moving");
    expect(changeStage({ ...NEXT, sealed_for: 0, received: 0 }, false)).toBe("sending");
  });

  it("shows Finish once the owner said the router is changed, even with 0 moved", () => {
    const shown = (next: RoleNext, routerChanged: boolean) => finishShown(next, routerChanged, changeStage(next, routerChanged));
    const ready = { ...NEXT, received: 3 };
    expect(ready.can_cancel).toBe(true);
    // Before the change: Cancel is the way out, no Finish yet.
    expect(shown(ready, false)).toBe(false);
    expect(shown(NEXT, false)).toBe(false);
    // After "I changed it" with no switch moved yet: Cancel is hidden, so Finish shows.
    expect(shown(ready, true)).toBe(true);
    expect(shown({ ...NEXT, received: 0 }, true)).toBe(true);
    // Some moved: the change can't be cancelled, Finish shows with or without the click.
    expect(shown({ ...ready, moved: 1, can_cancel: false }, false)).toBe(true);
    expect(shown({ ...ready, moved: 1, can_cancel: false }, true)).toBe(true);
  });

  it("holds the router step while a switch couldn't open its copy", () => {
    const all = { ...NEXT, received: 3 };
    expect(changeStage(all, false, true)).toBe("sending");
    expect(changeStage(all, false, false)).toBe("ready");
    // Once the router changed (or a switch moved), the hold no longer applies.
    expect(changeStage(all, true, true)).toBe("moving");
  });

  it("says Done only when the prepared id became a current item", () => {
    const promoted = sw("000000000001", { networks: [{ id: "c4", role: "primary", next: false, ssid: "Casa", delivered: true }] });
    const cancelled = sw("000000000002");
    expect(wasPromoted(home([promoted, cancelled]), "c4")).toBe(true);
    expect(wasPromoted(home([cancelled]), "c4")).toBe(false);
    // Still a `next` item: not promoted.
    const pending = sw("000000000003", { networks: [{ id: "c4", role: "primary", next: true, ssid: "Casa", delivered: true }] });
    expect(wasPromoted(home([pending]), "c4")).toBe(false);
  });

  it("tells each switch's state, and who can still take it", () => {
    const moved = sw("000000000001", {
      net_in_use: { id: "c4", role: "primary", next: true, ssid: "Casa" },
      networks: [{ id: "c4", role: "primary", next: true, ssid: "Casa", delivered: true }],
    });
    const received = sw("000000000002", {
      networks: [
        { id: "u1", role: "primary", next: false, ssid: "Casa", delivered: true },
        { id: "c4", role: "primary", next: true, ssid: "Casa", delivered: true },
      ],
    });
    const waiting = sw("000000000003", {
      networks: [{ id: "c4", role: "primary", next: true, ssid: "Casa", delivered: false }],
    });
    const late = sw("000000000004");
    const old = sw("000000000005", { wifi_capable: false, key: "none", wifi_pk: undefined, networks: [] });
    expect(changeStateOf(moved, NEXT)).toBe("moved");
    expect(changeStateOf(received, NEXT)).toBe("received");
    expect(changeStateOf(waiting, NEXT)).toBe("waiting");
    expect(changeStateOf(late, NEXT)).toBe("none");
    expect(lateEligible(home([moved, received, waiting, late, old], NEXT), "primary", NEXT).map((s) => s.mac)).toEqual(["000000000004"]);
  });

  it("groups re-enter items, and finds switches on the backup", () => {
    const a = sw("000000000001", { reenter: [{ id: "c7", role: "backup", next: false, ssid: "Phone" }] });
    const b = sw("000000000002", {
      reenter: [{ id: "c7", role: "backup", next: false, ssid: "Phone" }],
      net_in_use: { id: "c7", role: "backup", next: false, ssid: "Phone" },
    });
    const h = home([a, b]);
    expect(reenterGroups(h).map((g) => [g.id, g.switches.length])).toEqual([["c7", 2]]);
    expect(onBackup(h).map((s) => s.mac)).toEqual(["000000000002"]);
  });
});

describe("alerts", () => {
  it("puts Blocked first, then a different key, then firmware, then an unconfirmed first key", () => {
    expect(keyAlert(sw("a", { blocked: true, conflict: "key" }))).toBe("blocked");
    expect(keyAlert(sw("a", { conflict: "key" }))).toBe("unusual");
    expect(keyAlert(sw("a", { conflict: "firmware" }))).toBe("firmware");
    expect(keyAlert(sw("a", { key: "pending", wifi_pk: undefined }))).toBe("unconfirmed");
    expect(keyAlert(sw("a"))).toBeNull();
  });
});

describe("old firmware", () => {
  it("says a release is not out yet instead of pointing at an older one", () => {
    // Today's production: the current releases predate the feature.
    const latest = { simple: "0.8.4", round: "0.10.0" };
    expect(firmwareNeed({ product: "simple", firmware: "0.8.4" }, latest)).toEqual({ needs: "0.9.0", latest: null });
    expect(firmwareLine({ product: "round", firmware: "0.10.0" }, latest)).toBe(
      "needs Round 0.11.0 or later, which is not released yet",
    );
    expect(firmwareLine({ product: "simple", firmware: null }, { simple: "", round: "" })).toContain("not released yet");
  });

  it("names the release once it is out", () => {
    const latest = { simple: "0.9.1", round: "0.11.0" };
    expect(firmwareLine({ product: "simple", firmware: "0.8.4" }, latest)).toBe("needs Simple 0.9.0 or later: update it to 0.9.1");
    expect(firmwareNeed({ product: "round", firmware: "0.10.0" }, latest)?.latest).toBe("0.11.0");
  });
});

describe("How-to: Change your Wi-Fi password", () => {
  it("is an everyday task on both switches and leads to Switches", () => {
    for (const product of ["round", "simple"] as const) {
      const task = tasks(product).find((t) => t.title === "Change your Wi-Fi password");
      expect(task?.link?.href).toBe("/switches");
      expect(task?.steps.join(" ")).toContain("**Wi-Fi networks**");
    }
  });
});

describe("what the switches received, not what the console assigned", () => {
  const waiting = (mac: string) =>
    sw(mac, { networks: [{ id: "u1", role: "primary", next: false, ssid: "Casa", delivered: false }] });

  it("counts a role by delivered rows and shows the waiting ones", () => {
    const list = [sw("000000000001"), sw("000000000002"), waiting("000000000003"), waiting("000000000004")];
    const h = home(list);
    h.roles.primary.current = [{ ssid: "Casa", switches: 4, delivered: 2 }];
    expect(roleCounts(h, "primary")).toEqual({ assigned: 4, delivered: 2, waiting: 2 });
    expect(roleCounts(h, "backup")).toEqual({ assigned: 0, delivered: 0, waiting: 0 });
  });

  it("a switch's cell reads received, with the short form when all arrived", () => {
    const h = home([sw("000000000001"), waiting("000000000002")]);
    h.roles.backup.current = [{ ssid: "Phone", switches: 2, delivered: 1 }];
    const both = sw("000000000001", {
      networks: [
        { id: "u1", role: "primary", next: false, ssid: "Casa", delivered: true },
        { id: "u2", role: "backup", next: false, ssid: "Phone", delivered: true },
      ],
    });
    const half = sw("000000000002", {
      networks: [
        { id: "u1", role: "primary", next: false, ssid: "Casa", delivered: true },
        { id: "u2", role: "backup", next: false, ssid: "Phone", delivered: false },
      ],
    });
    const none = waiting("000000000003");
    expect(heldRoles(h, both)).toEqual({ held: 2, received: 2, of: 2 });
    expect(heldRoles(h, half)).toEqual({ held: 2, received: 1, of: 2 });
    expect(heldRoles(h, none)).toEqual({ held: 1, received: 0, of: 2 });
    expect(receivedCell(2, 2)).toBe("2 of 2");
    expect(receivedCell(1, 2)).toBe("1 of 2 received");
    expect(receivedCell(0, 2)).toBe("0 of 2 received");
  });

  it("a switch that holds only an older item of the role is not received, even with the same SSID", () => {
    const fresh = sw("000000000001", { networks: [{ id: "c9", role: "primary", next: false, ssid: "Casa", delivered: true }] });
    const stale = sw("000000000002", { networks: [{ id: "c8", role: "primary", next: false, ssid: "Casa", delivered: true }] });
    const newer = sw("000000000003", { networks: [{ id: "ca", role: "primary", next: false, ssid: "Casa", delivered: true }] });
    const h = home([fresh, stale, newer]);
    expect(heldRoles(h, newer)).toEqual({ held: 1, received: 1, of: 1 });
    expect(heldRoles(h, fresh)).toEqual({ held: 1, received: 0, of: 1 });
    expect(heldRoles(h, stale)).toEqual({ held: 1, received: 0, of: 1 });
  });

  it("a switch with a USB (u) row is not received once the role has a console item", () => {
    const usb = sw("000000000003", { networks: [{ id: "u1", role: "primary", next: false, ssid: "Casa", delivered: true }] });
    const c5 = (mac: string) => sw(mac, { networks: [{ id: "c5", role: "primary", next: false, ssid: "Casa", delivered: true }] });
    const h = home([c5("000000000001"), c5("000000000002"), usb]);
    expect(heldRoles(h, usb)).toEqual({ held: 1, received: 0, of: 1 });
    // With no console item in the role, the USB row counts as before.
    const only = home([usb, sw("000000000004", { networks: [{ id: "u7", role: "primary", next: false, ssid: "Casa", delivered: true }] })]);
    expect(heldRoles(only, usb)).toEqual({ held: 1, received: 1, of: 1 });
  });

  it("newestConsoleId orders by length, then text; board ids do not count", () => {
    expect(newestConsoleId(["c9", "ca", "c1"])).toBe("ca");
    expect(newestConsoleId(["z", "c10", "c9"])).toBe("c10");
    expect(newestConsoleId(["u1", "u2"])).toBeNull();
  });

  it("a prepared change (next) never counts as a received current network", () => {
    const h = home([sw("000000000001")]);
    h.roles.backup.current = [{ ssid: "Phone", switches: 1, delivered: 0 }];
    const only = sw("000000000001", {
      networks: [{ id: "c4", role: "backup", next: true, ssid: "Phone", delivered: true }],
    });
    expect(heldRoles(h, only)).toEqual({ held: 0, received: 0, of: 2 });
  });
});

describe("Send to {n} more switches: the target list", () => {
  const PRIMARY = { id: "u1", role: "primary" as const, next: false, ssid: "Casa", delivered: true };
  const backup = (id: string, delivered = true) => ({ id, role: "backup" as const, next: false, ssid: "Phone", delivered });
  const holder = (mac: string, delivered = true) => sw(mac, { networks: [PRIMARY, backup("c5", delivered)] });

  it("sends the role's current console item to capable switches without it, and only to them", () => {
    const h = home([
      holder("000000000001"),
      // Holds it, not delivered yet: it arrives at the next poll, so it is not sent again.
      holder("000000000002", false),
      // Capable, usable key, no backup at all: in.
      sw("000000000003"),
      // Not capable: out, named.
      sw("000000000004", { wifi_capable: false, key: "none", wifi_pk: undefined, firmware: "0.8.1" }),
      // Key in conflict: out, named.
      sw("000000000005", { conflict: "key", wifi_pk: undefined }),
      // No key reported yet: out, named.
      sw("000000000006", { key: "none", wifi_pk: undefined }),
    ]);
    expect(roleItem(h, "backup")).toEqual({ id: "c5", role: "backup", ssid: "Phone" });
    const { item, targets, left } = missingTargets(h, "c5");
    expect(item).toEqual({ id: "c5", role: "backup", ssid: "Phone" });
    expect(targets).toEqual([{ mac: "000000000003", wifi_pk: "k".repeat(43) }]);
    expect(left.map((l) => [l.item.mac, l.reason])).toEqual([
      ["000000000004", "firmware"],
      ["000000000005", "unconfirmed"],
      ["000000000006", "no_key"],
    ]);
  });

  it("a switch with only a board (u) item of the role, or an older console item, is a target", () => {
    const usbOnly = sw("000000000002", { networks: [PRIMARY, backup("u2")] });
    const older = sw("000000000003", { networks: [PRIMARY, backup("c3")] });
    const h = home([holder("000000000001"), usbOnly, older]);
    expect(roleItem(h, "backup")?.id).toBe("c5");
    expect(missingTargets(h, "c5").targets.map((t) => t.mac)).toEqual(["000000000002", "000000000003"]);
    expect(missingTargets(h, "c5").left).toEqual([]);
  });

  it("leaves out a switch joined on another network of the role right now, and says why", () => {
    // Sending would drop its other backup row (the seals route has no net_in_use check).
    const onUsbBackup = sw("000000000002", {
      networks: [PRIMARY, backup("u2")],
      net_in_use: { id: "u2", role: "backup", next: false, ssid: "Phone" },
    });
    // On its primary: the backup it holds is not in use, so it is a target.
    const onPrimary = sw("000000000003", { networks: [PRIMARY, backup("c3")] });
    const { targets, left } = missingTargets(home([holder("000000000001"), onUsbBackup, onPrimary]), "c5");
    expect(targets.map((t) => t.mac)).toEqual(["000000000003"]);
    expect(left.map((l) => [l.item.mac, l.reason])).toEqual([["000000000002", "in_use"]]);
    expect(missingText("in_use", "backup")).toBe("on another backup network right now, which this would replace");
    expect(missingText("firmware", "backup")).toBe("needs a newer firmware");
  });

  it("leaves a blocked switch out, and a switch marked re-enter to its own banner", () => {
    const blocked = sw("000000000002", { blocked: true });
    const reenter = sw("000000000003", { reenter: [{ id: "c5", role: "backup", next: false, ssid: "Phone" }] });
    const { targets, left } = missingTargets(home([holder("000000000001"), blocked, reenter]), "c5");
    expect(targets).toEqual([]);
    expect(left.map((l) => [l.item.mac, l.reason])).toEqual([["000000000002", "blocked"]]);
  });

  it("every switch holding it: nothing to send (the button does not show)", () => {
    const h = home(Array.from({ length: 13 }, (_, i) => holder(`0000000000${String(i).padStart(2, "0")}`, i % 2 === 0)));
    expect(missingTargets(h, "c5").targets).toEqual([]);
  });

  it("an item superseded by a Replace: nothing, even with a straggler still on it", () => {
    // Replace (c9) reached 01 and 02; 03 (key in conflict) still has c5. The old item gets no
    // target list: sending it would swap 01's and 02's newer row for c5.
    const replaced = (mac: string) => sw(mac, { networks: [PRIMARY, { id: "c9", role: "backup", next: false, ssid: "Phone 2", delivered: true }] });
    const straggler = sw("000000000003", { conflict: "key", wifi_pk: undefined, networks: [PRIMARY, backup("c5")] });
    const h = home([replaced("000000000001"), replaced("000000000002"), straggler, sw("000000000004")]);
    expect(roleItem(h, "backup")?.id).toBe("c9");
    expect(missingTargets(h, "c5")).toEqual({ item: null, targets: [], left: [], replaces: [] });
    expect(missingTargets(h, "c9").targets.map((t) => t.mac)).toEqual(["000000000004"]);
  });

  it("the current item while a change of the role is prepared: nothing", () => {
    const current = { id: "c2", role: "primary" as const, next: false, ssid: "Casa", delivered: true };
    const withChange = sw("000000000001", { networks: [current, { id: "c4", role: "primary", next: true, ssid: "Casa", delivered: true }] });
    const missing = sw("000000000002", { networks: [PRIMARY], net_in_use: null });
    const h = home([withChange, missing], NEXT);
    expect(missingTargets(h, "c2")).toEqual({ item: null, targets: [], left: [], replaces: [] });
    // Without the prepared change, the same switch is a target and the send replaces its u row.
    const plain = home([sw("000000000001", { networks: [current] }), missing]);
    expect(missingTargets(plain, "c2")).toMatchObject({ targets: [{ mac: "000000000002" }], replaces: [{ item: missing, ssid: "Casa" }] });
  });

  it("names what a send replaces, and states a firmware need as a fact", () => {
    const older = sw("000000000002", { networks: [PRIMARY, { id: "c3", role: "backup", next: false, ssid: "Old", delivered: true }] });
    const bare = sw("000000000003");
    const { replaces } = missingTargets(home([holder("000000000001"), older, bare]), "c5");
    expect(replaces.map((r) => [r.item.mac, r.ssid])).toEqual([["000000000002", "Old"]]);
    expect(firmwareFact({ product: "simple" })).toBe("needs Simple 0.9.0 or later");
    expect(firmwareFact({ product: "round" })).toBe("needs Round 0.11.0 or later");
  });

  it("no console item (boards set over USB only), a prepared change, or an id no longer there: nothing", () => {
    const usb = home([sw("000000000001", { networks: [PRIMARY, backup("u2")] }), sw("000000000002")]);
    expect(roleItem(usb, "backup")).toBeNull();
    expect(missingTargets(usb, "u2")).toEqual({ item: null, targets: [], left: [], replaces: [] });
    const prepared = home([sw("000000000001", { networks: [PRIMARY, { id: "c4", role: "primary", next: true, ssid: "Casa", delivered: true }] }), sw("000000000002")]);
    expect(missingTargets(prepared, "c4")).toEqual({ item: null, targets: [], left: [], replaces: [] });
    expect(missingTargets(home([holder("000000000001"), sw("000000000002")]), "c9").item).toBeNull();
  });
});

// Tomas, 2026-12-17 (TIN-1534 #3): a primary or secondary change goes only to the switches on the
// SSID it replaces and to those with none of the role; the others keep theirs and are named.
describe("switches on different SSIDs for one role", () => {
  const row = (id: string, ssid: string, next = false, role: "primary" | "secondary" = "primary") => ({ id, role, next, ssid, delivered: true });
  const on = (mac: string, ...networks: ReturnType<typeof row>[]) => sw(mac, { networks, net_in_use: null });

  it("reads each switch's current rows, c and u alike, never the next one", () => {
    const item = on("000000000001", row("u1", "Casa"), row("c2", "Casa"), row("c3", "Casa2"), row("c9", "Nuevo", true));
    expect(currentSsids(item, "primary")).toEqual(["Casa", "Casa2"]);
    expect(currentSsids(item, "secondary")).toEqual([]);
  });

  it("S is the owner's pick, never a count: the minority network can be chosen and the rest keep theirs", () => {
    const kitchen = on("000000000001", row("c1", "Casa"));
    const hall = on("000000000002", row("u1", "Casa2"));
    const office = on("000000000003", row("u2", "Casa2"));
    expect(heldSsids([kitchen, hall, office], "primary")).toEqual(["Casa", "Casa2"]);
    const split = roleDivergence([kitchen, hall, office], "primary", "Casa");
    expect(split.ssid).toBe("Casa");
    expect(split.on.map((x) => x.mac)).toEqual(["000000000001"]);
    expect(split.keeps.map(({ item, ssid }) => [item.mac, ssid])).toEqual([
      ["000000000002", "Casa2"],
      ["000000000003", "Casa2"],
    ]);
    expect(roleDivergence([kitchen, hall, office], "primary", "Casa2").on.map((x) => x.mac)).toEqual(["000000000002", "000000000003"]);
  });

  it("mixed c and u rows count the same; a switch on S by either is in", () => {
    const a = on("000000000001", row("u1", "Casa"));
    const b = on("000000000002", row("c4", "Casa"), row("u7", "Casa2"));
    const c = on("000000000003", row("u2", "Casa2"));
    const split = roleDivergence([a, b, c], "primary", "Casa");
    expect(split.on.map((x) => x.mac)).toEqual(["000000000001", "000000000002"]);
    expect(split.keeps.map(({ ssid }) => ssid)).toEqual(["Casa2"]);
  });

  it("a switch with no network of the role gets it as its first; with no S only those go", () => {
    const a = on("000000000001", row("c1", "Arriba", false, "secondary"));
    const c = on("000000000003");
    const split = roleDivergence([a, c], "secondary", "Arriba");
    expect(split.none.map((x) => x.mac)).toEqual(["000000000003"]);
    expect(roleDivergence([a, c], "secondary", null)).toMatchObject({ ssid: null, on: [], none: [c] });
    expect(roleDivergence([a, c], "secondary", null).keeps.map(({ ssid }) => ssid)).toEqual(["Arriba"]);
  });

  it("a late copy follows the change's rule: on the SSID it replaces, or with none of the role", () => {
    const next: RoleNext = { ...NEXT, id: "c9", ssid: "Casa" };
    const holder = on("000000000001", row("c1", "Casa"), row("c9", "Casa", true));
    const sameSsid = on("000000000002", row("u3", "Casa"));
    const other = on("000000000003", row("c5", "Casa2"));
    const empty = on("000000000004");
    const blocked = sw("000000000005", { blocked: true, networks: [] });
    const data = home([holder, sameSsid, other, empty, blocked], next);
    expect(changeReplaces(data, "primary", next)).toBe("Casa");
    expect(lateEligible(data, "primary", next).map((x) => x.mac)).toEqual(["000000000002", "000000000004"]);
    expect(lateKept(data, "primary", next).map(({ item, ssid }) => [item.mac, ssid])).toEqual([["000000000003", "Casa2"]]);
  });

  it("when no holder has a current network of the role, only switches with none take it late", () => {
    const next: RoleNext = { ...NEXT, id: "c9", ssid: "Casa" };
    const holder = on("000000000001", row("c9", "Casa", true));
    const onCasa = on("000000000002", row("u3", "Casa"));
    const empty = on("000000000003");
    const data = home([holder, onCasa, empty], next);
    expect(changeReplaces(data, "primary", next)).toBeNull();
    expect(lateEligible(data, "primary", next).map((x) => x.mac)).toEqual(["000000000003"]);
    expect(lateKept(data, "primary", next).map(({ item }) => item.mac)).toEqual(["000000000002"]);
  });
});

// NEW-A: a send form's targets are frozen when it opens; a send seals only to the ones still the same.
describe("frozen send targets", () => {
  const casa = (mac: string, extra: Partial<HomeSwitch> = {}) => sw(mac, { wifi_pk: `${mac.slice(-1)}`.repeat(43), ...extra });

  it("freezes usable switches with their key and role SSID, and names them", () => {
    const frozen = freezeTargets([casa("000000000001", { label: "Kitchen" }), sw("000000000002", { key: "pending", wifi_pk: undefined })], "primary");
    expect(frozen).toEqual([{ mac: "000000000001", wifi_pk: "1".repeat(43), ssid: "Casa", name: "Kitchen" }]);
  });

  it("keeps only targets with the same key, the same role state, still usable and still passing the rule", () => {
    const frozen = freezeTargets([casa("000000000001"), casa("000000000002"), casa("000000000003"), casa("000000000004"), casa("000000000005")], "primary");
    const fresh = home([
      casa("000000000001"),
      casa("000000000002", { wifi_pk: "x".repeat(43) }), // a new key since the form opened
      casa("000000000003", { networks: [{ id: "u9", role: "primary", next: false, ssid: "Casa2", delivered: true }] }), // moved to another SSID
      casa("000000000004", { conflict: "key" }), // no longer usable
      // 000000000005 is gone
      casa("000000000006"), // new: never added
    ]);
    const { send, dropped } = narrowTargets(frozen, fresh, "primary");
    expect(send).toEqual([{ mac: "000000000001", wifi_pk: "1".repeat(43) }]);
    expect(dropped.map((t) => t.mac)).toEqual(["000000000002", "000000000003", "000000000004", "000000000005"]);
    expect(narrowTargets(frozen, fresh, "primary", () => false).send).toEqual([]);
    expect(newTargets(frozen, fresh.switches).map((x) => x.mac)).toEqual(["000000000006"]);
  });

  it("a switch frozen without the role is dropped once it has one", () => {
    const frozen = freezeTargets([casa("000000000001", { networks: [] })], "secondary");
    expect(frozen[0].ssid).toBeNull();
    const fresh = home([casa("000000000001", { networks: [{ id: "u2", role: "secondary", next: false, ssid: "Arriba", delivered: true }] })]);
    expect(narrowTargets(frozen, fresh, "secondary").send).toEqual([]);
  });
});

describe("visibleSsid (F2)", () => {
  it("writes out invisible and bidi characters, and leaves the rest alone", () => {
    expect(visibleSsid("Casa")).toBe("Casa");
    expect(visibleSsid("Tomás’s iPhone 🏠")).toBe("Tomás’s iPhone 🏠");
    expect(visibleSsid("Casa\u202Eevil")).toBe("Casa[U+202E]evil");
    expect(visibleSsid("Ca\u200Bsa\uFEFF")).toBe("Ca[U+200B]sa[U+FEFF]");
    expect(visibleSsid("a\u2066b\u2069\u0007")).toBe("a[U+2066]b[U+2069][U+0007]");
    // Separators, fillers, the combining grapheme joiner, no-break spaces and tag characters.
    expect(visibleSsid("a\u2028b\u2029")).toBe("a[U+2028]b[U+2029]");
    expect(visibleSsid("\u115F\u1160\u3164\uFFA0\u034F")).toBe("[U+115F][U+1160][U+3164][U+FFA0][U+034F]");
    expect(visibleSsid("Casa\u00A0Wifi\u3000")).toBe("Casa[U+00A0]Wifi[U+3000]");
    expect(visibleSsid("Casa\u{E0041}")).toBe("Casa[U+E0041]");
    // Spaces at either end are written out; spaces inside stay.
    expect(visibleSsid(" Casa  Wifi  ")).toBe("[U+0020]Casa  Wifi[U+0020][U+0020]");
    // A zero-width joiner inside an emoji sequence stays; anywhere else it is written out.
    expect(visibleSsid("Home \u{1F468}\u200D\u{1F469}\u200D\u{1F467}")).toBe("Home \u{1F468}\u200D\u{1F469}\u200D\u{1F467}");
    expect(visibleSsid("\u2764\uFE0F\u200D\u{1F525}")).toBe("\u2764\uFE0F\u200D\u{1F525}");
    expect(visibleSsid("Ca\u200Dsa")).toBe("Ca[U+200D]sa");
  });
});
