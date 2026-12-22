import { describe, expect, it } from "vitest";
import type { BridgeSwitch, LoadedBridge } from "@/lib/bridge-switches";
import { buildLightsModel, lightDetail } from "@/lib/lights-map";
import {
  PAIR_TO_SIDES_NOTICE,
  SIDES_FIRMWARE_NOTE,
  SWAP_NOTICE,
  changeToSides,
  changeToWholeScreen,
  controlsNote,
  pageControls,
  pickSideLight,
  roundGestureLabel,
  sceneScopeNote,
  setSidesDoubleTap,
  sideSummary,
  sidesBlockedReason,
  sidesDimRow,
  sidesDoubleTapNote,
  sidesDoubleTapSummary,
  sidesSceneNote,
  toWholeNotice,
  twoLightPairAsSides,
} from "@/lib/page-controls";
import {
  computeDim,
  findRoundRecipe,
  recipesAsSides,
  staleRoundCount,
  validateRoundConfig,
} from "@/lib/pages";
import type { RoundEvent, RoundRecipe, SwitchPage, TopologySnapshot } from "@/lib/types";

// The page editor's Controls choice, Whole screen or Left and right: the pure steps behind it.

const group = { rtype: "room" as const, rid: "living", groupedLightRid: "g-living" };
const page: SwitchPage = { id: "p1", name: "Living", sortOrder: 0, theme: "ember", face: "fill", group, dim: null };
const snapshot: TopologySnapshot = {
  receivedAt: "2026-12-20T00:00:00.000Z",
  bridgeid: "B1",
  lights: [
    { id: "floor", name: "Floor lamp", caps: ["dim"] },
    { id: "desk", name: "Desk lamp", caps: ["dim"] },
    { id: "ceiling", name: "Ceiling", caps: ["dim"] },
    { id: "plug", name: "Plug", caps: ["on_off"] },
    { id: "hall", name: "Hall light", caps: ["dim"] },
  ],
  rooms: [
    { id: "living", name: "Living room", grouped_light_id: "g-living", light_ids: ["floor", "desk", "ceiling", "plug"], rtype: "room" },
    { id: "hall", name: "Hall", grouped_light_id: "g-hall", light_ids: ["hall"], rtype: "room" },
  ],
  scenes: [
    { id: "relax", name: "Relax", group_rtype: "room", group_rid: "living" },
    { id: "read", name: "Read", group_rtype: "room", group_rid: "living" },
  ],
};
const roomLights = ["floor", "desk", "ceiling", "plug"];

const light = (event: RoundEvent, rid: string, action: RoundRecipe["action"] = "toggle", pageId = "p1"): RoundRecipe => ({
  pageId, event, action, target: { rtype: "light", rid },
});
const whole: RoundRecipe[] = [
  { pageId: "p1", event: "short", action: "toggle", target: { rtype: "grouped_light", rid: "g-living" } },
  { pageId: "p1", event: "double_click", action: "off", target: { rtype: "grouped_light", rid: "g-living" } },
];
const other = light("short", "hall", "toggle", "p2");
const sides = [light("left", "floor"), light("right", "desk")];
const scenesDouble: RoundRecipe = {
  pageId: "p1", event: "double_click", action: "recall_scene",
  targets: [{ rtype: "scene", rid: "relax", name: "Relax" }, { rtype: "scene", rid: "read", name: "Read" }],
};
const rid = (recipes: RoundRecipe[], event: RoundEvent) => findRoundRecipe(recipes, "p1", event)?.target?.rid;

