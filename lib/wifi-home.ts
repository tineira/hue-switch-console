// Pure rules for the home Wi-Fi pages: who gets a sealed copy, what each switch shows, where a
// prepared change stands. No React, no fetch, so tests can drive them.

import type { HomeNetworks, HomeSwitch, NetworkItem, RoleNext, SealTarget, WifiRole } from "@/lib/wifi-api";
import { compareVersions } from "@/lib/web-setup/devices";
import { formatMac } from "@/lib/mac";

/** First firmware with home Wi-Fi networks (docs/device-api.md § "Home Wi‑Fi networks"). */
export const WIFI_FIRMWARE: Record<"simple" | "round", string> = { simple: "0.9.0", round: "0.11.0" };

export const ROLE_LABEL: Record<WifiRole, string> = {
  primary: "Primary",
  secondary: "Secondary",
  backup: "Backup",
};

export function switchName(item: { mac: string; label: string | null }): string {
  return item.label?.trim() || formatMac(item.mac);
}

export function productName(product: string): string {
  return product === "round" ? "Round" : product === "simple" ? "Simple" : product;
}

/** Why a switch gets no sealed copy. */
export type SkipReason = "firmware" | "no_key" | "unconfirmed" | "blocked";

export const SKIP_TEXT: Record<SkipReason, string> = {
  firmware: "needs a newer firmware",
  no_key: "hasn't reported its Wi-Fi key yet",
  unconfirmed: "key not confirmed",
  blocked: "blocked",
};

export function skipReason(item: HomeSwitch): SkipReason | null {
  if (item.blocked) return "blocked";
  if (!item.wifi_capable) return "firmware";
  if (item.conflict !== null || item.key === "pending") return "unconfirmed";
  if (item.key === "none") return "no_key";
  if ((item.key === "confirmed" || item.key === "trusted") && item.wifi_pk) return null;
  return "unconfirmed";
}

/** Seal only to switches whose key the API returns; name the others. */
export function sealTargets(switches: HomeSwitch[]): {
  targets: SealTarget[];
  left: { item: HomeSwitch; reason: SkipReason }[];
} {
  const targets: SealTarget[] = [];
  const left: { item: HomeSwitch; reason: SkipReason }[] = [];
  for (const item of switches) {
    const reason = skipReason(item);
    if (reason === null) targets.push({ mac: item.mac, wifi_pk: item.wifi_pk as string });
    else left.push({ item, reason });
  }
  return { targets, left };
}

/** Where one switch stands on a prepared change. */
export type ChangeState = "moved" | "received" | "waiting" | "none";

export function changeStateOf(item: HomeSwitch, next: RoleNext): ChangeState {
  if (item.net_in_use?.id === next.id) return "moved";
  const held = item.networks.find((network) => network.id === next.id);
  if (!held) return "none";
  return held.delivered ? "received" : "waiting";
}

/** The four steps of a prepared change: 1 typed, 2 sending, 3 change the router, 4 moving. */
export type ChangeStage = "sending" | "ready" | "moving";

export function changeStage(next: RoleNext, routerChanged: boolean, reenterPending = false): ChangeStage {
  if (next.moved > 0 || routerChanged) return "moving";
  // A switch that couldn't open its copy holds the "change your router" step.
  if (reenterPending) return "sending";
  if (next.sealed_for > 0 && next.received >= next.sealed_for) return "ready";
  return "sending";
}

/** Whether a change that is no longer prepared was promoted: its id is now a current item. */
export function wasPromoted(home: HomeNetworks, id: string): boolean {
  return home.switches.some((item) => item.networks.some((network) => network.id === id && !network.next));
}

/** Switches on the backup network now. */
export function onBackup(home: HomeNetworks): HomeSwitch[] {
  return home.switches.filter((item) => item.net_in_use?.role === "backup");
}

export type KeyAlert = "blocked" | "unusual" | "firmware" | "unconfirmed" | null;

/**
 * The alert a switch shows. `unusual`: a different key. `firmware`: it checked in with older
 * firmware, without its key or without its list after it had a key. `unconfirmed`: a pending
 * key with no conflict. Each but `blocked` is the unusual-key alert with Block and confirm with
 * Setup (docs: show it when `conflict` is not null or `key` is `pending`).
 */
export function keyAlert(item: HomeSwitch): KeyAlert {
  if (item.blocked) return "blocked";
  if (item.conflict === "key") return "unusual";
  if (item.conflict === "firmware") return "firmware";
  if (item.key === "pending") return "unconfirmed";
  return null;
}

