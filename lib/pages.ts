import {
  DEFAULT_ROUND_THEME,
  MAX_ROUND_PAGES,
  MAX_SCENE_LIST,
  PAGE_NAME_MAX,
  ROUND_CIRCLE_CHARS,
  isRoundThemeId,
  normalizeRoundTheme,
} from "@/lib/round-themes";
import { isTargetStale } from "@/lib/recipes";
import { compareVersions } from "@/lib/web-setup/devices";
import type {
  DimSet,
  LightListItem,
  PageFace,
  PageGroup,
  PageSwipeAxis,
  Recipe,
  RecipeShape,
  RecipeTarget,
  Room,
  RoundEvent,
  RoundRecipe,
  SceneListItem,
  SwitchPage,
  SwitchProduct,
  TopologySnapshot,
} from "@/lib/types";

export {
  DEFAULT_ROUND_THEME,
  MAX_ROUND_PAGES,
  MAX_SCENE_LIST,
  PAGE_NAME_MAX,
  normalizeRoundTheme,
};

export const ROUND_EVENTS: RoundEvent[] = ["short", "double_click", "left", "right"];

/** Tap, or left and right, and double tap: at most 3 recipes on each page. */
export const MAX_ROUND_RECIPES = MAX_ROUND_PAGES * 3;

/** The first Round release that runs `left`, `right` and a two-light `double_click`. */
export const ROUND_SIDES_MIN_FIRMWARE = "0.17.0";

/** A firmware that is missing or not `major.minor.patch` gets the old shape. */
export function recipeShapeFor(firmware: string | null | undefined): RecipeShape {
  const cmp = compareVersions(firmware ?? "", ROUND_SIDES_MIN_FIRMWARE);
  return cmp === 0 || cmp === 1 ? "new" : "old";
}

export const DEFAULT_SCREEN_TIMEOUT_SEC = 30;

export const PAGE_FACES: PageFace[] = ["classic", "fill"];
export const DEFAULT_PAGE_FACE: PageFace = "classic";

export function isPageFace(value: unknown): value is PageFace {
  return value === "classic" || value === "fill";
}

/** A missing or unknown face is classic, as on the board. */
export function normalizePageFace(value: unknown): PageFace {
  return value === "fill" ? "fill" : DEFAULT_PAGE_FACE;
}

export function hasFillPage(pages: Pick<SwitchPage, "face">[]): boolean {
  return pages.some((page) => normalizePageFace(page.face) === "fill");
}

/**
 * The swipe axis a switch runs with: a Fill page uses a vertical drag to dim, so any
 * Fill page makes it horizontal, whatever was asked or stored (docs/round-pages.md, rule 26).
 */
export function effectivePageSwipeAxis(
  axis: PageSwipeAxis,
  pages: Pick<SwitchPage, "face">[],
): PageSwipeAxis {
  return hasFillPage(pages) ? "horizontal" : axis;
}
export const MIN_SCREEN_TIMEOUT_SEC = 10;
export const MAX_SCREEN_TIMEOUT_SEC = 600;

/**
 * Which product a register makes a switch, and whether it wipes its Round pages.
 * The register's `product` wins (it is required with a `mac`). Only an explicit `"simple"`
 * on a stored Round wipes its pages; a stored Simple that says `"round"` keeps its rows.
 */
export function decideSwitchProduct(input: {
  requested: SwitchProduct;
  existing: { product: SwitchProduct } | null | undefined;
}): { product: SwitchProduct; wipeToSimple: boolean } {
  const { requested, existing } = input;
  const wipeToSimple = existing?.product === "round" && requested === "simple";
  return { product: requested, wipeToSimple };
}

export function findRoundRecipe(
  recipes: RoundRecipe[],
  pageId: string,
  event: RoundEvent,
): RoundRecipe | undefined {
  return recipes.find(
    (recipe) => recipe.pageId === pageId && recipe.event === event,
  );
}

/** A recipe that drives one child light: a `light` target with toggle, on or off. */
function isChildLightRecipe(recipe: RoundRecipe | undefined): recipe is RoundRecipe & {
  target: RecipeTarget;
} {
  return Boolean(
    recipe?.target?.rid &&
      recipe.target.rtype === "light" &&
      (recipe.action === "toggle" || recipe.action === "on" || recipe.action === "off"),
  );
}

function twoLights(a: RoundRecipe | undefined, b: RoundRecipe | undefined): boolean {
  return isChildLightRecipe(a) && isChildLightRecipe(b) && a.target.rid !== b.target.rid;
}