describe("changing Controls", () => {
  it("to Left and right: the first two lights of the room, and nothing on the double tap", () => {
    const next = changeToSides([other, ...whole], "p1", roomLights);
    expect(next).toEqual([other, light("left", "floor"), light("right", "desk")]);
    expect(pageControls(next ?? [], "p1")).toBe("sides");
    expect(validateRoundConfig([page], next?.filter((r) => r.pageId === "p1") ?? [], snapshot)).toBeNull();
  });

  it("drops scenes on the double tap too: it starts as Nothing", () => {
    const next = changeToSides([whole[0], scenesDouble], "p1", roomLights);
    expect(next?.map((r) => r.event)).toEqual(["left", "right"]);
  });

  it("back to Whole screen: tap toggles the whole room, and nothing on the double tap", () => {
    const next = changeToWholeScreen([other, ...sides, scenesDouble], "p1", group);
    expect(next).toEqual([other, whole[0]]);
    expect(pageControls(next ?? [], "p1")).toBe("whole");
  });

  it("does nothing when the page is already that way, or the room has fewer than two lights", () => {
    expect(changeToSides(sides, "p1", roomLights)).toBeNull();
    expect(changeToWholeScreen(whole, "p1", group)).toBeNull();
    expect(changeToSides(whole, "p1", ["floor"])).toBeNull();
    expect(changeToSides(whole, "p1", [])).toBeNull();
  });

  it("says why Left and right is not available, by the room's name", () => {
    expect(sidesBlockedReason("Hall", 1)).toBe("Hall has one light. Left and right needs two.");
    expect(sidesBlockedReason("Attic", 0)).toBe("Attic has no lights. Left and right needs two.");
    expect(sidesBlockedReason("Living room", 2)).toBeNull();
  });

  it("names what changed in the notice", () => {
    expect(toWholeNotice("Living room")).toBe("Tap now toggles all of Living room, and double tap does nothing.");
  });
});

describe("a Whole screen page whose tap and double tap become two different lights", () => {
  const tapFloor = light("short", "floor", "on");

  it("becomes Left and right at once, as a save stores it: both Toggle, nothing on the double tap", () => {
    // The editor's flow: Tap is already one light, then Double tap is given another one.
    const draft = [other, tapFloor, light("double_click", "desk", "off")];
    const got = twoLightPairAsSides(draft, "p1");
    expect(got).toEqual([other, light("left", "floor"), light("right", "desk")]);
    expect(got?.filter((r) => r.pageId === "p1")).toEqual(recipesAsSides(draft).filter((r) => r.pageId === "p1"));
    expect(pageControls(got ?? [], "p1")).toBe("sides");
    expect(validateRoundConfig([page], got?.filter((r) => r.pageId === "p1") ?? [], snapshot)).toBeNull();
    expect(PAIR_TO_SIDES_NOTICE).toContain("each side toggles one light");
    expect(PAIR_TO_SIDES_NOTICE).toContain("double tap does nothing");
  });

  it("does not happen with scenes on the double tap, a room-wide target, the same light or no double tap", () => {
    expect(twoLightPairAsSides([tapFloor, scenesDouble], "p1")).toBeNull();
    expect(twoLightPairAsSides([tapFloor, whole[1]], "p1")).toBeNull();
    expect(twoLightPairAsSides([whole[0], light("double_click", "desk", "off")], "p1")).toBeNull();
    expect(twoLightPairAsSides([tapFloor, light("double_click", "floor", "off")], "p1")).toBeNull();
    expect(twoLightPairAsSides([tapFloor], "p1")).toBeNull();
    expect(twoLightPairAsSides(whole, "p1")).toBeNull();
  });

  it("leaves a page with sides, and other pages, alone", () => {
    expect(twoLightPairAsSides(sides, "p1")).toBeNull();
    const pair2 = [light("short", "floor", "toggle", "p2"), light("double_click", "desk", "toggle", "p2")];
    expect(twoLightPairAsSides([...whole, ...pair2], "p1")).toBeNull();
    expect(twoLightPairAsSides([...whole, ...pair2], "p2")).toEqual([
      ...whole, light("left", "floor", "toggle", "p2"), light("right", "desk", "toggle", "p2"),
    ]);
  });
});

describe("the note in the Double tap card of a page with left and right", () => {
  it("from Round 0.17.0 says what the action does", () => {
    expect(sidesDoubleTapNote("none", "new")).toBe("Taps act at once, because the switch does not wait for a second tap.");
    expect(sidesDoubleTapNote("off", "new")).toBe("Double tap either side. Both lights turn off.");
    expect(sidesDoubleTapNote("on", "new")).toBe("Each light returns to its last level.");
    expect(sidesDoubleTapNote("scenes", "new")).toBeNull();
    expect(sidesSceneNote("Living room", "new")).toBe("Scenes change all of Living room, not only these two lights.");
  });

  it("below it says only that the switch does not use the double tap yet, once an action is set", () => {
    const unused = "This switch does not use the double tap for both lights until it has Round firmware 0.17.0 or later.";
    expect(sidesDoubleTapNote("none", "old")).toBeNull();
    for (const action of ["toggle", "on", "off"] as const) expect(sidesDoubleTapNote(action, "old")).toBe(unused);
    expect(sidesSceneNote("Living room", "old")).toBe(
      "This switch does not use this double tap until it has Round firmware 0.17.0 or later. " +
        "Scenes change all of Living room, not only these two lights.",
    );
  });
});

