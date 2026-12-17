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

/**
 * Whether the Finish button shows: while the switches are moving, once one has moved (the change
 * can't be cancelled) or the owner said the router is changed (Cancel is hidden then, so Finish
 * must not wait for a switch to report).
 */
export function finishShown(next: RoleNext, routerChanged: boolean, stage: ChangeStage): boolean {
  return stage === "moving" && (!next.can_cancel || routerChanged);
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

// Characters that print as nothing, as a blank, or reorder the text around them: C0/C1 controls,
// no-break and other non-ASCII spaces, the soft hyphen, the combining grapheme joiner, Hangul and
// Mongolian fillers, zero-width and joiner characters, line and paragraph separators, bidi marks,
// embeddings, overrides and isolates, the word joiner and invisible operators, the byte-order
// mark, and tag characters.
const INVISIBLE =
  /[\u0000-\u001f\u007f-\u009f\u00a0\u00ad\u034f\u061c\u115f\u1160\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\u3164\ufeff\uffa0\u{e0000}-\u{e007f}]/u;
const PICTOGRAPH = /\p{Extended_Pictographic}/u;

function codeOf(ch: string): string {
  return `[U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`;
}

/**
 * An SSID as the page shows it: every invisible, blank or bidi character written out as
 * `[U+202E]`, and spaces at either end as `[U+0020]`, so a name a switch reported (a stolen device
 * key can choose it) can't hide characters or flip the text around it. A zero-width joiner between
 * two emoji (as in a family emoji) is kept, so emoji sequences stay readable. Display only: what is
 * sealed and sent is always the SSID itself.
 */
export function visibleSsid(ssid: string): string {
  const chars = Array.from(ssid);
  let start = 0;
  while (start < chars.length && chars[start] === " ") start++;
  let end = chars.length;
  while (end > start && chars[end - 1] === " ") end--;
  const out = chars.map((ch, i) => {
    if (ch === " ") return i < start || i >= end ? codeOf(ch) : ch;
    if (!INVISIBLE.test(ch)) return ch;
    if (ch === "\u200d") {
      // Before it: a pictograph, maybe followed by a variation selector; after it: a pictograph.
      const before = chars[i - 1] === "\ufe0f" ? chars[i - 2] : chars[i - 1];
      if (before && PICTOGRAPH.test(before) && chars[i + 1] && PICTOGRAPH.test(chars[i + 1])) return ch;
    }
    return codeOf(ch);
  });
  return out.join("");
}

export function networkText(item: NetworkItem): string {
  return `${ROLE_LABEL[item.role]} · ${visibleSsid(item.ssid)}`;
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

/**
 * The SSIDs of a switch's current (not `next`) rows of `role`, console (`c`) and board (`u`) rows
 * alike, in row order, without repeats. Divergence is read from these, never from
 * `roles[role].current` (a summary that can mix a switch's `c` and `u` rows).
 */
export function currentSsids(item: HomeSwitch, role: WifiRole): string[] {
  const out: string[] = [];
  for (const network of item.networks) {
    if (network.role !== role || network.next) continue;
    if (!out.includes(network.ssid)) out.push(network.ssid);
  }
  return out;
}

/** The SSIDs these switches are on for `role`, each once, in the order the switches list them. */
export function heldSsids(switches: HomeSwitch[], role: WifiRole): string[] {
  const out: string[] = [];
  for (const item of switches) for (const ssid of currentSsids(item, role)) if (!out.includes(ssid)) out.push(ssid);
  return out;
}

/**
 * How a primary or secondary change of `ssid` (S, the network the owner chose on the card, Tomas
 * 2026-12-17, TIN-1534 #3) splits the switches: it goes only to the switches on S (`on`) and to
 * those with no network of the role (`none`, it becomes their first of the role); the others keep
 * theirs and are named (`keeps`: "Office keeps Casa2"). S is the owner's choice, never a count:
 * a stolen device key must not be able to pick it by reporting a name.
 */
export function roleDivergence(
  switches: HomeSwitch[],
  role: WifiRole,
  ssid: string | null,
): { ssid: string | null; on: HomeSwitch[]; none: HomeSwitch[]; keeps: { item: HomeSwitch; ssid: string }[] } {
  const on: HomeSwitch[] = [];
  const none: HomeSwitch[] = [];
  const keeps: { item: HomeSwitch; ssid: string }[] = [];
  for (const item of switches) {
    const held = currentSsids(item, role);
    if (held.length === 0) none.push(item);
    else if (ssid !== null && held.includes(ssid)) on.push(item);
    else keeps.push({ item, ssid: held[0] });
  }
  return { ssid, on, none, keeps };
}

/** The SSID most of `switches` are on for `role` (a tie goes to the switch listed first), or null. */
function mostHeldSsid(switches: HomeSwitch[], role: WifiRole): string | null {
  const counts = new Map<string, number>();
  for (const item of switches) for (const ssid of currentSsids(item, role)) counts.set(ssid, (counts.get(ssid) ?? 0) + 1);
  let best: string | null = null;
  for (const [name, count] of counts) if (best === null || count > (counts.get(best) ?? 0)) best = name;
  return best;
}

/** The SSID a prepared change replaces: the one most of its holders are on now (null if none is). */
export function changeReplaces(home: HomeNetworks, role: WifiRole, next: RoleNext): string | null {
  // The change went only to switches on S or with none of the role, so its holders hold S alone;
  // the count only settles a holder that moved over USB since.
  const holders = home.switches.filter((item) => item.networks.some((network) => network.id === next.id));
  return mostHeldSsid(holders, role);
}

/**
 * Switches that can take a prepared change now but have no copy of it (their key became usable
 * later), under the same rule as the change itself: a switch with no network of the role, or one
 * on the SSID the change replaces (`changeReplaces`). When no holder has a current network of the
 * role (the change went only to switches without one), only switches without one qualify: a
 * network nobody chose to replace is never replaced late.
 */
export function lateEligible(home: HomeNetworks, role: WifiRole, next: RoleNext): HomeSwitch[] {
  const replaces = changeReplaces(home, role, next);
  return home.switches.filter((item) => {
    if (skipReason(item) !== null) return false;
    if (item.networks.some((network) => network.id === next.id) || item.reenter.some((entry) => entry.id === next.id)) return false;
    const held = currentSsids(item, role);
    return held.length === 0 || (replaces !== null && held.includes(replaces));
  });
}

/** Switches that could take the change but keep another network of the role ("Office keeps Casa2"). */
export function lateKept(home: HomeNetworks, role: WifiRole, next: RoleNext): { item: HomeSwitch; ssid: string }[] {
  const replaces = changeReplaces(home, role, next);
  const out: { item: HomeSwitch; ssid: string }[] = [];
  for (const item of home.switches) {
    if (skipReason(item) !== null) continue;
    if (item.networks.some((network) => network.id === next.id) || item.reenter.some((entry) => entry.id === next.id)) continue;
    const held = currentSsids(item, role);
    if (held.length > 0 && (replaces === null || !held.includes(replaces))) out.push({ item, ssid: held[0] });
  }
  return out;
}

/**
 * A send form's targets, taken when it opens (NEW-A): each switch with the key it was sealed for
 * and the SSID of the role it was on (null: none). The form shows these; a later load never adds
 * to them, and a send seals only to the ones still the same (`narrowTargets`).
 */
export type FrozenTarget = { mac: string; wifi_pk: string; ssid: string | null; name: string };

export function freezeTargets(switches: HomeSwitch[], role: WifiRole, ssidOf?: (item: HomeSwitch) => string | null): FrozenTarget[] {
  const out: FrozenTarget[] = [];
  for (const item of switches) {
    if (skipReason(item) !== null || !item.wifi_pk) continue;
    out.push({ mac: item.mac, wifi_pk: item.wifi_pk, ssid: ssidOf ? ssidOf(item) : (currentSsids(item, role)[0] ?? null), name: switchName(item) });
  }
  return out;
}

/** Whether a switch still has the role state it was frozen with: no network of the role, or still on `ssid`. */
function sameRoleState(item: HomeSwitch, role: WifiRole, ssid: string | null): boolean {
  const held = currentSsids(item, role);
  return ssid === null ? held.length === 0 : held.includes(ssid);
}

/**
 * The frozen targets that may still be sealed for, read against `home` (the latest load): the
 * switch is still there, still usable, with the same key and the same role state, and still
 * passes the path's own rule (`keep`). The others are `dropped`. Nothing is ever added.
 */
export function narrowTargets(
  frozen: FrozenTarget[],
  home: HomeNetworks,
  role: WifiRole,
  keep: (item: HomeSwitch) => boolean = () => true,
): { send: SealTarget[]; dropped: FrozenTarget[] } {
  const send: SealTarget[] = [];
  const dropped: FrozenTarget[] = [];
  for (const target of frozen) {
    const item = home.switches.find((sw) => sw.mac === target.mac);
    const same =
      item !== undefined &&
      skipReason(item) === null &&
      item.wifi_pk === target.wifi_pk &&
      sameRoleState(item, role, target.ssid) &&
      keep(item);
    if (same) send.push({ mac: target.mac, wifi_pk: target.wifi_pk });
    else dropped.push(target);
  }
  return { send, dropped };
}

/** Usable switches in `home` that are not among the frozen targets but would be now: reopen the form to include them. */
export function newTargets(frozen: FrozenTarget[], candidates: HomeSwitch[]): HomeSwitch[] {
  return candidates.filter((item) => skipReason(item) === null && !frozen.some((target) => target.mac === item.mac));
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
 * The id a role's card and cells count: the newest console item among the switches' current
 * (not `next`) rows of the role, re-enter rows included, so a newer item every holder must
 * re-enter still outranks an older one (a switch left on the older item is not "received"). An
 * item that exists only on Blocked switches that never received it is not counted: they get
 * nothing more, so it would show no switch at all. Null when there is no console item (boards
 * set over USB). Shared by the server (lib/wifi.ts homeView) and the pages (roleItem).
 */
export function roleNewestId(
  switches: { blocked: boolean; rows: { id: string; role: WifiRole; next: boolean; reenter: boolean; delivered: boolean }[] }[],
  role: WifiRole,
): string | null {
  const ids: string[] = [];
  for (const sw of switches) {
    for (const row of sw.rows) {
      if (row.role !== role || row.next) continue;
      // A re-enter row is never delivered.
      if (sw.blocked && (row.reenter || !row.delivered)) continue;
      ids.push(row.id);
    }
  }
  return newestConsoleId(ids);
}

/**
 * Whether a switch holds a Wi-Fi key, as the server judges it for the OTA guard
 * (app/api/device/config/route.ts, app/api/switches/[mac]/ota): a confirmed or trusted key, or a
 * pending one (`pending_fingerprint`). A missing summary (the Wi-Fi networks of its Bridge are
 * not loaded) counts as no key; the server, which always has the row, fails closed instead.
 */
export function holdsWifiKey(
  summary: { fingerprint: string | null; pending_fingerprint: string | null } | null | undefined,
): boolean {
  return Boolean(summary && (summary.fingerprint || summary.pending_fingerprint));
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
    const newest = roleItem(home, role)?.id ?? null;
    return current(role).some((network) => network.delivered && (newest === null || network.id === newest));
  }).length;
  return { held, received, of: roles.length };
}

/**
 * A role's current console item, the one the card counts (lib/wifi.ts homeView, roleNewestId),
 * with its SSID. Null when the role has only boards' own (`u`) rows: the console has no item, and
 * no password, to send then.
 */
export function roleItem(home: HomeNetworks, role: WifiRole): { id: string; role: WifiRole; ssid: string } | null {
  const id = roleNewestId(
    home.switches.map((sw) => ({
      blocked: sw.blocked,
      rows: [
        ...sw.networks.map((n) => ({ ...n, reenter: false })),
        ...sw.reenter.map((r) => ({ id: r.id, role: r.role, next: r.next, reenter: true, delivered: false })),
      ],
    })),
    role,
  );
  if (id === null) return null;
  const row =
    home.switches.flatMap((sw) => sw.networks).find((n) => n.id === id && !n.next) ??
    home.switches.flatMap((sw) => sw.reenter).find((r) => r.id === id && !r.next);
  return row ? { id, role, ssid: row.ssid } : null;
}

/** Why a switch that doesn't hold a network gets no copy of it from "Send to … more switches". */
export type MissingReason = SkipReason | "in_use";

/** What a switch's firmware lacks, as a fact: "needs Simple 0.9.0 or later". */
export function firmwareFact(item: { product: string }): string {
  const product = item.product === "round" ? "round" : item.product === "simple" ? "simple" : null;
  return product ? `needs ${productName(product)} ${WIFI_FIRMWARE[product]} or later` : SKIP_TEXT.firmware;
}

/** `in_use`: the line for a switch on another network of the role (the role is filled in). */
export function missingText(reason: MissingReason, role: WifiRole): string {
  return reason === "in_use"
    ? `on another ${ROLE_LABEL[role].toLowerCase()} network right now, which this would replace`
    : SKIP_TEXT[reason];
}

/**
 * "Send to {n} more switches" for the current item `id`: the switches that don't hold it.
 *
 * A switch holds it when it has a row for this item, delivered or not (an undelivered row arrives
 * at its next poll): it is not touched. A switch with only a board's (`u`) row or an older
 * console item of the role does not hold it. A switch with a "re-enter the password" mark for
 * the item is left to that banner. Of the rest, `targets` are those `sealTargets` would seal to;
 * `left` names the others with the reason. A switch joined on another network of the role right
 * now is left out too (`in_use`): the page does not offer to replace the network a switch is on
 * (the seals route, lib/wifi.ts addSeals, also refuses a backup or the only row of a role then).
 *
 * `replaces`: the targets that hold another current network of the role, with its SSID; the
 * seals route drops that row for them.
 *
 * `item` is null, with nothing to send, unless `id` is still the role's current console item
 * (`roleItem`) and no change of the role is prepared: after a Replace or a Finish elsewhere, a
 * switch left on the old item must not turn the newer item's holders into targets (addSeals
 * would swap their newer row for the old one).
 */
export function missingTargets(
  home: HomeNetworks,
  id: string,
): {
  item: { id: string; role: WifiRole; ssid: string } | null;
  targets: SealTarget[];
  left: { item: HomeSwitch; reason: MissingReason }[];
  replaces: { item: HomeSwitch; ssid: string }[];
} {
  const none = { item: null, targets: [], left: [], replaces: [] };
  const row = home.switches.flatMap((sw) => sw.networks).find((n) => n.id === id && !n.next);
  if (!row) return none;
  const current = roleItem(home, row.role);
  const prepared = home.roles[row.role].next !== null || home.switches.some((sw) => sw.networks.some((n) => n.role === row.role && n.next));
  if (current?.id !== id || prepared) return none;
  const item = current;
  const targets: SealTarget[] = [];
  const left: { item: HomeSwitch; reason: MissingReason }[] = [];
  const replaces: { item: HomeSwitch; ssid: string }[] = [];
  for (const sw of home.switches) {
    if (sw.networks.some((n) => n.id === id) || sw.reenter.some((entry) => entry.id === id)) continue;
    const reason = skipReason(sw);
    const onOther = sw.net_in_use !== null && sw.net_in_use.role === item.role && !sw.net_in_use.next && sw.net_in_use.id !== id;
    if (reason !== null) left.push({ item: sw, reason });
    else if (onOther) left.push({ item: sw, reason: "in_use" });
    else {
      targets.push({ mac: sw.mac, wifi_pk: sw.wifi_pk as string });
      const other = sw.networks.find((n) => n.role === item.role && !n.next);
      if (other) replaces.push({ item: sw, ssid: other.ssid });
    }
  }
  return { item, targets, left, replaces };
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

/**
 * A clock time in the viewer's locale and time zone: "14:05" on the day of `nowMs`, else
 * "Dec 18 14:05". Switches' times of day all use it (sinceText, the OTA retry time).
 */
export function clockText(at: Date, nowMs: number): string {
  const sameDay = new Date(nowMs).toDateString() === at.toDateString();
  const time = at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return sameDay ? time : `${at.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${time}`;
}

export function sinceText(iso: string | null, nowMs: number): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  return `since ${clockText(at, nowMs)}`;
}
