import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeRoundDb } from "./fake-round-db";

// The page editor's Controls choice, saved and loaded again: what the editor builds goes through
// the real pages PUT and GET and lib/db.ts, against the in-memory SQL stand-in.

const world = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("@/lib/sql", () => ({ sql: () => (world.db as FakeRoundDb).client() }));
vi.mock("@/lib/env", () => ({ isDbConfigured: () => true }));
vi.mock("@/lib/auth", () => ({ getSessionUser: async () => ({ id: "u1" }) }));
vi.mock("@/lib/ensure-schema", () => ({ ensureSchema: async () => {} }));

import { GET as pagesGet, PUT as pagesPut } from "@/app/api/switches/[mac]/pages/route";
import {
  changeToSides,
  changeToWholeScreen,
  pageControls,
  pickSideLight,
  setSidesDoubleTap,
  sideSummary,
  sidesDoubleTapSummary,
} from "@/lib/page-controls";
import { findRoundRecipe } from "@/lib/pages";
import type { RoundRecipe, SwitchPage, TopologySnapshot } from "@/lib/types";

const MAC = "aabbccddeeff";
const db = new FakeRoundDb();
world.db = db;

const group = { rtype: "room" as const, rid: "room-1", groupedLightRid: "group-1" };
const snapshot: TopologySnapshot = {
  receivedAt: "2026-12-20T00:00:00.000Z",
  bridgeid: "B1",
  lights: [
    { id: "light-a", name: "Floor lamp", caps: ["dim"] },
    { id: "light-b", name: "Desk lamp", caps: ["dim"] },
    { id: "light-c", name: "Ceiling", caps: ["dim"] },
  ],
  rooms: [
    { id: "room-1", name: "Living room", grouped_light_id: "group-1", light_ids: ["light-a", "light-b", "light-c"], rtype: "room" },
  ],
  scenes: [{ id: "scene-1", name: "Relax", group_rtype: "room", group_rid: "room-1" }],
};
const roomLights = ["light-a", "light-b", "light-c"];

function seed(recipes: Record<string, unknown>[]) {
  db.reset();
  db.switches = [
    {
      id: "s1", user_id: "u1", mac: MAC, label: null, firmware: "0.16.0", bridgeid: "B1",
      bridge_ip: null, channels: [], api_key_id: "k1", rev: 12, last_seen_at: null,
      created_at: "2026-12-01T00:00:00.000Z", product: "round", page_swipe_axis: "horizontal", page_seq: 2,
      screen_timeout_sec: 30, applied_rev: null, served_rev: null, apply_failed: false,
      editing_until: null, recipe_shape: "old",
    },
  ];
  db.bridges = [{ id: "b1", user_id: "u1", bridgeid: "B1", bridge_ip: null, label: null, snapshot }];
  db.pages = [
    {
      switch_id: "s1", id: "p1", name: "Living", sort_order: 0, theme: "ember", face: "fill",
      group_rtype: "room", group_rid: "room-1", grouped_light_rid: "group-1", dim: { mode: "group", rid: "group-1" },
    },
  ];
  db.recipes = recipes;
}

const row = (event: string, action: string, rid: string, rtype = "light") => ({
  switch_id: "s1", page_id: "p1", event, action, target_rtype: rtype, target_rid: rid, targets: [],
});
const wholeRows = () => [row("short", "toggle", "group-1", "grouped_light"), row("double_click", "off", "group-1", "grouped_light")];

const params = { params: Promise.resolve({ mac: MAC }) };
type Loaded = { pages: SwitchPage[]; recipes: RoundRecipe[] };
const load = async () => (await (await pagesGet(new Request("http://x"), params)).json()) as Loaded;
/** Saves as the workspace does: the pages without `dim`, and the draft's recipes. */
async function save(pages: SwitchPage[], recipes: RoundRecipe[]): Promise<Loaded> {
  const res = await pagesPut(
    new Request("http://x", {
      method: "PUT",
      body: JSON.stringify({
        pageSwipeAxis: "horizontal",
        screenTimeoutSec: 30,
        pages: pages.map(({ id, name, theme, face, group: g }) => ({ id, name, theme, face, group: g })),
        recipes,
      }),
    }),
    params,
  );
  expect(res.status).toBe(200);
  return (await res.json()) as Loaded;
}
const sidesOf = (recipes: RoundRecipe[]) =>
  (["left", "right"] as const).map((side) => sideSummary(findRoundRecipe(recipes, "p1", side), snapshot));