describe("the note under Controls", () => {
  it("shows the firmware sentence only for a switch on older or unknown firmware", () => {
    const each = "Each side of the screen controls one light.";
    expect(controlsNote({ controls: "sides", blocked: null, shape: "new" })).toBe(each);
    expect(controlsNote({ controls: "sides", blocked: null, shape: "old" })).toBe(`${each} ${SIDES_FIRMWARE_NOTE}`);
    expect(SIDES_FIRMWARE_NOTE).toContain("0.17.0");
    expect(controlsNote({ controls: "whole", blocked: null, shape: "old" })).toBe("A tap anywhere does the same thing.");
  });

  it("gives the reason instead when the room cannot have sides", () => {
    const blocked = sidesBlockedReason("Hall", 1);
    expect(controlsNote({ controls: "whole", blocked, shape: "new" })).toBe(blocked);
  });
});

describe("picking a side's light", () => {
  it("replaces the light of that side", () => {
    const got = pickSideLight(sides, "p1", "right", "ceiling");
    expect(got.swapped).toBe(false);
    expect([rid(got.recipes, "left"), rid(got.recipes, "right")]).toEqual(["floor", "ceiling"]);
  });

  it("swaps the two when the light is on the other side", () => {
    const got = pickSideLight([other, ...sides], "p1", "left", "desk");
    expect(got.swapped).toBe(true);
    expect([rid(got.recipes, "left"), rid(got.recipes, "right")]).toEqual(["desk", "floor"]);
    expect(got.recipes).toContainEqual(other);
    expect(SWAP_NOTICE).toBe("The two sides were swapped.");
  });

  it("picking the side's own light changes nothing", () => {
    const got = pickSideLight(sides, "p1", "left", "floor");
    expect(got.recipes).toBe(sides);
    expect(got.swapped).toBe(false);
  });

  it("keeps a two-light double tap on the page's two lights, left first", () => {
    const start = setSidesDoubleTap(sides, "p1", "off");
    const got = pickSideLight(start, "p1", "left", "ceiling").recipes;
    expect(findRoundRecipe(got, "p1", "double_click")).toEqual({
      pageId: "p1", event: "double_click", action: "off",
      targets: [{ rtype: "light", rid: "ceiling" }, { rtype: "light", rid: "desk" }],
    });
    expect(validateRoundConfig([page], got, snapshot)).toBeNull();
    const swapped = pickSideLight(got, "p1", "right", "ceiling").recipes;
    expect(validateRoundConfig([page], swapped, snapshot)).toBeNull();
  });

  it("leaves scenes on the double tap alone", () => {
    const got = pickSideLight([...sides, scenesDouble], "p1", "right", "ceiling").recipes;
    expect(findRoundRecipe(got, "p1", "double_click")).toEqual(scenesDouble);
  });

  it("a side with a light that left the room: picking a room light clears the stale side and its double tap", () => {
    const stale = [light("left", "hall"), light("right", "desk"), {
      pageId: "p1", event: "double_click" as const, action: "toggle" as const,
      targets: [{ rtype: "light" as const, rid: "hall" }, { rtype: "light" as const, rid: "desk" }],
    }];
    expect(staleRoundCount([page], stale, snapshot)).toBe(2);
    expect(sideSummary(stale[0], snapshot)).toBe("Toggles Hall light");
    const got = pickSideLight(stale, "p1", "left", "floor").recipes;
    expect(staleRoundCount([page], got, snapshot)).toBe(0);
    expect(validateRoundConfig([page], got, snapshot)).toBeNull();
  });

  it("a stale side that takes the other side's light hands its own to that side", () => {
    const got = pickSideLight([light("left", "gone"), light("right", "desk")], "p1", "left", "desk");
    expect(got.swapped).toBe(true);
    expect([rid(got.recipes, "left"), rid(got.recipes, "right")]).toEqual(["desk", "gone"]);
    expect(sideSummary(findRoundRecipe(got.recipes, "p1", "right"), snapshot)).toBe("Toggles unknown target");
  });

  it("never leaves a page with one side: a missing side cannot take the other side's light", () => {
    const one = [light("left", "floor")];
    expect(pickSideLight(one, "p1", "right", "floor").recipes).toBe(one);
    const got = pickSideLight(one, "p1", "right", "desk").recipes;
    expect([rid(got, "left"), rid(got, "right")]).toEqual(["floor", "desk"]);
  });
});

