import { describe, expect, it } from "vitest";
import { drawnPageFace, fillDimNote, pageHasTwoLights } from "@/lib/pages";
import type { HueAction, RoundEvent, RoundRecipe, SwitchPage } from "@/lib/types";

function light(event: RoundEvent, rid: string, action: HueAction = "toggle", pageId = "p1"): RoundRecipe {
  return { pageId, event, action, target: { rtype: "light", rid } };
}

const twoLights = [light("short", "lamp-a"), light("double_click", "lamp-b")];

function page(face: SwitchPage["face"], id = "p1"): Pick<SwitchPage, "id" | "face"> {
  return { id, face };
}

// Rule 24 in docs/round-pages.md is the one definition of "two different lights": this console
// and the Round firmware's recipesTwoChildLights() (hue-round-switch recipes.h) both implement it.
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

  it("with two recipes for the same event, the first one counts, as on the board", () => {
    // The second tap recipe names another light: ignored, so the page is still two lights.
    expect(pageHasTwoLights([light("short", "a"), light("short", "b"), light("double_click", "b")], "p1")).toBe(true);
    // The first double tap is the same light as the tap: not split, whatever comes after it.
    expect(pageHasTwoLights([light("short", "a"), light("double_click", "a"), light("double_click", "b")], "p1")).toBe(false);
  });

  it("only looks at the asked page", () => {
    expect(pageHasTwoLights(twoLights, "p2")).toBe(false);
    expect(pageHasTwoLights([light("short", "a"), light("double_click", "b", "toggle", "p2")], "p1")).toBe(false);
  });
});

describe("the face a switch draws for a Fill page with two lights", () => {
  const sides = [light("left", "lamp-a"), light("right", "lamp-b")];

  it("below Round 0.17.0, or with no known firmware: the classic split face", () => {
    expect(drawnPageFace(page("fill"), twoLights, "old")).toBe("classic");
    expect(drawnPageFace(page("fill"), sides, "old")).toBe("classic");
  });

  it("from Round 0.17.0: Fill, with two waves", () => {
    expect(drawnPageFace(page("fill"), sides, "new")).toBe("fill");
    expect(drawnPageFace(page("fill"), twoLights, "new")).toBe("fill");
  });

  it("any other layout draws the face it has, for every firmware", () => {
    for (const shape of ["old", "new"] as const) {
      expect(drawnPageFace(page("fill"), [light("short", "a")], shape)).toBe("fill");
      expect(drawnPageFace(page("classic"), twoLights, shape)).toBe("classic");
      expect(drawnPageFace(page("classic"), sides, shape)).toBe("classic");
    }
  });
});

describe("the sentence under the face selector of a Fill page", () => {
  it("says where the page dims", () => {
    expect(fillDimNote(true, false, "new")).toBe("Up and down dims the page's dimmer.");
    expect(fillDimNote(true, false, "old")).toBe("Up and down dims the page's dimmer.");
    expect(fillDimNote(true, true, "new")).toBe("Drag up or down on a side to dim its light.");
    expect(fillDimNote(false, false, "new")).toBe("This page has no dimmer, so up and down does nothing.");
    expect(fillDimNote(false, true, "new")).toBe("This page has no dimmer, so up and down does nothing.");
  });

  it("left and right on older or unknown firmware: what that switch shows until it updates", () => {
    expect(fillDimNote(true, true, "old")).toBe(
      "Until this switch has firmware 0.17.0 or later, it shows this page as Classic, split in two, and the ring dims both lights.",
    );
    expect(fillDimNote(false, true, "old")).toBe(
      "Until this switch has firmware 0.17.0 or later, it shows this page as Classic, split in two.",
    );
  });

  it("no longer carries the split-face note of Round 0.9.0", () => {
    for (const shape of ["old", "new"] as const) {
      for (const sides of [true, false]) {
        expect(fillDimNote(true, sides, shape)).not.toContain("0.9.0");
      }
    }
  });
});
