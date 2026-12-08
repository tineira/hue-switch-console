import { describe, expect, it } from "vitest";
import {
  SPLIT_FACE_NOTE,
  drawnPageFace,
  pageHasTwoLights,
  showsSplitFaceNote,
} from "@/lib/pages";
import type { HueAction, RoundEvent, RoundRecipe, SwitchPage } from "@/lib/types";

function light(event: RoundEvent, rid: string, action: HueAction = "toggle", pageId = "p1"): RoundRecipe {
  return { pageId, event, action, target: { rtype: "light", rid } };
}

const twoLights = [light("short", "lamp-a"), light("double_click", "lamp-b")];

function page(face: SwitchPage["face"], id = "p1"): Pick<SwitchPage, "id" | "face"> {
  return { id, face };
}

// Mirrors recipesTwoChildLights() in hue-round-switch recipes.h (rule 24).
describe("pageHasTwoLights", () => {
  it("is true for two different child lights with toggle, on or off", () => {
    expect(pageHasTwoLights(twoLights, "p1")).toBe(true);
    expect(pageHasTwoLights([light("short", "a", "on"), light("double_click", "b", "off")], "p1")).toBe(true);
  });

  it("is false for the same light on both slots", () => {
    expect(pageHasTwoLights([light("short", "a"), light("double_click", "a", "off")], "p1")).toBe(false);
  });

  it("compares rids exactly, like strcmp", () => {
    expect(pageHasTwoLights([light("short", "abc"), light("double_click", "ABC")], "p1")).toBe(true);
  });

  it("is false when the double tap is missing", () => {
    expect(pageHasTwoLights([light("short", "a")], "p1")).toBe(false);
  });

  it("is false when either slot is a group, a scene list or has no rid", () => {
    const group: RoundRecipe = {
      pageId: "p1",
      event: "double_click",
      action: "off",
      target: { rtype: "grouped_light", rid: "g" },
    };
    const scenes: RoundRecipe = {
      pageId: "p1",
      event: "double_click",
      action: "recall_scene",
      targets: [{ rtype: "scene", rid: "s", name: "S" }],
    };
    const sceneOnLight: RoundRecipe = {
      pageId: "p1",
      event: "double_click",
      action: "recall_scene",
      target: { rtype: "light", rid: "b" },
    };
    expect(pageHasTwoLights([light("short", "a"), group], "p1")).toBe(false);
    expect(pageHasTwoLights([light("short", "a"), scenes], "p1")).toBe(false);
    expect(pageHasTwoLights([light("short", "a"), sceneOnLight], "p1")).toBe(false);
    expect(pageHasTwoLights([light("short", ""), light("double_click", "b")], "p1")).toBe(false);
  });

  it("only looks at the asked page", () => {
    expect(pageHasTwoLights(twoLights, "p2")).toBe(false);
    expect(pageHasTwoLights([light("short", "a"), light("double_click", "b", "toggle", "p2")], "p1")).toBe(false);
  });
});

describe("split face on a Fill page", () => {
  it("shows the note only with face fill and two lights", () => {
    expect(showsSplitFaceNote(page("fill"), twoLights)).toBe(true);
    expect(showsSplitFaceNote(page("classic"), twoLights)).toBe(false);
    expect(showsSplitFaceNote(page("fill"), [light("short", "a"), light("double_click", "a")])).toBe(false);
    expect(showsSplitFaceNote(page("fill"), [light("short", "a")])).toBe(false);
  });

  it("draws classic for that layout and Fill again once it changes", () => {
    expect(drawnPageFace(page("fill"), twoLights)).toBe("classic");
    expect(drawnPageFace(page("fill"), [light("short", "a")])).toBe("fill");
    expect(drawnPageFace(page("classic"), twoLights)).toBe("classic");
  });

  it("names the firmware version, since 0.8.0 boards still draw Fill", () => {
    expect(SPLIT_FACE_NOTE).toContain("classic split face");
    expect(SPLIT_FACE_NOTE).toContain("0.9.0");
  });
});