describe("the double tap of a page with left and right", () => {
  it("toggle, on and off name both lights in targets, with no target", () => {
    for (const action of ["toggle", "on", "off"] as const) {
      const got = setSidesDoubleTap(sides, "p1", action);
      expect(findRoundRecipe(got, "p1", "double_click")).toEqual({
        pageId: "p1", event: "double_click", action,
        targets: [{ rtype: "light", rid: "floor" }, { rtype: "light", rid: "desk" }],
      });
      expect(validateRoundConfig([page], got, snapshot)).toBeNull();
    }
  });

  it("scenes keep the picked scenes, and Nothing removes the recipe", () => {
    const withScenes = setSidesDoubleTap([...sides, scenesDouble], "p1", "scenes");
    expect(findRoundRecipe(withScenes, "p1", "double_click")).toEqual(scenesDouble);
    const fresh = setSidesDoubleTap(setSidesDoubleTap(sides, "p1", "off"), "p1", "scenes");
    expect(findRoundRecipe(fresh, "p1", "double_click")?.targets).toEqual([]);
    expect(setSidesDoubleTap([...sides, scenesDouble], "p1", "none")).toEqual(sides);
  });

  it("says in words what it does", () => {
    expect(sidesDoubleTapSummary(undefined, snapshot)).toBe("Does nothing");
    expect(sidesDoubleTapSummary(findRoundRecipe(setSidesDoubleTap(sides, "p1", "off"), "p1", "double_click"), snapshot))
      .toBe("Turns off Floor lamp and Desk lamp");
    expect(sidesDoubleTapSummary(findRoundRecipe(setSidesDoubleTap(sides, "p1", "toggle"), "p1", "double_click"), snapshot))
      .toBe("Toggles Floor lamp and Desk lamp");
    expect(sidesDoubleTapSummary(scenesDouble, snapshot)).toBe("Cycles Relax → Read");
    expect(sceneScopeNote("Living room")).toBe("Scenes change all of Living room, not only these two lights.");
  });
});

describe("labels", () => {
  it("names each gesture the same everywhere", () => {
    expect((["short", "double_click", "left", "right"] as const).map(roundGestureLabel)).toEqual([
      "Tap", "Double tap", "Left", "Right",
    ]);
  });

  it("a side's header says which light it toggles", () => {
    expect(sideSummary(sides[0], snapshot)).toBe("Toggles Floor lamp");
    expect(sideSummary(undefined, snapshot)).toBe("No light picked");
  });

  it("the last row is Drag on Fill, each side its own light, and Ring on Classic, both together", () => {
    const dim = computeDim(sides, "g-living", snapshot);
    const row = (face: "fill" | "classic", recipes = sides, d = dim) =>
      sidesDimRow({ face, dim: d, recipes, pageId: "p1", snapshot });
    expect(row("fill")).toEqual({ label: "Drag", text: "Left side dims Floor lamp, right side dims Desk lamp" });
    expect(row("classic")).toEqual({ label: "Ring", text: "Dims Floor lamp and Desk lamp together" });
    // A plug cannot dim: it is left out, on either side.
    const withPlug = [light("left", "plug"), light("right", "desk")];
    const plugDim = computeDim(withPlug, "g-living", snapshot);
    expect(row("fill", withPlug, plugDim)).toEqual({ label: "Drag", text: "Right side dims Desk lamp" });
    expect(row("classic", withPlug, plugDim)).toEqual({ label: "Ring", text: "Dims Desk lamp" });
    expect(row("fill", sides, null)).toEqual({ label: "Drag", text: "Unused" });
  });
});