/** The page has a `left` or a `right` recipe. */
export function pageHasSides(recipes: RoundRecipe[], pageId: string): boolean {
  return recipes.some((r) => r.pageId === pageId && (r.event === "left" || r.event === "right"));
}

/**
 * A two-light page from before `left` and `right`: tap and double tap drive two different child
 * lights. Same test as the Round firmware's `recipesTwoChildLights` (recipes.h): both slots must
 * exist, each a `light` target with toggle / on / off and a rid, and the rids must differ (exact,
 * case-sensitive compare). The first recipe per event counts, as on the board.
 */
function isOldTwoLightPage(recipes: RoundRecipe[], pageId: string): boolean {
  return (
    !pageHasSides(recipes, pageId) &&
    twoLights(
      findRoundRecipe(recipes, pageId, "short"),
      findRoundRecipe(recipes, pageId, "double_click"),
    )
  );
}

/**
 * The page controls two different child lights, as `left` and `right` or as the older tap and
 * double tap pair (docs/round-pages.md, rule 24).
 */
export function pageHasTwoLights(recipes: RoundRecipe[], pageId: string): boolean {
  return (
    isOldTwoLightPage(recipes, pageId) ||
    twoLights(
      findRoundRecipe(recipes, pageId, "left"),
      findRoundRecipe(recipes, pageId, "right"),
    )
  );
}

/** `convert` runs on every recipe of the pages that `match`; the other recipes stay as they are. */
function mapPagesWhere(
  recipes: RoundRecipe[],
  match: (pageId: string) => boolean,
  convert: (recipe: RoundRecipe) => RoundRecipe | null,
): RoundRecipe[] {
  const ids = new Set([...new Set(recipes.map((recipe) => recipe.pageId))].filter(match));
  if (ids.size === 0) return recipes;
  return recipes.flatMap((recipe) =>
    ids.has(recipe.pageId) ? (convert(recipe) ?? []) : [recipe],
  );
}

/**
 * Stored recipes read as sides: a two-light page from before `left` and `right` becomes `left`
 * (its tap) and `right` (its double tap), both `toggle`, with nothing on the double tap. Every
 * other page is unchanged. Nothing is written: the page is stored as sides at its next save.
 */
export function recipesAsSides(recipes: RoundRecipe[]): RoundRecipe[] {
  return mapPagesWhere(
    recipes,
    (id) => isOldTwoLightPage(recipes, id),
    (recipe) => ({
      pageId: recipe.pageId,
      event: recipe.event === "short" ? "left" : "right",
      action: "toggle",
      target: recipe.target,
    }),
  );
}

/**
 * The recipes a switch gets for its shape (docs/round-pages.md §11.2). `new`: sides. `old`:
 * a page with sides goes as `short` (left) and `double_click` (right), without its own double
 * tap; a page still stored as the old pair goes exactly as stored, `on` and `off` included.
 */
export function recipesForShape(recipes: RoundRecipe[], shape: RecipeShape): RoundRecipe[] {
  if (shape === "new") return recipesAsSides(recipes);
  return mapPagesWhere(
    recipes,
    (id) => pageHasSides(recipes, id),
    (recipe) =>
      recipe.event === "left" || recipe.event === "right"
        ? { ...recipe, event: recipe.event === "left" ? "short" : "double_click" }
        : null,
  );
}

/** The scenes of a `recall_scene` recipe; empty for any other. */
export function recipeScenes(recipe: RoundRecipe | undefined): SceneListItem[] {
  if (recipe?.action !== "recall_scene") return [];
  return (recipe.targets ?? []).filter((item): item is SceneListItem => item.rtype === "scene");
}

/** The lights of a two-light double tap; empty for any other recipe. */
export function recipeLights(recipe: RoundRecipe | undefined): LightListItem[] {
  if (!recipe || recipe.action === "recall_scene") return [];
  return (recipe.targets ?? []).filter((item): item is LightListItem => item.rtype === "light");
}

/**
 * The face the switch draws for this page. A Fill page with two lights is Fill, with two waves,
 * from Round 0.17.0 (`shape` is `new`). Below it, or with no known firmware, the switch draws
 * the classic split face (firmware 0.9.0 and later); the stored and polled `face` stays `fill`.
 */
export function drawnPageFace(
  page: Pick<SwitchPage, "id" | "face">,
  recipes: RoundRecipe[],
  shape: RecipeShape,
): PageFace {
  const face = normalizePageFace(page.face);
  return face === "fill" && shape === "old" && pageHasTwoLights(recipes, page.id) ? "classic" : face;
}

