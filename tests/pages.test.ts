import { describe, expect, it } from "vitest";
import {
  computeDim,
  deviceRoundConfig,
  foldForCircle,
  isScreenTimeoutSec,
  normalizePageName,
  planRoundWrite,
  prepareRoundSave,
  validateRoundConfig,
} from "@/lib/pages";
import { parseRoundPages, parseScreenTimeoutSec, roundPageFaceError } from "@/lib/parse";
import type { RoundRecipe, SwitchPage, TopologySnapshot } from "@/lib/types";

const snapshot: TopologySnapshot = {
  receivedAt: "2026-09-29T00:00:00.000Z",
  bridgeid: "001788FFFE123456",
  lights: [
    { id: "lamp", name: "Lamp", caps: ["dim", "ct"] },
    { id: "plug", name: "Plug", caps: ["on_off"] },
    { id: "old", name: "Old bulb" },
    { id: "hall", name: "Hall" },
  ],
  rooms: [
    {
      id: "living",
      name: "Living",
      grouped_light_id: "g-living",
      light_ids: ["lamp", "plug", "old"],
      rtype: "room",
    },
    { id: "hallway", name: "Hallway", grouped_light_id: "g-hall", light_ids: ["hall"], rtype: "room" },
    { id: "nogroup", name: "Empty", grouped_light_id: null, light_ids: [] },
  ],
  scenes: [
    { id: "relax", name: "Relax", group_rtype: "room", group_rid: "living" },
    { id: "bright", name: "Bright", group_rtype: "room", group_rid: "hallway" },
  ],
};

const livingGroup = { rtype: "room" as const, rid: "living", groupedLightRid: "g-living" };

function page(overrides: Partial<SwitchPage> = {}): SwitchPage {
  return {
    id: "p1",
    name: "Living",
    sortOrder: 0,
    theme: "ember",
    face: "classic",
    group: livingGroup,
    dim: null,
    ...overrides,
  };
}

const tapLight = (rid: string): RoundRecipe => ({
  pageId: "p1",
  event: "short",
  action: "toggle",
  target: { rtype: "light", rid },
});

describe("computeDim", () => {
  it("dims the group when a scene is recalled", () => {
    const recipes: RoundRecipe[] = [
      {
        pageId: "p1",
        event: "short",
        action: "recall_scene",
        targets: [{ rtype: "scene", rid: "relax", name: "Relax" }],
      },
    ];
    expect(computeDim(recipes, "g-living", snapshot)).toEqual({ mode: "group", rid: "g-living" });
  });

  it("dims the group when a slot targets the page's grouped_light", () => {
    const recipes: RoundRecipe[] = [
      tapLight("lamp"),
      {
        pageId: "p1",
        event: "double_click",
        action: "off",
        target: { rtype: "grouped_light", rid: "g-living" },
      },
    ];
    expect(computeDim(recipes, "g-living", snapshot)).toEqual({ mode: "group", rid: "g-living" });
  });

  it("dims only the lights the slots target, once each", () => {
    const recipes: RoundRecipe[] = [
      tapLight("lamp"),
      { ...tapLight("lamp"), event: "double_click" },
    ];
    expect(computeDim(recipes, "g-living", snapshot)).toEqual({ mode: "lights", rids: ["lamp"] });
  });

  it("leaves out a light whose caps lack dim", () => {
    const recipes: RoundRecipe[] = [tapLight("lamp"), { ...tapLight("plug"), event: "double_click" }];
    expect(computeDim(recipes, "g-living", snapshot)).toEqual({ mode: "lights", rids: ["lamp"] });
  });

  it("returns null when every targeted light lacks dim", () => {
    expect(computeDim([tapLight("plug")], "g-living", snapshot)).toBeNull();
  });

  it("keeps a light with no caps (old snapshot) or one missing from the snapshot dimmable", () => {
    expect(computeDim([tapLight("old")], "g-living", snapshot)).toEqual({
      mode: "lights",
      rids: ["old"],
    });
    expect(computeDim([tapLight("gone")], "g-living", snapshot)).toEqual({
      mode: "lights",
      rids: ["gone"],
    });
  });

  it("keeps every light dimmable without a snapshot", () => {
    expect(computeDim([tapLight("plug")], "g-living")).toEqual({ mode: "lights", rids: ["plug"] });
  });

  it("returns null with no recipes", () => {
    expect(computeDim([], "g-living", snapshot)).toBeNull();
  });
});