const double = (recipes: RoundRecipe[]) =>
  sidesDoubleTapSummary(findRoundRecipe(recipes, "p1", "double_click"), snapshot);

beforeEach(() => db.reset());

describe("Controls, saved and loaded again", () => {
  it("Whole screen to Left and right, with a swap and Turn off on the double tap", async () => {
    seed(wholeRows());
    const start = await load();
    expect(pageControls(start.recipes, "p1")).toBe("whole");

    let draft = changeToSides(start.recipes, "p1", roomLights) ?? [];
    draft = pickSideLight(draft, "p1", "left", "light-b").recipes;
    draft = setSidesDoubleTap(draft, "p1", "off");
    const saved = await save(start.pages, draft);
    for (const got of [saved, await load()]) {
      expect(pageControls(got.recipes, "p1")).toBe("sides");
      expect(sidesOf(got.recipes)).toEqual(["Toggles Desk lamp", "Toggles Floor lamp"]);
      expect(double(got.recipes)).toBe("Turns off Desk lamp and Floor lamp");
      expect(got.pages[0].dim).toEqual({ mode: "lights", rids: ["light-b", "light-a"] });
    }
  });

  it("Left and right with scenes on the double tap", async () => {
    seed(wholeRows());
    const start = await load();
    let draft = changeToSides(start.recipes, "p1", roomLights) ?? [];
    draft = setSidesDoubleTap(draft, "p1", "scenes").map((recipe) =>
      recipe.event === "double_click"
        ? { ...recipe, targets: [{ rtype: "scene" as const, rid: "scene-1", name: "Relax" }] }
        : recipe,
    );
    await save(start.pages, draft);
    const got = await load();
    expect(sidesOf(got.recipes)).toEqual(["Toggles Floor lamp", "Toggles Desk lamp"]);
    expect(double(got.recipes)).toBe("Recalls Relax");
  });

  it("Left and right back to Whole screen", async () => {
    seed([row("left", "toggle", "light-a"), row("right", "toggle", "light-b")]);
    const start = await load();
    expect(pageControls(start.recipes, "p1")).toBe("sides");
    await save(start.pages, changeToWholeScreen(start.recipes, "p1", group) ?? []);
    const got = await load();
    expect(pageControls(got.recipes, "p1")).toBe("whole");
    expect(got.recipes).toEqual([
      { pageId: "p1", event: "short", action: "toggle", target: { rtype: "grouped_light", rid: "group-1" } },
    ]);
    expect(got.pages[0].dim).toEqual({ mode: "group", rid: "group-1" });
  });

  it("a two-light page stored before left and right opens as Left and right, and saves as it", async () => {
    seed([row("short", "on", "light-a"), row("double_click", "off", "light-b")]);
    const start = await load();
    expect(pageControls(start.recipes, "p1")).toBe("sides");
    expect(sidesOf(start.recipes)).toEqual(["Toggles Floor lamp", "Toggles Desk lamp"]);
    expect(double(start.recipes)).toBe("Does nothing");

    await save(start.pages, setSidesDoubleTap(start.recipes, "p1", "toggle"));
    const got = await load();
    expect(sidesOf(got.recipes)).toEqual(["Toggles Floor lamp", "Toggles Desk lamp"]);
    expect(double(got.recipes)).toBe("Toggles Floor lamp and Desk lamp");
    expect(db.recipes.map((r) => r.event).sort()).toEqual(["double_click", "left", "right"]);
  });
});