/**
 * The sentence under the face selector of a Fill page: where it dims. A page with left and right
 * on a switch that cannot draw it as Fill yet (`shape` is `old`) says what that switch shows.
 */
export function fillDimNote(hasDimmer: boolean, sides: boolean, shape: RecipeShape): string {
  if (sides && shape === "old") {
    const until = `Until this switch has firmware ${ROUND_SIDES_MIN_FIRMWARE} or later, it shows this page as Classic, split in two`;
    return hasDimmer ? `${until}, and the ring dims both lights.` : `${until}.`;
  }
  if (!hasDimmer) return "This page has no dimmer, so up and down does nothing.";
  return sides
    ? "Drag up or down on a side to dim its light."
    : "Up and down dims the page's dimmer.";
}

export function sceneGroupRid(
  snapshot: TopologySnapshot,
  sceneRid: string,
): string | null {
  return snapshot.scenes.find((scene) => scene.id === sceneRid)?.group_rid ?? null;
}

// Letters with no decomposition fold to the closest base letter, as the firmware does.
const CIRCLE_FOLD_EXTRA: Record<string, string> = {
  Ø: "O", ø: "o", Ð: "D", ð: "d", Þ: "T", þ: "t", Đ: "D", đ: "d", Ħ: "H", ħ: "h",
  ı: "i", Ĳ: "I", ĳ: "i", ĸ: "k", Ł: "L", ł: "l", Ŋ: "N", ŋ: "n", Œ: "O", œ: "o",
  Ŧ: "T", ŧ: "t", ſ: "s",
  // Compatibility-only decompositions that NFD leaves alone.
  Ŀ: "L", ŀ: "l", ŉ: "n",
};

/**
 * What the Round can draw: ASCII and ROUND_CIRCLE_CHARS stay; other accented letters lose
 * the accent (Á → A, Ł → L); anything else (emoji, other scripts) is dropped.
 * Spaces stay, also at the ends, so the name field keeps a space you just typed;
 * normalizePageName trims when the name is saved.
 */
export function foldForCircle(input: string): string {
  let out = "";
  for (const ch of input.normalize("NFC")) {
    if ((ch >= " " && ch <= "~") || ROUND_CIRCLE_CHARS.includes(ch)) {
      out += ch;
      continue;
    }
    const base = CIRCLE_FOLD_EXTRA[ch] ?? ch.normalize("NFD").replace(/\p{M}/gu, "");
    out += base.replace(/[^ -~]/g, "");
  }
  return out;
}

/** Circle fold + 12-character disk limit. Empty after fold → "Page". */
export function normalizePageName(input: string): string {
  const folded = foldForCircle(input).trim().slice(0, PAGE_NAME_MAX).trim();
  return folded || "Page";
}

export function pageNameFromGroup(name: string): string {
  return normalizePageName(name);
}

export function pageGroupFromRoom(room: Room): PageGroup | null {
  if (!room.grouped_light_id) return null;
  return {
    rtype: room.rtype === "zone" ? "zone" : "room",
    rid: room.id,
    groupedLightRid: room.grouped_light_id,
  };
}

export function pickableGroups(snapshot: TopologySnapshot): Room[] {
  return snapshot.rooms.filter((room) => Boolean(room.grouped_light_id));
}

export function resolvePageGroup(
  snapshot: TopologySnapshot,
  group: PageGroup | null | undefined,
): PageGroup | null {
  if (!group?.rid) return null;
  const room = snapshot.rooms.find((item) => item.id === group.rid);
  return room ? pageGroupFromRoom(room) : null;
}

export function groupsEqual(
  a: PageGroup | null | undefined,
  b: PageGroup | null | undefined,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.rtype === b.rtype &&
    a.rid === b.rid &&
    a.groupedLightRid === b.groupedLightRid
  );
}

export function dimsEqual(a: DimSet | null | undefined, b: DimSet | null | undefined): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  if (a.mode !== b.mode) return false;
  if (a.mode === "group" && b.mode === "group") return a.rid === b.rid;
  if (a.mode === "lights" && b.mode === "lights") {
    return (
      a.rids.length === b.rids.length &&
      a.rids.every((rid, index) => rid === b.rids[index])
    );
  }
  return false;
}

export function roomForGroup(
  snapshot: TopologySnapshot,
  groupRid: string,
): Room | undefined {
  return snapshot.rooms.find((room) => room.id === groupRid);
}

