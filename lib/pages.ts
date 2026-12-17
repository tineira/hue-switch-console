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
import type {
  DimSet,
  PageFace,
  PageGroup,
  PageSwipeAxis,
  Recipe,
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

export const ROUND_EVENTS: RoundEvent[] = ["short", "double_click"];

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

/**
 * Tap and double tap drive two different child lights, so the switch draws the split face
 * (docs/round-pages.md, rule 24). Same test as the Round firmware's `recipesTwoChildLights`
 * (recipes.h): both slots must exist, each a `light` target with toggle / on / off and a
 * rid, and the rids must differ (exact, case-sensitive compare). A missing double tap is
 * not split. The first recipe per event counts, as on the board.
 */
export function pageHasTwoLights(recipes: RoundRecipe[], pageId: string): boolean {
  const tap = findRoundRecipe(recipes, pageId, "short");
  const dbl = findRoundRecipe(recipes, pageId, "double_click");
  return isChildLightRecipe(tap) && isChildLightRecipe(dbl) && tap.target.rid !== dbl.target.rid;
}

/**
 * The face a Round draws for this page: a Fill page whose tap and double tap are two
 * different lights falls back to the classic split face (firmware 0.9.0 and later). The
 * stored and polled `face` stays `fill`; once the layout changes the page draws Fill again.
 */
export function drawnPageFace(
  page: Pick<SwitchPage, "id" | "face">,
  recipes: RoundRecipe[],
): PageFace {
  const face = normalizePageFace(page.face);
  return face === "fill" && pageHasTwoLights(recipes, page.id) ? "classic" : face;
}

/** Shown next to the face selector when `showsSplitFaceNote` holds. Names the version: 0.8.0 boards still draw Fill. */
export const SPLIT_FACE_NOTE =
  "This page controls two lights, so the switch shows the classic split face (Round 0.9.0 and later).";

/**
 * The dimmer sentence and, on a page that draws the split face, its note, shown under the face
 * selector of a Fill page. One sentence says where each face dims, so the two never read as
 * contradicting each other (TIN-1515 C1). Checked against hue-round-switch 0.11.0: the split face
 * is the classic face (`uiFillFace` is false), whose ring drag dims.
 */
export function fillDimNote(hasDimmer: boolean, split: boolean): string {
  if (!hasDimmer) {
    const none = "This page has no dimmer, so up and down does nothing.";
    return split ? `${none} ${SPLIT_FACE_NOTE}` : none;
  }
  return split
    ? `${SPLIT_FACE_NOTE} Up and down dims the page's dimmer on the Fill face; on the split face the ring dims.`
    : "Up and down dims the page's dimmer.";
}

/** The editor's "two lights, so classic split face" note: only a Fill page with that layout. */
export function showsSplitFaceNote(
  page: Pick<SwitchPage, "id" | "face">,
  recipes: RoundRecipe[],
): boolean {
  return normalizePageFace(page.face) === "fill" && pageHasTwoLights(recipes, page.id);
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
    const first = recipe.targets?.[0];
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
  const short = recipes.find((recipe) => recipe.event === "short");
  const dbl = recipes.find((recipe) => recipe.event === "double_click");
  return groupFromRecipe(short, snapshot) ?? groupFromRecipe(dbl, snapshot);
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

/**
 * Spec §8.2, in order: scene → group; any grouped_light of the page → group;
 * only child lights → those lights; else null. Tap=lamp + double=off group → group.
 * grouped_light counts as dimmable. lights mode: exclude only when `caps` is an
 * array that lacks `"dim"`. Missing `caps` (old snapshot) stays dimmable.
 */
export function computeDim(
  recipes: RoundRecipe[],
  groupedLightRid: string | null | undefined,
  snapshot?: TopologySnapshot | null,
): DimSet | null {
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
  const dimmable = rids.filter((rid) => lightHasDimCap(snapshot, rid));
  if (dimmable.length === 0) return null;
  return { mode: "lights", rids: dimmable };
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
      targets: recipe.targets.map((item) =>
        sceneListItem(snapshot, item.rid, item.name),
      ),
    };
  });
}

export function isRoundRecipeStale(
  recipe: RoundRecipe,
  snapshot: TopologySnapshot,
): boolean {
  if (recipe.action === "recall_scene") {
    return (recipe.targets ?? []).some((item) =>
      isTargetStale(snapshot, { rtype: "scene", rid: item.rid }),
    );
  }
  return recipe.target ? isTargetStale(snapshot, recipe.target) : true;
}

export function staleRoundCount(
  recipes: RoundRecipe[],
  snapshot: TopologySnapshot,
): number {
  let count = 0;
  for (const recipe of recipes) {
    if (recipe.action === "recall_scene") {
      count += (recipe.targets ?? []).filter((item) =>
        isTargetStale(snapshot, { rtype: "scene", rid: item.rid }),
      ).length;
    } else if (recipe.target && isTargetStale(snapshot, recipe.target)) {
      count += 1;
    }
  }
  return count;
}

export function clearStaleRoundRecipes(
  recipes: RoundRecipe[],
  snapshot: TopologySnapshot,
): RoundRecipe[] {
  const next: RoundRecipe[] = [];
  for (const recipe of recipes) {
    if (recipe.action === "recall_scene") {
      const targets = (recipe.targets ?? []).filter(
        (item) => !isTargetStale(snapshot, { rtype: "scene", rid: item.rid }),
      );
      if (targets.length === 0) continue;
      next.push({ ...recipe, targets });
      continue;
    }
    if (recipe.target && !isTargetStale(snapshot, recipe.target)) {
      next.push(recipe);
    }
  }
  return next;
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
  if (recipes.length > MAX_ROUND_PAGES * 2) {
    return "at most 12 recipes on a round display";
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
    if (recipe.event !== "short" && recipe.event !== "double_click") {
      return `event ${recipe.event} is not valid for a round page`;
    }
    const page = pageById.get(recipe.pageId);
    const group = page ? resolvePageGroup(snapshot, page.group) : null;
    if (!group) {
      return `page ${page?.name ?? recipe.pageId} needs a room or zone`;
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
  return null;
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
      targets: (recipe.targets ?? []).map((item) => ({
        rtype: "scene" as const,
        rid: item.rid,
        name: item.name,
      })),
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
 * values, and the axis is horizontal when any page is Fill (rule 26).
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
  const recipes = input.recipes.map((recipe) => ({
    ...recipe,
    pageId: idMap.get(recipe.pageId) ?? recipe.pageId,
  }));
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
  return value === "short" || value === "double_click";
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
