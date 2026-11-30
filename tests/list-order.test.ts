import { describe, expect, it } from "vitest";
import {
  NOT_SEEN_MIN,
  compareBase,
  isNotSeenLately,
  partitionSwitchesBySeen,
  sortRoomsThenZones,
  sortSwitchesBySavedName,
} from "@/lib/list-order";

const NOW = Date.UTC(2026, 10, 29, 12, 0, 0);

function ago(min: number): string {
  return new Date(NOW - min * 60_000).toISOString();
}

type Board = { mac: string; name: string | null | undefined; seen: string | null };

function order(boards: Board[]): string[] {
  const sorted = sortSwitchesBySavedName(boards, (item) => ({
    mac: item.mac,
    name: item.name,
  }));
  const { active, quiet } = partitionSwitchesBySeen(sorted, (item) => item.seen, NOW);
  return [...active.map((item) => item.mac), "|", ...quiet.map((item) => item.mac)];
}

describe("switch tab order", () => {
  const boards: Board[] = [
    { mac: "bbbbbbbbbbbb", name: null, seen: ago(10) },
    { mac: "aaaaaaaaaaaa", name: "  ", seen: null },
    { mac: "cccccccccccc", name: "Kitchen", seen: ago(NOT_SEEN_MIN + 1) },
    { mac: "dddddddddddd", name: "baño", seen: ago(10) },
    { mac: "eeeeeeeeeeee", name: "Ático", seen: null },
    { mac: "111111111111", name: "kitchen", seen: ago(1) },
    { mac: "ffffffffffff", name: "Zona", seen: ago(NOT_SEEN_MIN) },
  ];

  it("puts saved names A–Z, then unnamed boards by MAC", () => {
    const sorted = sortSwitchesBySavedName(boards, (item) => ({
      mac: item.mac,
      name: item.name,
    })).map((item) => item.mac);
    // Ático, baño, kitchen (111) before Kitchen (ccc) on the MAC tie, Zona, then unnamed a then b.
    expect(sorted).toEqual([
      "eeeeeeeeeeee",
      "dddddddddddd",
      "111111111111",
      "cccccccccccc",
      "ffffffffffff",
      "aaaaaaaaaaaa",
      "bbbbbbbbbbbb",
    ]);
  });

  it("does not follow check-in order", () => {
    const recentFirst = [...boards].sort((a, b) => {
      if (!a.seen && !b.seen) return 0;
      if (!a.seen) return 1;
      if (!b.seen) return -1;
      return a.seen < b.seen ? 1 : -1;
    });
    expect(order(recentFirst)).toEqual(order(boards));
    expect(order(boards)).toEqual([
      "dddddddddddd",
      "111111111111",
      "ffffffffffff",
      "bbbbbbbbbbbb",
      "|",
      "eeeeeeeeeeee",
      "cccccccccccc",
      "aaaaaaaaaaaa",
    ]);
  });

  it("folds never-seen boards and boards quiet for more than 3 h", () => {
    expect(isNotSeenLately(null, NOW)).toBe(true);
    expect(isNotSeenLately(undefined, NOW)).toBe(true);
    expect(isNotSeenLately("", NOW)).toBe(true);
    expect(isNotSeenLately(ago(NOT_SEEN_MIN + 1), NOW)).toBe(true);
    expect(isNotSeenLately(ago(NOT_SEEN_MIN), NOW)).toBe(false);
    expect(isNotSeenLately(ago(10), NOW)).toBe(false);
    expect(isNotSeenLately("not-a-date", NOW)).toBe(false);
  });

  it("keeps a board that checks in again with the main tabs", () => {
    const back = boards.map((item) =>
      item.mac === "cccccccccccc" ? { ...item, seen: ago(5) } : item,
    );
    const listed = order(back);
    const bar = listed.indexOf("|");
    expect(listed.slice(0, bar)).toContain("cccccccccccc");
    expect(listed.slice(bar + 1)).not.toContain("cccccccccccc");
    // "kitchen" and "Kitchen" tie on the name, so the lower MAC stays first.
    expect(listed.slice(0, bar)).toEqual([
      "dddddddddddd",
      "111111111111",
      "cccccccccccc",
      "ffffffffffff",
      "bbbbbbbbbbbb",
    ]);
  });
});

describe("pinned English order", () => {
  it('sorts "Hall 2" before "Hall 10" for switches and for rooms or zones', () => {
    expect(compareBase("Hall 2", "Hall 10")).toBeLessThan(0);
    const switches = sortSwitchesBySavedName(
      [
        { mac: "bbbbbbbbbbbb", name: "Hall 10" },
        { mac: "aaaaaaaaaaaa", name: "Hall 2" },
      ],
      (item) => item,
    );
    expect(switches.map((item) => item.name)).toEqual(["Hall 2", "Hall 10"]);

    const rooms = sortRoomsThenZones([
      { name: "Hall 10", rtype: "room" },
      { name: "Hall 2", rtype: "room" },
      { name: "Hall 10", rtype: "zone" },
      { name: "Hall 2", rtype: "zone" },
    ]);
    expect(rooms.map((item) => `${item.rtype}:${item.name}`)).toEqual([
      "room:Hall 2",
      "room:Hall 10",
      "zone:Hall 2",
      "zone:Hall 10",
    ]);
  });

  it('sorts "Baño" with "Bano" and does not read the runtime default locale', () => {
    const locales: Array<Intl.LocalesArgument | undefined> = [];
    const original = String.prototype.localeCompare;
    String.prototype.localeCompare = function (
      this: string,
      that: string,
      localesArg?: Intl.LocalesArgument,
      options?: Intl.CollatorOptions,
    ): number {
      locales.push(localesArg);
      return original.call(this, that, localesArg, options);
    } as typeof String.prototype.localeCompare;
    try {
      expect(compareBase("Baño", "Bano")).toBe(0);
      expect(compareBase("Baño", "Cocina")).toBeLessThan(0);
      expect(compareBase("Ático", "Baño")).toBeLessThan(0);
      expect(locales.length).toBeGreaterThan(0);
      expect(locales.every((locale) => locale === "en")).toBe(true);
    } finally {
      String.prototype.localeCompare = original;
    }
  });
});

describe("room or zone order", () => {
  it("lists rooms A–Z, then zones A–Z, with accents beside their letter", () => {
    const sorted = sortRoomsThenZones([
      { id: "zn", name: "Zona norte", rtype: "zone" as const },
      { id: "b", name: "Baño", rtype: "room" as const },
      { id: "a", name: "Ático", rtype: "room" as const },
      { id: "c", name: "cocina", rtype: "room" as const },
      { id: "zd", name: "abajo", rtype: "zone" as const },
      { id: "k", name: "Kitchen", rtype: "room" as const },
      { id: "area", name: "Área", rtype: "zone" as const },
      { id: "plain", name: "atico", rtype: undefined },
    ]);
    expect(sorted.map((item) => item.id)).toEqual([
      "a",
      "plain",
      "b",
      "c",
      "k",
      "zd",
      "area",
      "zn",
    ]);
  });

  it("does not mutate the snapshot list and keeps ids as they are", () => {
    const rooms = [
      { id: "z1", name: "Zona", rtype: "room" as const },
      { id: "a1", name: "Área", rtype: "zone" as const },
    ];
    const sorted = sortRoomsThenZones(rooms);
    expect(rooms.map((item) => item.id)).toEqual(["z1", "a1"]);
    expect(sorted.map((item) => item.id)).toEqual(["z1", "a1"]);
    expect(sorted[0]).toBe(rooms[0]);
  });
});
