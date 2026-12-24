// The order of the Switches table on Wi-Fi networks (app/switches/networks/[bridgeid]/home-wifi.tsx).

import type { HomeNetworks, HomeSwitch, WifiRole } from "@/lib/wifi-api";
import { heldRoles, keyAlert, switchName } from "@/lib/wifi-home";

export type SortColumn = "switch" | "on" | "networks" | "ap" | "signal" | "drops" | "key";
export type SwitchSort = { column: SortColumn; down: boolean };

/** Where a column starts: what needs a look comes first (the weakest signal, the most drops). */
export const SORT_START: Record<SortColumn, "up" | "down"> = {
  switch: "up",
  on: "up",
  networks: "up",
  ap: "up",
  signal: "up",
  drops: "down",
  key: "up",
};

const ROLE_ORDER: Record<WifiRole, number> = { primary: 0, secondary: 1, backup: 2 };

const compareText = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base", numeric: true });

/** What a switch is sorted by; null when it has nothing in that column. */
function sortValue(home: HomeNetworks, names: Record<string, string>, item: HomeSwitch, column: SortColumn): string | number | null {
  switch (column) {
    case "switch":
      return switchName(item);
    case "on":
      return item.net_in_use ? `${ROLE_ORDER[item.net_in_use.role]} ${item.net_in_use.ssid}` : null;
    case "networks":
      return item.wifi_capable ? heldRoles(home, item).received : null;
    case "ap": {
      const ap = item.access_point?.ap;
      return ap ? (Object.hasOwn(names, ap) ? names[ap] : ap) : null;
    }
    case "signal":
      return item.wifi_signal?.rssi ?? null;
    case "drops":
      return item.wifi_signal?.drops ?? null;
    case "key": {
      const alert = keyAlert(item);
      if (alert) return alert === "blocked" ? 1 : 0;
      return item.key === "confirmed" ? 4 : item.key === "trusted" ? 3 : 2;
    }
  }
}

/** A new list. Switches without a value go last in both directions; equal ones go by name. */
export function sortSwitches(home: HomeNetworks, names: Record<string, string>, { column, down }: SwitchSort): HomeSwitch[] {
  const rows = home.switches.map((item) => ({ item, name: switchName(item), value: sortValue(home, names, item, column) }));
  rows.sort((a, b) => {
    if (a.value === null || b.value === null) {
      if (a.value !== b.value) return a.value === null ? 1 : -1;
    } else {
      const order =
        typeof a.value === "number" && typeof b.value === "number" ? a.value - b.value : compareText(String(a.value), String(b.value));
      if (order !== 0) return down ? -order : order;
    }
    return compareText(a.name, b.name) || (a.item.mac < b.item.mac ? -1 : 1);
  });
  return rows.map(({ item }) => item);
}