export function targetBelongsToGroup(
  target: RecipeTarget,
  group: PageGroup,
  snapshot: TopologySnapshot,
): boolean {
  if (target.rtype === "grouped_light") {
    return target.rid === group.groupedLightRid;
  }
  if (target.rtype === "light") {
    const room = roomForGroup(snapshot, group.rid);
    return Boolean(room?.light_ids?.includes(target.rid));
  }
  if (target.rtype === "scene") {
    return sceneGroupRid(snapshot, target.rid) === group.rid;
  }
  return false;
}

function groupFromTarget(
  snapshot: TopologySnapshot,
  target: RecipeTarget | undefined,
): PageGroup | null {
  if (!target) return null;
  if (target.rtype === "light") {
    const room = snapshot.rooms.find((item) =>
      (item.light_ids ?? []).includes(target.rid),
    );
    return room ? pageGroupFromRoom(room) : null;
  }
  if (target.rtype === "grouped_light") {
    const room = snapshot.rooms.find(
      (item) => item.grouped_light_id === target.rid,
    );
    return room ? pageGroupFromRoom(room) : null;
  }
  if (target.rtype === "scene") {
    const groupRid = sceneGroupRid(snapshot, target.rid);
    if (!groupRid) return null;
    const room = roomForGroup(snapshot, groupRid);
    return room ? pageGroupFromRoom(room) : null;
  }
  return null;
}

function groupFromRecipe(
  recipe: RoundRecipe | undefined,
  snapshot: TopologySnapshot,
): PageGroup | null {
  if (!recipe) return null;
  if (recipe.action === "recall_scene") {
    const first = recipeScenes(recipe)[0];
    if (!first) return null;
    return groupFromTarget(snapshot, { rtype: "scene", rid: first.rid });
  }
  return groupFromTarget(snapshot, recipe.target);
}

/** Spec §14: light → its room, scene → its group, grouped_light → that group. */
export function inferPageGroup(
  recipes: RoundRecipe[],
  snapshot: TopologySnapshot,
): PageGroup | null {
  for (const event of ["short", "left", "right", "double_click"] as const) {
    const group = groupFromRecipe(recipes.find((recipe) => recipe.event === event), snapshot);
    if (group) return group;
  }
  return null;
}

function lightHasDimCap(
  snapshot: TopologySnapshot | null | undefined,
  rid: string,
): boolean {
  if (!snapshot) return true;
  const light = snapshot.lights.find((item) => item.id === rid);
  if (!light) return true;
  if (!Array.isArray(light.caps)) return true;
  return light.caps.includes("dim");
}

function dimLights(rids: string[], snapshot: TopologySnapshot | null | undefined): DimSet | null {
  const dimmable = rids.filter((rid) => lightHasDimCap(snapshot, rid));
  return dimmable.length > 0 ? { mode: "lights", rids: dimmable } : null;
}

/**
 * One page's dimmer (docs/round-pages.md §8.2). A page with sides → its two lights, whatever its
 * double tap does. Else, in order: scene → group; any grouped_light of the page → group;
 * only child lights → those lights; else null. Tap=lamp + double=off group → group.
 * grouped_light counts as dimmable. lights mode: exclude only when `caps` is an
 * array that lacks `"dim"`. Missing `caps` (old snapshot) stays dimmable.
 */
export function computeDim(
  recipes: RoundRecipe[],
  groupedLightRid: string | null | undefined,
  snapshot?: TopologySnapshot | null,
): DimSet | null {
  // Read as sides, so the answer is the same for both shapes and never moves `rev` with them.
  const sides = recipesAsSides(recipes);
  const left = sides.find((recipe) => recipe.event === "left");
  const right = sides.find((recipe) => recipe.event === "right");
  if (left || right) {
    const lights = [left, right].flatMap((side) =>
      side?.target?.rtype === "light" ? [side.target.rid] : [],
    );
    return dimLights(lights, snapshot);
  }
  const tap = recipes.find((recipe) => recipe.event === "short");
  const dbl = recipes.find((recipe) => recipe.event === "double_click");
  const slots = [tap, dbl].filter((recipe): recipe is RoundRecipe => Boolean(recipe));
  const groupRid =
    groupedLightRid ||
    slots.find((recipe) => recipe.target?.rtype === "grouped_light")?.target?.rid;
  if (slots.some((recipe) => recipe.action === "recall_scene")) {
    return groupRid ? { mode: "group", rid: groupRid } : null;
  }
  if (
    slots.some(
      (recipe) =>
        recipe.target?.rtype === "grouped_light" &&
        (!groupedLightRid || recipe.target.rid === groupedLightRid),
    )
  ) {
    return groupRid ? { mode: "group", rid: groupRid } : null;
  }
  const rids: string[] = [];
  for (const recipe of slots) {
    if (recipe.target?.rtype !== "light") return null;
    if (!rids.includes(recipe.target.rid)) rids.push(recipe.target.rid);
  }
  if (rids.length === 0) return null;
  return dimLights(rids, snapshot);
}

