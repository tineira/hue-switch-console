import { minutesSince } from "@/lib/ago";

/**
 * Case- and accent-insensitive order in a fixed English locale, so the server
 * and the browser sort the same list. Numbers sort naturally ("Hall 2" before
 * "Hall 10"). "Baño" sorts with B, not after Z.
 */
export function compareBase(a: string, b: string): number {
  return a.localeCompare(b, "en", { sensitivity: "base", numeric: true });
}

/**
 * Lowercase code-unit order (`a < b`). MAC text is hex, so the numeric name
 * sort would put `9c:…` before `58:…`.
 */
export function compareMac(a: string, b: string): number {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export type SavedSwitchName = {
  mac: string;
  /** Saved console name. Blank or whitespace counts as unnamed. */
  name: string | null | undefined;
};

/**
 * Named switches first, A–Z by the saved name, then unnamed ones by MAC.
 * Equal names (ignoring case and accents) break the tie by MAC text, not by
 * the numeric name sort.
 */
export function compareSwitchesBySavedName(a: SavedSwitchName, b: SavedSwitchName): number {
  const aName = (a.name ?? "").trim();
  const bName = (b.name ?? "").trim();
  if (aName && !bName) return -1;
  if (!aName && bName) return 1;
  if (aName && bName) {
    const byName = compareBase(aName, bName);
    if (byName !== 0) return byName;
  }
  return compareMac(a.mac, b.mac);
}

export function sortSwitchesBySavedName<T>(
  items: readonly T[],
  key: (item: T) => SavedSwitchName,
): T[] {
  return items
    .map((item, index) => ({ item, index, order: key(item) }))
    .sort((a, b) => compareSwitchesBySavedName(a.order, b.order) || a.index - b.index)
    .map((row) => row.item);
}

// Idle boards check in every 15 min (docs/device-api.md, `X-Poll-Sec`); older firmware without
// the header polls hourly. 3 h covers three missed hourly polls.
export const NOT_SEEN_MIN = 180;

/** How often the offline chip and fold pick up the browser clock after mount. */
export const SEEN_CLOCK_MS = 60_000;

/**
 * Clock for the offline chip and the "Not seen lately" fold, one value per render.
 * The first paint (server and hydration) uses `serverNowMs`. After mount, `liveNowMs`
 * is the browser clock. Null means that clock is not running yet.
 */
export function renderSeenClock(serverNowMs: number, liveNowMs: number | null): number {
  return liveNowMs ?? serverNowMs;
}

/**
 * Minutes since the last check-in when that is past `notSeenMin`, otherwise null.
 * Never-seen and unparseable times are null: the tab says "never seen", not "offline".
 * The fold and the chip must share one `nowMs`.
 */
export function offlineMinutes(
  lastSeenAt: string | null | undefined,
  nowMs: number,
  notSeenMin: number = NOT_SEEN_MIN,
): number | null {
  if (!lastSeenAt) return null;
  const min = minutesSince(lastSeenAt, nowMs);
  return min !== null && min > notSeenMin ? min : null;
}

/**
 * Folded into "Not seen lately": no `last_seen_at`, or last seen more than `notSeenMin`
 * minutes before `nowMs`. A non-empty timestamp that does not parse stays with the main tabs,
 * same as the offline chip (`offlineMinutes` is null, so it is not "more than 3 h").
 */
export function isNotSeenLately(
  lastSeenAt: string | null | undefined,
  nowMs: number,
  notSeenMin: number = NOT_SEEN_MIN,
): boolean {
  if (!lastSeenAt) return true;
  return offlineMinutes(lastSeenAt, nowMs, notSeenMin) !== null;
}

/**
 * The "Not seen lately" fold is open while the selected switch is in it, or when
 * the person opened it. An open that exists only for the selection is not `userOpen`.
 */
export function offlineFoldOpen(input: { userOpen: boolean; containsSelected: boolean }): boolean {
  return input.userOpen || input.containsSelected;
}

/**
 * Remember a person's open or close. A toggle while the selected switch is in the
 * section is the selection's, so the remembered choice stays as it was.
 */
export function rememberOfflineFold(input: {
  userOpen: boolean;
  containsSelected: boolean;
  detailsOpen: boolean;
}): boolean {
  if (input.containsSelected) return input.userOpen;
  return input.detailsOpen;
}

/** Same relative order inside each group. `quiet` is the folded "Not seen lately" section. */
export function partitionSwitchesBySeen<T>(
  items: readonly T[],
  lastSeenAt: (item: T) => string | null | undefined,
  nowMs: number = Date.now(),
  notSeenMin: number = NOT_SEEN_MIN,
): { active: T[]; quiet: T[] } {
  const active: T[] = [];
  const quiet: T[] = [];
  for (const item of items) {
    if (isNotSeenLately(lastSeenAt(item), nowMs, notSeenMin)) quiet.push(item);
    else active.push(item);
  }
  return { active, quiet };
}

type NamedGroup = { name: string; rtype?: string | null };

/** Rooms first, then zones. Each group is A–Z. A missing rtype counts as a room. */
export function compareRoomsThenZones(a: NamedGroup, b: NamedGroup): number {
  const aZone = a.rtype === "zone" ? 1 : 0;
  const bZone = b.rtype === "zone" ? 1 : 0;
  if (aZone !== bZone) return aZone - bZone;
  return compareBase(a.name, b.name);
}

export function sortRoomsThenZones<T extends NamedGroup>(rooms: readonly T[]): T[] {
  return rooms
    .map((room, index) => ({ room, index }))
    .sort((a, b) => compareRoomsThenZones(a.room, b.room) || a.index - b.index)
    .map((row) => row.room);
}
