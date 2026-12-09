import { describe, expect, it } from "vitest";
import { tasks } from "@/lib/how-to";
import type { HomeNetworks, HomeSwitch, RoleNext } from "@/lib/wifi-api";
import {
  changeStage,
  changeStateOf,
  firmwareLine,
  firmwareNeed,
  heldRoles,
  keyAlert,
  lateForChange,
  newestConsoleId,
  onBackup,
  receivedCell,
  reenterGroups,
  roleCounts,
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
    expect(lateForChange(home([moved, received, waiting, late, old], NEXT), NEXT).map((s) => s.mac)).toEqual(["000000000004"]);
  });

  it("groups re-enter items, and finds switches on the backup", () => {
    const a = sw("000000000001", { reenter: [{ id: "c7", role: "backup", ssid: "Phone" }] });
    const b = sw("000000000002", {
      reenter: [{ id: "c7", role: "backup", ssid: "Phone" }],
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