export function sceneListItem(
  snapshot: TopologySnapshot,
  rid: string,
  fallbackName = "",
): SceneListItem {
  const scene = snapshot.scenes.find((item) => item.id === rid);
  return {
    rtype: "scene",
    rid,
    name: scene?.name ?? fallbackName,
  };
}

export function withSceneNames(
  recipes: RoundRecipe[],
  snapshot: TopologySnapshot,
): RoundRecipe[] {
  return recipes.map((recipe) => {
    if (recipe.action !== "recall_scene" || !recipe.targets?.length) {
      return recipe;
    }
    return {
      ...recipe,
      targets: recipeScenes(recipe).map((item) =>
        sceneListItem(snapshot, item.rid, item.name),
      ),
    };
  });
}

/**
 * A side's light must still be in the page's room or zone. When that group itself is gone, only
 * a light the Bridge no longer has counts: the editor asks for another group first.
 */
function isPageLightStale(
  rid: string,
  page: Pick<SwitchPage, "group"> | undefined,
  snapshot: TopologySnapshot,
): boolean {
  const target: RecipeTarget = { rtype: "light", rid };
  if (isTargetStale(snapshot, target)) return true;
  const group = resolvePageGroup(snapshot, page?.group);
  return group !== null && !targetBelongsToGroup(target, group, snapshot);
}

/** Needs `page` for a side and for a two-light double tap: their lights belong to its group. */
export function isRoundRecipeStale(
  recipe: RoundRecipe,
  snapshot: TopologySnapshot,
  page?: Pick<SwitchPage, "group">,
): boolean {
  if (recipe.action === "recall_scene") {
    return recipeScenes(recipe).some((item) =>
      isTargetStale(snapshot, { rtype: "scene", rid: item.rid }),
    );
  }
  const lights = recipeLights(recipe);
  if (lights.length > 0) return lights.some((item) => isPageLightStale(item.rid, page, snapshot));
  if (!recipe.target) return true;
  if (recipe.event === "left" || recipe.event === "right") {
    return isPageLightStale(recipe.target.rid, page, snapshot);
  }
  return isTargetStale(snapshot, recipe.target);
}

/** Assignments to clear: each missing scene of a list, and each other stale recipe. */
export function staleRoundCount(
  pages: Pick<SwitchPage, "id" | "group">[],
  recipes: RoundRecipe[],
  snapshot: TopologySnapshot,
): number {
  let count = 0;
  for (const recipe of recipesAsSides(recipes)) {
    if (recipe.action === "recall_scene") {
      count += recipeScenes(recipe).filter((item) =>
        isTargetStale(snapshot, { rtype: "scene", rid: item.rid }),
      ).length;
    } else if (isRoundRecipeStale(recipe, snapshot, pages.find((page) => page.id === recipe.pageId))) {
      count += 1;
    }
  }
  return count;
}

/**
 * Clear stale: removes what is missing. A page that loses one side keeps the other light as
 * `short`, without a two-light double tap; scenes on its double tap stay.
 */
export function clearStaleRoundRecipes(
  pages: Pick<SwitchPage, "id" | "group">[],
  recipes: RoundRecipe[],
  snapshot: TopologySnapshot,
): RoundRecipe[] {
  const next: RoundRecipe[] = [];
  for (const recipe of recipesAsSides(recipes)) {
    if (recipe.action === "recall_scene") {
      const targets = recipeScenes(recipe).filter(
        (item) => !isTargetStale(snapshot, { rtype: "scene", rid: item.rid }),
      );
      if (targets.length === 0) continue;
      next.push({ ...recipe, targets });
      continue;
    }
    if (!isRoundRecipeStale(recipe, snapshot, pages.find((page) => page.id === recipe.pageId))) {
      next.push(recipe);
    }
  }
  return next.map((recipe) => {
    const other = recipe.event === "left" ? "right" : recipe.event === "right" ? "left" : null;
    return other && !findRoundRecipe(next, recipe.pageId, other)
      ? { ...recipe, event: "short" }
      : recipe;
  });
}