export function keyText(item: HomeSwitch): string {
  if (item.blocked) return "Blocked";
  if (item.conflict === "key") return "New key reported · review";
  if (item.conflict === "firmware") return "Older firmware reported · review";
  switch (item.key) {
    case "confirmed":
      return "Confirmed over USB";
    case "trusted":
      return "Trusted on first use";
    case "pending":
      return "Unconfirmed key · review";
    default:
      return "None yet";
  }
}

/** What a switch on firmware without the feature needs, and whether that release is out. */
export function firmwareNeed(
  item: { product: string; firmware: string | null },
  latest: { round: string; simple: string },
): { needs: string; latest: string | null } | null {
  const product = item.product === "round" ? "round" : item.product === "simple" ? "simple" : null;
  if (!product) return null;
  const needs = WIFI_FIRMWARE[product];
  const newest = latest[product];
  const order = newest ? compareVersions(newest, needs) : null;
  return { needs, latest: order === 0 || order === 1 ? newest : null };
}

/** "needs Simple 0.9.0 or later, which is not released yet", or "…: update it to 0.9.1". */
export function firmwareLine(item: { product: string; firmware: string | null }, latest: { round: string; simple: string }): string {
  const need = firmwareNeed(item, latest);
  if (!need) return "needs a newer firmware";
  return need.latest
    ? `needs ${productName(item.product)} ${need.needs} or later: update it to ${need.latest}`
    : `needs ${productName(item.product)} ${need.needs} or later, which is not released yet`;
}

export function networkText(item: NetworkItem): string {
  return `${ROLE_LABEL[item.role]} · ${item.ssid}`;
}

/** Items a switch could not open: one group per item, with the switches that need it again. */
export function reenterGroups(home: HomeNetworks): { id: string; role: WifiRole; ssid: string; switches: HomeSwitch[] }[] {
  const groups = new Map<string, { id: string; role: WifiRole; ssid: string; switches: HomeSwitch[] }>();
  for (const item of home.switches) {
    for (const entry of item.reenter) {
      const group = groups.get(entry.id) ?? { ...entry, switches: [] };
      group.switches.push(item);
      groups.set(entry.id, group);
    }
  }
  return [...groups.values()];
}

/** Switches that can take a prepared change now but have no copy of it (their key became usable later). */
export function lateForChange(home: HomeNetworks, next: RoleNext): HomeSwitch[] {
  return home.switches.filter(
    (item) => skipReason(item) === null && !item.networks.some((network) => network.id === next.id) && !item.reenter.some((entry) => entry.id === next.id),
  );
}

/**
 * The newest console item among ids: "c" + base 36 of a sequence that never repeats. Null when
 * there is none (boards set over USB: their `u` ids are per board and do not order).
 */
export function newestConsoleId(ids: string[]): string | null {
  let best: string | null = null;
  for (const id of ids) {
    if (!id.startsWith("c")) continue;
    if (best === null || id.length > best.length || (id.length === best.length && id > best)) best = id;
  }
  return best;
}

/**
 * How many of the home's roles a switch has received as current (its row for the role's newest
 * item is delivered), out of the roles the home has. `held` counts the roles it has any current
 * row for.
 */
export function heldRoles(home: HomeNetworks, item: HomeSwitch): { held: number; received: number; of: number } {
  const roles = (["primary", "secondary", "backup"] as WifiRole[]).filter((role) => home.roles[role].current.length > 0);
  const current = (role: WifiRole) => item.networks.filter((network) => network.role === role && !network.next);
  const held = roles.filter((role) => current(role).length > 0).length;
  const received = roles.filter((role) => {
    const newest = newestConsoleId(home.switches.flatMap((sw) => sw.networks.filter((n) => n.role === role && !n.next).map((n) => n.id)));
    return current(role).some((network) => network.delivered && (newest === null || network.id === newest || network.id.startsWith("u")));
  }).length;
  return { held, received, of: roles.length };
}

/** A role's current networks, counted by what the switches received, not by what the console assigned. */
export function roleCounts(home: HomeNetworks, role: WifiRole): { assigned: number; delivered: number; waiting: number } {
  const current = home.roles[role].current;
  const assigned = current.reduce((sum, group) => sum + group.switches, 0);
  const delivered = current.reduce((sum, group) => sum + group.delivered, 0);
  return { assigned, delivered, waiting: assigned - delivered };
}

/** The Switches table cell for the current networks: "2 of 2" when all arrived, else "1 of 2 received". */
export function receivedCell(received: number, of: number): string {
  return received >= of ? `${received} of ${of}` : `${received} of ${of} received`;
}

export function sinceText(iso: string | null, nowMs: number): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const sameDay = new Date(nowMs).toDateString() === at.toDateString();
  const time = at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return sameDay ? `since ${time}` : `since ${at.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${time}`;
}