describe("page names", () => {
  it("keeps what the circle can draw, folds the rest and cuts at 12 characters", () => {
    expect(normalizePageName("Salón")).toBe("Salón");
    expect(normalizePageName("Niños")).toBe("Niños");
    expect(normalizePageName("¿Qué?")).toBe("¿Qué?");
    expect(normalizePageName("Ángel")).toBe("Angel");
    expect(normalizePageName("Łazienka")).toBe("Lazienka");
    expect(normalizePageName("Ŀŀŉ")).toBe("Lln");
    expect(normalizePageName("Málaga")).toBe("Málaga");
    expect(normalizePageName("  Living room upstairs ")).toBe("Living room");
    expect(normalizePageName("Kitchen 🍳")).toBe("Kitchen");
  });

  it("keeps spaces while typing and trims them only on save (TIN-1578)", () => {
    expect(foldForCircle("Dormitori ")).toBe("Dormitori ");
    expect(foldForCircle(" Kitchen 🍳")).toBe(" Kitchen ");
    expect(normalizePageName("Dormitori ")).toBe("Dormitori");
    expect(normalizePageName("   Dormitori P")).toBe("Dormitori P");
  });

  it("falls back to Page when nothing is left", () => {
    expect(normalizePageName("🌙")).toBe("Page");
    expect(normalizePageName("   ")).toBe("Page");
  });

  it("parseRoundPages folds names for the circle, defaults the theme and keeps order", () => {
    const pages = parseRoundPages([
      { id: "a", name: "Dormitório", group: livingGroup },
      { id: "b", name: "Hall", theme: "night", group: null },
    ]);
    expect(pages).toEqual([
      { id: "a", name: "Dormitório", sortOrder: 0, theme: "ember", group: livingGroup, dim: null },
      { id: "b", name: "Hall", sortOrder: 1, theme: "night", group: null, dim: null },
    ]);
  });

  it("parseRoundPages rejects an unknown theme or a malformed group", () => {
    expect(parseRoundPages([{ id: "a", name: "A", theme: "neon" }])).toBeNull();
    expect(parseRoundPages([{ id: "a", name: "A", group: { rtype: "area", rid: "x" } }])).toBeNull();
  });
});

describe("screen timeout", () => {
  it("allows 0 (never) or 10–600 whole seconds", () => {
    expect(isScreenTimeoutSec(0)).toBe(true);
    expect(isScreenTimeoutSec(10)).toBe(true);
    expect(isScreenTimeoutSec(600)).toBe(true);
    expect(isScreenTimeoutSec(9)).toBe(false);
    expect(isScreenTimeoutSec(601)).toBe(false);
    expect(isScreenTimeoutSec(30.5)).toBe(false);
    expect(isScreenTimeoutSec("30")).toBe(false);
  });

  it("parseScreenTimeoutSec: undefined when omitted, null when invalid, numeric strings accepted", () => {
    expect(parseScreenTimeoutSec(undefined)).toBeUndefined();
    expect(parseScreenTimeoutSec(45)).toBe(45);
    expect(parseScreenTimeoutSec(" 60 ")).toBe(60);
    expect(parseScreenTimeoutSec("")).toBeNull();
    expect(parseScreenTimeoutSec(5)).toBeNull();
    expect(parseScreenTimeoutSec("abc")).toBeNull();
  });
});