export function pagesEqual(a: SwitchPage[], b: SwitchPage[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((page, index) => {
    const other = b[index];
    return (
      page.id === other.id &&
      page.name === other.name &&
      page.theme === other.theme &&
      normalizePageFace(page.face) === normalizePageFace(other.face) &&
      page.sortOrder === other.sortOrder &&
      groupsEqual(page.group, other.group)
    );
  });
}

export function roundRecipesEqual(a: RoundRecipe[], b: RoundRecipe[]): boolean {
  const serialize = (list: RoundRecipe[]) =>
    [...list]
      .map((recipe) => {
        const lights = recipeLights(recipe);
        if (lights.length > 0) {
          // The order of the two lights has no meaning.
          const rids = lights.map((item) => item.rid).sort().join(",");
          return `${recipe.pageId}|${recipe.event}|${recipe.action}|lights|${rids}`;
        }
        if (recipe.action === "recall_scene") {
          const targets = (recipe.targets ?? [])
            .map((item) => item.rid)
            .join(",");
          return `${recipe.pageId}|${recipe.event}|${recipe.action}|${targets}`;
        }
        return `${recipe.pageId}|${recipe.event}|${recipe.action}|${recipe.target?.rtype ?? ""}|${recipe.target?.rid ?? ""}`;
      })
      .sort()
      .join(";");
  return serialize(a) === serialize(b);
}

export function nextPageName(pages: SwitchPage[]): string {
  const n = pages.length + 1;
  const name = `Page ${n}`;
  return name.slice(0, PAGE_NAME_MAX);
}

export function validateRoundConfig(
  pages: SwitchPage[],
  recipes: RoundRecipe[],
  snapshot: TopologySnapshot,
): string | null {
  if (pages.length < 1) return "a round display needs at least one page";
  if (pages.length > MAX_ROUND_PAGES) {
    return `at most ${MAX_ROUND_PAGES} pages`;
  }
  if (recipes.length > MAX_ROUND_RECIPES) {
    return `at most ${MAX_ROUND_RECIPES} recipes on a round display`;
  }

  const pageIds = new Set<string>();
  for (const page of pages) {
    if (!page.id) return "page id is required";
    if (pageIds.has(page.id)) return `duplicate page id ${page.id}`;
    pageIds.add(page.id);
    const name = page.name.trim();
    if (name.length < 1 || name.length > PAGE_NAME_MAX) {
      return `page name must be 1–${PAGE_NAME_MAX} characters`;
    }
    if (!isRoundThemeId(page.theme)) {
      return `unknown theme ${page.theme}`;
    }
    if (!isPageFace(page.face)) {
      return `unknown face ${String(page.face)}`;
    }
    const resolved = resolvePageGroup(snapshot, page.group);
    if (!page.group) {
      return `page ${page.name} needs a room or zone`;
    }
    if (!resolved) {
      return `unknown room or zone for page ${page.name}`;
    }
    if (page.group.rtype !== "room" && page.group.rtype !== "zone") {
      return `group rtype must be room or zone`;
    }
  }

  const seen = new Set<string>();
  const lightIds = new Set(snapshot.lights.map((light) => light.id));
  const groupedIds = new Set(
    snapshot.rooms
      .map((room) => room.grouped_light_id)
      .filter((id): id is string => Boolean(id)),
  );
  const sceneIds = new Set(snapshot.scenes.map((scene) => scene.id));
  const pageById = new Map(pages.map((page) => [page.id, page]));

  for (const recipe of recipes) {
    const key = `${recipe.pageId}:${recipe.event}`;
    if (seen.has(key)) return `duplicate recipe for ${key}`;
    seen.add(key);
    if (!pageIds.has(recipe.pageId)) {
      return `unknown pageId ${recipe.pageId}`;
    }
    if (!isRoundEvent(recipe.event)) {
      return `event ${recipe.event} is not valid for a round page`;
    }
    const page = pageById.get(recipe.pageId);
    const group = page ? resolvePageGroup(snapshot, page.group) : null;
    if (!group) {
      return `page ${page?.name ?? recipe.pageId} needs a room or zone`;
    }

    if (recipe.event === "left" || recipe.event === "right") {
      if (recipe.action !== "toggle" || recipe.target?.rtype !== "light") {
        return `${recipe.event} must toggle one light`;
      }
    }
    if (
      recipe.event === "double_click" &&
      recipe.action !== "recall_scene" &&
      pageHasSides(recipes, recipe.pageId)
    ) {
      const problem = twoLightDoubleTapError(recipes, recipe);
      if (problem) return problem;
      continue;
    }

    if (recipe.action === "recall_scene") {
      const targets = recipe.targets ?? [];
      if (targets.length < 1 || targets.length > MAX_SCENE_LIST) {
        return "recall_scene needs 1–8 scenes";
      }
      for (const item of targets) {
        if (item.rtype !== "scene") {
          return "recall_scene targets must be scenes";
        }
        if (!sceneIds.has(item.rid)) {
          return `unknown scene rid ${item.rid}`;
        }
        const itemGroup = sceneGroupRid(snapshot, item.rid);
        if (!itemGroup) {
          return `scene ${item.rid} has no room or zone`;
        }
        if (itemGroup !== group.rid) {
          return "Scenes must belong to the page's room or zone.";
        }
      }
    } else {
      const target = recipe.target;
      if (!target) return `${recipe.action} requires a target`;
      if (target.rtype === "scene") {
        return `${recipe.action} cannot target a scene`;
      }
      if (target.rtype === "light" && !lightIds.has(target.rid)) {
        return `unknown light rid ${target.rid}`;
      }
      if (target.rtype === "grouped_light" && !groupedIds.has(target.rid)) {
        return `unknown grouped_light rid ${target.rid}`;
      }
      if (!targetBelongsToGroup(target, group, snapshot)) {
        return "Recipes must belong to the page's room or zone.";
      }
    }
  }

  for (const page of pages) {
    if (!pageHasSides(recipes, page.id)) continue;
    const left = findRoundRecipe(recipes, page.id, "left");
    const right = findRoundRecipe(recipes, page.id, "right");
    if (!left || !right) return `page ${page.name} needs both left and right`;
    if (findRoundRecipe(recipes, page.id, "short")) {
      return `page ${page.name} cannot have short with left and right`;
    }
    if (left.target?.rid === right.target?.rid) {
      return `left and right must be two different lights on page ${page.name}`;
    }
  }
  return null;
}

/** A lights `double_click` on a page with sides names the page's two lights, and only in `targets`. */
function twoLightDoubleTapError(recipes: RoundRecipe[], recipe: RoundRecipe): string | null {
  if (recipe.target) return "double_click on a page with left and right takes targets, not target";
  const sides = (["left", "right"] as const).map(
    (event) => findRoundRecipe(recipes, recipe.pageId, event)?.target?.rid,
  );
  const targets = recipe.targets ?? [];
  const named = new Set(recipeLights(recipe).map((item) => item.rid));
  return targets.length === 2 && named.size === 2 && sides.every((rid) => rid && named.has(rid))
    ? null
    : "double_click targets must be the page's two lights";
}

export function recipeToC1(recipe: Recipe): RoundRecipe {
  if (recipe.action === "recall_scene") {
    return {
      pageId: "p1",
      event: recipe.event === "double_click" ? "double_click" : "short",
      action: "recall_scene",
      targets: [
        {
          rtype: "scene",
          rid: recipe.target.rid,
          name: "",
        },
      ],
    };
  }
  return {
    pageId: "p1",
    event: recipe.event === "double_click" ? "double_click" : "short",
    action: recipe.action,
    target: recipe.target,
  };
}

export function deviceRoundRecipe(recipe: RoundRecipe): Record<string, unknown> {
  if (recipe.action === "recall_scene") {
    return {
      pageId: recipe.pageId,
      event: recipe.event,
      action: recipe.action,
      targets: recipeScenes(recipe).map((item) => ({
        rtype: "scene" as const,
        rid: item.rid,
        name: item.name,
      })),
    };
  }
  const lights = recipeLights(recipe);
  if (lights.length > 0) {
    return {
      pageId: recipe.pageId,
      event: recipe.event,
      action: recipe.action,
      targets: lights.map((item) => ({ rtype: "light" as const, rid: item.rid })),
    };
  }
  return {
    pageId: recipe.pageId,
    event: recipe.event,
    action: recipe.action,
    target: recipe.target,
  };
}

export function deviceRoundPage(page: SwitchPage): Record<string, unknown> {
  return {
    id: page.id,
    name: page.name,
    theme: normalizeRoundTheme(page.theme),
    face: normalizePageFace(page.face),
    group: page.group
      ? {
          rtype: page.group.rtype,
          rid: page.group.rid,
          groupedLightRid: page.group.groupedLightRid,
        }
      : null,
    dim: page.dim,
  };
}

/** A page as the pages PUT parsed it: `face` is left out when the request did not send one. */
export type ParsedRoundPage = Omit<SwitchPage, "face"> & { face?: PageFace };

/**
 * What the pages PUT saves: a page without `face` keeps its stored face (matched by id;
 * a new page is classic), and any Fill page makes the axis horizontal (rule 26).
 */
export function prepareRoundSave(input: {
  requestedAxis: PageSwipeAxis;
  pages: ParsedRoundPage[];
  existingPages: Pick<SwitchPage, "id" | "face">[];
}): { pageSwipeAxis: PageSwipeAxis; pages: SwitchPage[] } {
  const stored = new Map(input.existingPages.map((page) => [page.id, page.face]));
  const pages: SwitchPage[] = input.pages.map((page) => ({
    ...page,
    face: page.face ?? normalizePageFace(stored.get(page.id)),
  }));
  return { pageSwipeAxis: effectivePageSwipeAxis(input.requestedAxis, pages), pages };
}

function nextPageSeqFromIds(ids: string[], current: number): number {
  let maxN = current - 1;
  for (const id of ids) {
    const match = /^p([1-9][0-9]*)$/.exec(id);
    if (!match) continue;
    const n = Number(match[1]);
    if (n > maxN) maxN = n;
  }
  return maxN + 1;
}

/**
 * What replaceRoundConfig writes before group and dim are filled in: new pages get the
 * next `pN` id (their recipes follow), order and names are normalised, faces are known
 * values, and the axis is horizontal when any page is Fill (rule 26). A two-light page is
 * written as sides, and its two-light double tap names the left light first.
 */
export function planRoundWrite(input: {
  existingIds: Iterable<string>;
  pageSeq: number;
  pageSwipeAxis: PageSwipeAxis;
  pages: SwitchPage[];
  recipes: RoundRecipe[];
}): {
  pages: SwitchPage[];
  recipes: RoundRecipe[];
  pageSeq: number;
  pageSwipeAxis: PageSwipeAxis;
} {
  const existingIds = new Set(input.existingIds);
  let seq = nextPageSeqFromIds(
    [...existingIds, ...input.pages.map((page) => page.id)],
    input.pageSeq,
  );
  const idMap = new Map<string, string>();
  const pages: SwitchPage[] = [];
  for (const [index, page] of input.pages.entries()) {
    let id = page.id;
    if (!id || !existingIds.has(id)) {
      id = `p${seq}`;
      seq += 1;
      if (page.id) idMap.set(page.id, id);
    }
    idMap.set(id, id);
    pages.push({
      ...page,
      id,
      sortOrder: index,
      name: normalizePageName(page.name),
      face: normalizePageFace(page.face),
    });
  }
  const sides = recipesAsSides(
    input.recipes.map((recipe) => ({
      ...recipe,
      pageId: idMap.get(recipe.pageId) ?? recipe.pageId,
    })),
  );
  const recipes = sides.map((recipe) => {
    const lights = recipeLights(recipe);
    if (lights.length === 0) return recipe;
    const left = findRoundRecipe(sides, recipe.pageId, "left")?.target?.rid;
    return {
      ...recipe,
      targets: [...lights].sort((a, b) => Number(b.rid === left) - Number(a.rid === left)),
    };
  });
  return {
    pages,
    recipes,
    pageSeq: seq,
    pageSwipeAxis: effectivePageSwipeAxis(input.pageSwipeAxis, pages),
  };
}

/** The Round poll body (docs/device-api.md, Round payload) without `ota` and `pollSec`. */
export function deviceRoundConfig(input: {
  rev: number;
  pageSwipeAxis: PageSwipeAxis;
  screenTimeoutSec: number;
  pages: SwitchPage[];
  recipes: RoundRecipe[];
}): Record<string, unknown> {
  return {
    rev: input.rev,
    product: "round",
    pageSwipeAxis: effectivePageSwipeAxis(input.pageSwipeAxis, input.pages),
    screenTimeoutSec: input.screenTimeoutSec,
    pages: input.pages.map(deviceRoundPage),
    recipes: input.recipes.map(deviceRoundRecipe),
  };
}

export function defaultRoundPage(
  id: string,
  name: string,
  sortOrder: number,
  group: PageGroup | null = null,
): SwitchPage {
  return {
    id,
    name,
    sortOrder,
    theme: DEFAULT_ROUND_THEME,
    face: DEFAULT_PAGE_FACE,
    group,
    dim: null,
  };
}

export function isRoundEvent(value: unknown): value is RoundEvent {
  return ROUND_EVENTS.includes(value as RoundEvent);
}

export function isPageSwipeAxis(value: unknown): value is PageSwipeAxis {
  return value === "horizontal" || value === "vertical";
}

export function isScreenTimeoutSec(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    (value === 0 ||
      (value >= MIN_SCREEN_TIMEOUT_SEC && value <= MAX_SCREEN_TIMEOUT_SEC))
  );
}
