import { describe, expect, it } from "vitest";
import {
  clearStaleRoundRecipes,
  inferPageGroup,
  isRoundRecipeStale,
  pageHasTwoLights,
  recipeShapeFor,
  recipesAsSides,
  recipesForShape,
  roundRecipesEqual,
  staleRoundCount,
  validateRoundConfig,
} from "@/lib/pages";
import type { HueAction, RoundEvent, RoundRecipe, SwitchPage, TopologySnapshot } from "@/lib/types";

// Two lights on one Round page: the pure helpers (contract: hue-switch-console#120).

const group = { rtype: "room" as const, rid: "room-1", groupedLightRid: "group-1" };
const page: SwitchPage = { id: "p1", name: "Bedside", sortOrder: 0, theme: "ember", face: "fill", group, dim: null };

/** Lights a and b in the room, `other` in another one; `without` drops one from the Bridge. */
function snapshot(input: { inRoom?: string[]; without?: string } = {}): TopologySnapshot {
  return {
    receivedAt: "2026-12-20T00:00:00.000Z",
    bridgeid: "B1",
    lights: ["a", "b", "other"].filter((id) => id !== input.without).map((id) => ({ id, name: id })),
    rooms: [
      { id: "room-1", name: "Bedroom", grouped_light_id: "group-1", light_ids: input.inRoom ?? ["a", "b"], rtype: "room" },
      { id: "room-2", name: "Attic", grouped_light_id: "group-2", light_ids: ["other"], rtype: "room" },
    ],
    scenes: [{ id: "relax", name: "Relax", group_rtype: "room", group_rid: "room-1" }],
  };
}

const light = (event: RoundEvent, rid: string, action: HueAction = "toggle", pageId = "p1"): RoundRecipe => ({
  pageId, event, action, target: { rtype: "light", rid },
});
const sides = [light("left", "a"), light("right", "b")];
const doubleBoth: RoundRecipe = {
  pageId: "p1", event: "double_click", action: "off",
  targets: [{ rtype: "light", rid: "a" }, { rtype: "light", rid: "b" }],
};
const doubleScenes: RoundRecipe = {
  pageId: "p1", event: "double_click", action: "recall_scene",
  targets: [{ rtype: "scene", rid: "relax", name: "Relax" }],
};

describe("recipeShapeFor", () => {
  it("is new from 0.17.0, and old below it or without a major.minor.patch version", () => {
    for (const firmware of ["0.17.0", "0.17.1", "0.20.0", "1.0.0"]) expect(recipeShapeFor(firmware)).toBe("new");
    for (const firmware of ["0.16.0", "0.16.99", "0.9.0", null, undefined, "", "0.17", "0.17.0-rc1", "x"]) {
      expect(recipeShapeFor(firmware)).toBe("old");
    }
  });
});

describe("recipesAsSides and recipesForShape", () => {
  it("changes only a page whose tap and double tap are two lights", () => {
    const one = [light("short", "a", "toggle", "p2"), light("double_click", "a", "off", "p2")];
    const got = recipesAsSides([light("short", "a", "on"), ...one, light("double_click", "b", "off")]);
    expect(got).toEqual([light("left", "a"), ...one, light("right", "b")]);
    expect(recipesAsSides(got)).toEqual(got);
  });

  it("old shape: sides as tap and double tap, without the page's own double tap", () => {
    const pair = [light("short", "a"), light("double_click", "b")];
    expect(recipesForShape([...sides, doubleBoth], "old")).toEqual(pair);
    expect(recipesForShape([...sides, doubleScenes], "old")).toEqual(pair);
    const onOff = [light("short", "a", "on"), light("double_click", "b", "off")];
    expect(recipesForShape(onOff, "old")).toEqual(onOff);
  });
});

describe("a page with sides elsewhere in the console", () => {
  it("counts as a two-light page, and its group is found from its sides", () => {
    expect(pageHasTwoLights([...sides, doubleScenes], "p1")).toBe(true);
    expect(inferPageGroup([...sides, doubleBoth], snapshot())).toEqual(group);
  });

  it("two double taps for both lights are equal in any order, and differ from none or another action", () => {
    const swapped = { ...doubleBoth, targets: [...(doubleBoth.targets ?? [])].reverse() };
    expect(roundRecipesEqual([...sides, doubleBoth], [...sides, swapped])).toBe(true);
    expect(roundRecipesEqual([...sides, doubleBoth], [...sides, { ...doubleBoth, action: "on" }])).toBe(false);
    expect(roundRecipesEqual([...sides, doubleBoth], sides)).toBe(false);
  });
});

describe("Clear stale", () => {
  const clear = (recipes: RoundRecipe[], snap: TopologySnapshot) => {
    const next = clearStaleRoundRecipes([page], recipes, snap);
    // What is left can always be saved.
    expect(validateRoundConfig([page], next, snap)).toBeNull();
    expect(staleRoundCount([page], next, snap)).toBe(0);
    return next;
  };

  it("leaves a page with both lights alone", () => {
    for (const recipe of [...sides, doubleBoth]) expect(isRoundRecipeStale(recipe, snapshot(), page)).toBe(false);
    expect(staleRoundCount([page], [...sides, doubleBoth], snapshot())).toBe(0);
    expect(clear([...sides, doubleBoth], snapshot())).toEqual([...sides, doubleBoth]);
  });

  it("one light missing: the other becomes short, and the double tap for both goes", () => {
    const gone = { "off the Bridge": snapshot({ without: "b" }), "in another room": snapshot({ inRoom: ["a"] }) };
    for (const snap of Object.values(gone)) {
      expect(staleRoundCount([page], [...sides, doubleBoth], snap)).toBe(2);
      expect(clear([...sides, doubleBoth], snap)).toEqual([light("short", "a")]);
    }
    expect(clear([...sides, doubleBoth], snapshot({ without: "a" }))).toEqual([light("short", "b")]);
  });

  it("scenes on the double tap stay", () => {
    expect(clear([...sides, doubleScenes], snapshot({ without: "b" }))).toEqual([light("short", "a"), doubleScenes]);
  });

  it("both lights missing: no sides left", () => {
    expect(clear([...sides, doubleBoth], snapshot({ inRoom: [] }))).toEqual([]);
  });
});