describe("a page stored before left and right", () => {
  it("opens as Left and right: tap light on the left, double-tap light on the right, nothing on the double tap", () => {
    const stored = [light("short", "floor", "on"), light("double_click", "desk", "off")];
    const loaded = recipesAsSides(stored);
    expect(pageControls(loaded, "p1")).toBe("sides");
    expect(sideSummary(findRoundRecipe(loaded, "p1", "left"), snapshot)).toBe("Toggles Floor lamp");
    expect(sideSummary(findRoundRecipe(loaded, "p1", "right"), snapshot)).toBe("Toggles Desk lamp");
    expect(sidesDoubleTapSummary(findRoundRecipe(loaded, "p1", "double_click"), snapshot)).toBe("Does nothing");
  });
});

describe("the Lights map", () => {
  const bridge: LoadedBridge = { bridgeid: "B1", bridgeIp: null, label: null, updatedAt: snapshot.receivedAt, snapshot };
  const round = (firmware: string | null, face: SwitchPage["face"], recipes: RoundRecipe[]) =>
    ({
      mac: "aabbccddeeff", label: "Round", firmware, product: "round", last_seen_at: null, channels: [],
      simpleChannels: [], pages: [{ ...page, face }], roundRecipes: recipes,
    }) as unknown as BridgeSwitch;
  const names = (firmware: string | null, face: SwitchPage["face"], recipes: RoundRecipe[]) =>
    buildLightsModel(bridge, [round(firmware, face, recipes)]).gestures.map((g) => g.name);
  const off = setSidesDoubleTap(sides, "p1", "off");

  it("lists Left, Right, Double tap and Drag for a Fill page with left and right", () => {
    const model = buildLightsModel(bridge, [round("0.17.0", "fill", off)]);
    expect(model.gestures.map((g) => g.name)).toEqual(["Left", "Right", "Double tap", "Drag", "Drag"]);
    const what = (id: string) => lightDetail(model, model.lights[id]).blocks[0].lines[0].what;
    expect(what("floor")).toBe("Left toggles it · Double tap turns off it with Desk lamp · Drag dims it");
    expect(what("desk")).toBe("Right toggles it · Double tap turns off it with Floor lamp · Drag dims it");
    expect(model.stale).toEqual([]);
  });

  it("Ring for both lights on Classic, and on Fill while the switch still draws the split face", () => {
    expect(names("0.17.0", "classic", off)).toEqual(["Left", "Right", "Double tap", "Ring"]);
    expect(names("0.16.0", "fill", off)).toEqual(["Left", "Right", "Ring"]);
    expect(names(null, "fill", off)).toEqual(["Left", "Right", "Ring"]);
  });

  it("a switch below Round 0.17.0 does not get the double tap of a page with left and right, so it is not listed", () => {
    expect(names("0.16.1", "classic", off)).toEqual(["Left", "Right", "Ring"]);
    expect(names("0.16.1", "fill", [...sides, scenesDouble])).toEqual(["Left", "Right", "Ring"]);
    // A whole-screen page keeps its double tap on every firmware.
    expect(names("0.16.1", "fill", whole)).toEqual(["Tap", "Double tap", "Ring"]);
  });

  it("scenes on the double tap act on the room, and a whole-screen page keeps Tap, Double tap and Ring", () => {
    const model = buildLightsModel(bridge, [round("0.17.0", "fill", [...sides, scenesDouble])]);
    const double = model.gestures.find((g) => g.name === "Double tap");
    expect(double?.act).toBe("scenes");
    expect(double?.t).toEqual({ k: "g", key: "r:living" });
    expect(names("0.17.0", "fill", whole)).toEqual(["Tap", "Double tap", "Ring"]);
  });

  it("a double tap that names a light the Bridge no longer has is stale", () => {
    const gone: RoundRecipe = {
      pageId: "p1", event: "double_click", action: "off",
      targets: [{ rtype: "light", rid: "floor" }, { rtype: "light", rid: "gone" }],
    };
    const model = buildLightsModel(bridge, [round("0.17.0", "fill", [...sides, gone])]);
    expect(model.stale.map((g) => g.name)).toEqual(["Double tap"]);
  });
});