describe("validateRoundConfig", () => {
  it("accepts a page with a group and recipes inside it", () => {
    expect(validateRoundConfig([page()], [tapLight("lamp")], snapshot)).toBeNull();
  });

  it("needs at least one page", () => {
    expect(validateRoundConfig([], [], snapshot)).toBe("a round display needs at least one page");
  });

  it("requires a group on save", () => {
    expect(validateRoundConfig([page({ group: null })], [], snapshot)).toBe(
      "page Living needs a room or zone",
    );
  });

  it("refuses a group that is not in the snapshot", () => {
    expect(
      validateRoundConfig(
        [page({ group: { rtype: "room", rid: "attic", groupedLightRid: "g-attic" } })],
        [],
        snapshot,
      ),
    ).toBe("unknown room or zone for page Living");
  });

  it("refuses duplicate page ids and names over 12 characters", () => {
    expect(validateRoundConfig([page(), page({ name: "Other" })], [], snapshot)).toBe(
      "duplicate page id p1",
    );
    expect(validateRoundConfig([page({ name: "Thirteen char" })], [], snapshot)).toBe(
      "page name must be 1–12 characters",
    );
  });

  it("refuses more than 6 pages", () => {
    const pages = Array.from({ length: 7 }, (_, i) => page({ id: `p${i}`, sortOrder: i }));
    expect(validateRoundConfig(pages, [], snapshot)).toBe("at most 6 pages");
  });

  it("refuses a recipe outside the page's room", () => {
    expect(validateRoundConfig([page()], [tapLight("hall")], snapshot)).toBe(
      "Recipes must belong to the page's room or zone.",
    );
  });

  it("refuses a scene from another room", () => {
    const recipes: RoundRecipe[] = [
      {
        pageId: "p1",
        event: "short",
        action: "recall_scene",
        targets: [{ rtype: "scene", rid: "bright", name: "Bright" }],
      },
    ];
    expect(validateRoundConfig([page()], recipes, snapshot)).toBe(
      "Scenes must belong to the page's room or zone.",
    );
  });

  it("refuses two recipes for the same page and event", () => {
    expect(validateRoundConfig([page()], [tapLight("lamp"), tapLight("old")], snapshot)).toBe(
      "duplicate recipe for p1:short",
    );
  });
});

describe("page face", () => {
  it("parseRoundPages leaves a missing face out, keeps fill and refuses anything else", () => {
    const pages = parseRoundPages([
      { id: "a", name: "A", group: livingGroup },
      { id: "b", name: "B", face: "fill", group: livingGroup },
    ]);
    expect(pages?.map((item) => item.face)).toEqual([undefined, "fill"]);
    expect(parseRoundPages([{ id: "a", name: "A", face: "dial" }])).toBeNull();
  });

  it("roundPageFaceError names the allowed faces for a bad value only", () => {
    expect(roundPageFaceError([{ name: "A", face: "dial" }])).toBe('face must be "classic" or "fill"');
    expect(roundPageFaceError([{ name: "A" }, { name: "B", face: "fill" }])).toBeNull();
  });

  it("validateRoundConfig refuses an unknown face", () => {
    const bad = { ...page(), face: "dial" } as unknown as SwitchPage;
    expect(validateRoundConfig([bad], [], snapshot)).toBe("unknown face dial");
    expect(validateRoundConfig([page({ face: "fill" })], [], snapshot)).toBeNull();
  });
});

describe("Round poll payload (deviceRoundConfig, as GET /api/device/config sends it)", () => {
  const config = (pages: SwitchPage[], axis: "horizontal" | "vertical" = "horizontal") =>
    deviceRoundConfig({
      rev: 4,
      pageSwipeAxis: axis,
      screenTimeoutSec: 30,
      pages,
      recipes: [tapLight("lamp")],
    }) as { pageSwipeAxis: string; pages: Record<string, unknown>[] };

  it("sends face on every page, classic when unset", () => {
    const unset = { ...page({ id: "p2", name: "Old" }), face: undefined } as unknown as SwitchPage;
    const body = config([page(), page({ id: "p3", name: "Glass", face: "fill" }), unset]);
    expect(body.pages.map((item) => item.face)).toEqual(["classic", "fill", "classic"]);
    expect(body.pages[0]).toEqual({
      id: "p1",
      name: "Living",
      theme: "ember",
      face: "classic",
      group: livingGroup,
      dim: null,
    });
  });

  it("keeps the stored axis while every page is classic", () => {
    expect(config([page()], "vertical").pageSwipeAxis).toBe("vertical");
    expect(config([page()], "horizontal").pageSwipeAxis).toBe("horizontal");
  });

  it("sends horizontal when any page is fill, whatever is stored", () => {
    const pages = [page(), page({ id: "p2", face: "fill" })];
    expect(config(pages, "vertical").pageSwipeAxis).toBe("horizontal");
  });
});

