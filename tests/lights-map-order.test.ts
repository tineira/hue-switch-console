import { describe, expect, it } from "vitest";
import type { LoadedBridge } from "@/lib/bridge-switches";
import { buildLightsModel } from "@/lib/lights-map";
import { compareBase } from "@/lib/list-order";

function bridgeWith(rooms: LoadedBridge["snapshot"]["rooms"]): LoadedBridge {
  return {
    bridgeid: "bridge",
    bridgeIp: null,
    label: null,
    updatedAt: "2026-11-30T00:00:00.000Z",
    snapshot: {
      receivedAt: "2026-11-30T00:00:00.000Z",
      bridgeid: "bridge",
      lights: [],
      rooms,
      scenes: [],
    },
  };
}

describe("lights map name order", () => {
  it("sorts rooms and zones with the pinned English comparer", () => {
    const locales: Array<Intl.LocalesArgument | undefined> = [];
    const options: Array<Intl.CollatorOptions | undefined> = [];
    const original = String.prototype.localeCompare;
    String.prototype.localeCompare = function (
      this: string,
      that: string,
      localesArg?: Intl.LocalesArgument,
      optionsArg?: Intl.CollatorOptions,
    ): number {
      locales.push(localesArg);
      options.push(optionsArg);
      return original.call(this, that, localesArg, optionsArg);
    } as typeof String.prototype.localeCompare;
    try {
      const model = buildLightsModel(
        bridgeWith([
          { id: "h10", name: "Hall 10", rtype: "room" },
          { id: "h2", name: "Hall 2", rtype: "room" },
          { id: "bn", name: "Baño", rtype: "room" },
          { id: "z10", name: "Zone 10", rtype: "zone" },
          { id: "z2", name: "Zone 2", rtype: "zone" },
        ]),
        [],
      );
      expect(model.groups.map((group) => `${group.type}:${group.name}`)).toEqual([
        "room:Baño",
        "room:Hall 2",
        "room:Hall 10",
        "zone:Zone 2",
        "zone:Zone 10",
      ]);
      expect(locales.length).toBeGreaterThan(0);
      expect(locales.every((locale) => locale === "en")).toBe(true);
      expect(options.every((option) => option?.sensitivity === "base" && option.numeric === true)).toBe(
        true,
      );
      expect(compareBase("Hall 2", "Hall 10")).toBeLessThan(0);
    } finally {
      String.prototype.localeCompare = original;
    }
  });
});
