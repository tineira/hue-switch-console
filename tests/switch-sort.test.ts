import { describe, expect, it } from "vitest";
import { SORT_START, sortSwitches, type SortColumn } from "@/lib/switch-sort";
import type { HomeNetworks, HomeSwitch } from "@/lib/wifi-api";

const sw = (label: string, extra: Record<string, unknown> = {}) =>
  ({ mac: `mac-${label}`, label, product: "simple", key: "confirmed", conflict: null, blocked: false, wifi_capable: true, wifi_signal: null, access_point: null, net_in_use: null, networks: [], reenter: [], ...extra }) as unknown as HomeSwitch;
const signal = (rssi: number | null, drops: number | null) => ({ wifi_signal: { rssi, drops } });
const home = (switches: HomeSwitch[]) =>
  ({ switches, roles: { primary: { current: [], next: null }, secondary: { current: [], next: null }, backup: { current: [], next: null } } }) as unknown as HomeNetworks;

const order = (switches: HomeSwitch[], column: SortColumn, down = SORT_START[column] === "down", names = {}) =>
  sortSwitches(home(switches), names, { column, down }).map((item) => item.label);

describe("sorting the Switches table", () => {
  it("by name as people write them, both ways", () => {
    const rows = [sw("cocina 10"), sw("Cocina 2"), sw("Árbol"), sw("Baño")];
    expect(order(rows, "switch")).toEqual(["Árbol", "Baño", "Cocina 2", "cocina 10"]);
    expect(order(rows, "switch", true)).toEqual(["cocina 10", "Cocina 2", "Baño", "Árbol"]);
    expect(rows[0].label).toBe("cocina 10");
  });

  it("signal starts with the weakest, drops with the most, and no value is last both ways", () => {
    const rows = [sw("a", signal(-50, 0)), sw("none"), sw("b", signal(-80, 3)), sw("c", signal(-60, 12))];
    expect(order(rows, "signal")).toEqual(["b", "c", "a", "none"]);
    expect(order(rows, "signal", true)).toEqual(["a", "c", "b", "none"]);
    expect(order(rows, "drops")).toEqual(["c", "b", "a", "none"]);
    expect(order(rows, "drops", false)).toEqual(["a", "b", "c", "none"]);
  });

  it("access points by the name shown, networks in use by role, keys that need a look first", () => {
    const ap = (id: string) => ({ access_point: { ap: id } });
    expect(order([sw("1", ap("aaaaaa")), sw("2", ap("bbbbbb")), sw("3")], "ap", false, { aaaaaa: "Studio", bbbbbb: "Attic" })).toEqual(["2", "1", "3"]);
    const on = (role: string, ssid: string) => ({ net_in_use: { role, ssid } });
    expect(order([sw("1", on("backup", "A")), sw("2", on("primary", "Z")), sw("3")], "on")).toEqual(["2", "1", "3"]);
    expect(order([sw("ok"), sw("trusted", { key: "trusted" }), sw("none", { key: "none" }), sw("blocked", { blocked: true }), sw("new key", { conflict: "key" })], "key")).toEqual([
      "new key", "blocked", "none", "trusted", "ok",
    ]);
  });

  it("equal ones go by name", () => {
    expect(order([sw("b", signal(-50, 1)), sw("a", signal(-50, 1))], "signal", true)).toEqual(["a", "b"]);
  });
});