describe("pages PUT: prepareRoundSave", () => {
  const parsed = (raw: unknown[]) => {
    const pages = parseRoundPages(raw);
    if (!pages) throw new Error("parse failed");
    return pages;
  };

  it("coerces a vertical axis to horizontal when a saved page is fill", () => {
    const saved = prepareRoundSave({
      requestedAxis: "vertical",
      pages: parsed([
        { id: "p1", name: "Living", group: livingGroup },
        { id: "p2", name: "Glass", face: "fill", group: livingGroup },
      ]),
      existingPages: [],
    });
    expect(saved.pageSwipeAxis).toBe("horizontal");
  });

  it("coerces the axis when the fill face is the stored one the request left out", () => {
    const saved = prepareRoundSave({
      requestedAxis: "vertical",
      pages: parsed([{ id: "p1", name: "Living", group: livingGroup }]),
      existingPages: [{ id: "p1", face: "fill" }],
    });
    expect(saved.pages[0].face).toBe("fill");
    expect(saved.pageSwipeAxis).toBe("horizontal");
  });

  it("keeps vertical when no page is fill", () => {
    const saved = prepareRoundSave({
      requestedAxis: "vertical",
      pages: parsed([{ id: "p1", name: "Living", group: livingGroup }]),
      existingPages: [{ id: "p1", face: "classic" }],
    });
    expect(saved.pageSwipeAxis).toBe("vertical");
  });

  it("keeps a stored face when the page has none, matched by id; a new page is classic", () => {
    const saved = prepareRoundSave({
      requestedAxis: "horizontal",
      pages: parsed([
        { id: "p2", name: "Glass", group: livingGroup },
        { id: "p1", name: "Living", face: "classic", group: livingGroup },
        { id: "draft-1", name: "New", group: livingGroup },
      ]),
      existingPages: [
        { id: "p1", face: "fill" },
        { id: "p2", face: "fill" },
      ],
    });
    expect(saved.pages.map((item) => item.face)).toEqual(["fill", "classic", "classic"]);
  });
});

describe("replaceRoundConfig: planRoundWrite", () => {
  it("never plans vertical with a fill page", () => {
    const plan = planRoundWrite({
      existingIds: ["p1"],
      pageSeq: 2,
      pageSwipeAxis: "vertical",
      pages: [page(), page({ id: "draft-1", name: "Glass", face: "fill" })],
      recipes: [],
    });
    expect(plan.pageSwipeAxis).toBe("horizontal");
  });

  it("keeps vertical with classic pages, renumbers new pages and moves their recipes", () => {
    const plan = planRoundWrite({
      existingIds: ["p1"],
      pageSeq: 2,
      pageSwipeAxis: "vertical",
      pages: [page(), page({ id: "draft-1", name: "Hall" })],
      recipes: [{ ...tapLight("lamp"), pageId: "draft-1" }],
    });
    expect(plan.pageSwipeAxis).toBe("vertical");
    expect(plan.pages.map((item) => [item.id, item.sortOrder, item.face])).toEqual([
      ["p1", 0, "classic"],
      ["p2", 1, "classic"],
    ]);
    expect(plan.recipes[0].pageId).toBe("p2");
    expect(plan.pageSeq).toBe(3);
  });

  it("writes an unknown face as classic", () => {
    const odd = { ...page(), face: "dial" } as unknown as SwitchPage;
    const plan = planRoundWrite({
      existingIds: ["p1"],
      pageSeq: 2,
      pageSwipeAxis: "horizontal",
      pages: [odd],
      recipes: [],
    });
    expect(plan.pages[0].face).toBe("classic");
  });
});
