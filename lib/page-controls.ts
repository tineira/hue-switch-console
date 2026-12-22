// A Round page's Controls choice in the page editor: the whole screen (Tap, Double tap), or left
// and right (one light on each side, docs/round-pages.md §8.3 and §9.3). Pure: the editor calls
// these and keeps the result as its draft.

import { describeTarget, summarizeGesture, type GestureAction } from "@/lib/gestures";
import {
  ROUND_SIDES_MIN_FIRMWARE,
  findRoundRecipe,
  pageHasSides,
  recipeLights,
  recipeScenes,
  recipesAsSides,
} from "@/lib/pages";
import type {
  DimSet,
  LightListItem,
  PageFace,
  PageGroup,
  RecipeShape,
  RoundEvent,
  RoundRecipe,
  TopologySnapshot,
} from "@/lib/types";

export type PageControls = "whole" | "sides";
export type PageSide = "left" | "right";

export const CONTROLS_OPTIONS: { value: PageControls; label: string }[] = [
  { value: "whole", label: "Whole screen" },
  { value: "sides", label: "Left and right" },
];

const GESTURE_LABELS: Record<RoundEvent, string> = {
  short: "Tap",
  double_click: "Double tap",
  left: "Left",
  right: "Right",
};

/** The name a Round gesture has everywhere in the console. */
export function roundGestureLabel(event: RoundEvent): string {
  return GESTURE_LABELS[event];
}

export function pageControls(recipes: RoundRecipe[], pageId: string): PageControls {
  return pageHasSides(recipes, pageId) ? "sides" : "whole";
}

/** Why a room or zone cannot have left and right; null when it has the two lights they need. */
export function sidesBlockedReason(groupName: string, lightCount: number): string | null {
  if (lightCount >= 2) return null;
  return `${groupName} has ${lightCount === 1 ? "one light" : "no lights"}. Left and right needs two.`;
}

export const SIDES_FIRMWARE_NOTE = `Needs firmware ${ROUND_SIDES_MIN_FIRMWARE} or later; on older switches, one tap is the left light and two taps the right.`;

/**
 * The line under the Controls choice. The firmware sentence is there only for a switch it applies
 * to: one whose reported firmware is older or not known (`shape` is `old`).
 */
export function controlsNote(input: {
  controls: PageControls;
  blocked: string | null;
  shape: RecipeShape;
}): string {
  if (input.blocked) return input.blocked;
  if (input.controls === "whole") return "A tap anywhere does the same thing.";
  const each = "Each side of the screen controls one light.";
  return input.shape === "old" ? `${each} ${SIDES_FIRMWARE_NOTE}` : each;
}

export const TO_SIDES_NOTICE =
  "Check the light on each side. Double tap does nothing until you change it.";
export const SWAP_NOTICE = "The two sides were swapped.";

export function toWholeNotice(groupName: string): string {
  return `Tap now toggles all of ${groupName}, and double tap does nothing.`;
}

export function sceneScopeNote(groupName: string): string {
  return `Scenes change all of ${groupName}, not only these two lights.`;
}

const SIDES_DOUBLE_TAP_NOTES: Partial<Record<GestureAction, string>> = {
  none: "Taps act at once, because the switch does not wait for a second tap.",
  toggle: "If either light is on, both turn off. If both are off, both turn on.",
  on: "Each light returns to its last level.",
  off: "Double tap either side. Both lights turn off.",
};

/**
 * What the double tap card says under its choices on a page with left and right. A switch on
 * the old shape runs its two taps as the right light and never gets this double tap
 * (docs/round-pages.md §8.3), so the card says that instead, once an action is set.
 */
export function sidesDoubleTapNote(action: GestureAction, shape: RecipeShape): string | null {
  if (shape === "new") return SIDES_DOUBLE_TAP_NOTES[action] ?? null;
  if (action === "none") return null;
  return action === "scenes"
    ? `This switch does not use this double tap until it has Round firmware ${ROUND_SIDES_MIN_FIRMWARE} or later.`
    : `This switch does not use the double tap for both lights until it has Round firmware ${ROUND_SIDES_MIN_FIRMWARE} or later.`;
}

/** The line under the scene chips of that card: the same, then what scenes change. */
export function sidesSceneNote(groupName: string, shape: RecipeShape): string {
  const unused = sidesDoubleTapNote("scenes", shape);
  return unused ? `${unused} ${sceneScopeNote(groupName)}` : sceneScopeNote(groupName);
}

export const PAIR_TO_SIDES_NOTICE =
  "Tap and double tap were two different lights, so this page is now Left and right: each side toggles one light, and double tap does nothing.";

/**
 * A whole-screen page whose tap and double tap became two different lights is what a save
 * stores as left and right (`recipesAsSides`). The editor shows that at once: the page's recipes
 * as sides, or null when the page is not such a pair.
 */
export function twoLightPairAsSides(recipes: RoundRecipe[], pageId: string): RoundRecipe[] | null {
  if (pageHasSides(recipes, pageId)) return null;
  const mine = recipesAsSides(recipes.filter((recipe) => recipe.pageId === pageId));
  if (!pageHasSides(mine, pageId)) return null;
  return replacePage(recipes, pageId, mine);
}

function sideRecipe(pageId: string, side: PageSide, rid: string): RoundRecipe {
  return { pageId, event: side, action: "toggle", target: { rtype: "light", rid } };
}

function sideRid(recipes: RoundRecipe[], pageId: string, side: PageSide): string | null {
  return findRoundRecipe(recipes, pageId, side)?.target?.rid ?? null;
}

function replacePage(recipes: RoundRecipe[], pageId: string, next: RoundRecipe[]): RoundRecipe[] {
  return [...recipes.filter((recipe) => recipe.pageId !== pageId), ...next];
}

/** The page's two lights, left first, as a two-light double tap names them. */
function bothLights(recipes: RoundRecipe[], pageId: string): LightListItem[] {
  return (["left", "right"] as const).flatMap((side) => {
    const rid = sideRid(recipes, pageId, side);
    return rid ? [{ rtype: "light" as const, rid }] : [];
  });
}

/**
 * Whole screen → left and right: the first two lights of the room or zone, and nothing on the
 * double tap. Null when the group has fewer than two lights, or the page has sides already.
 */
export function changeToSides(
  recipes: RoundRecipe[],
  pageId: string,
  lightIds: string[],
): RoundRecipe[] | null {
  if (pageHasSides(recipes, pageId) || lightIds.length < 2 || lightIds[0] === lightIds[1]) {
    return null;
  }
  return replacePage(recipes, pageId, [
    sideRecipe(pageId, "left", lightIds[0]),
    sideRecipe(pageId, "right", lightIds[1]),
  ]);
}

/**
 * Left and right → whole screen: a tap toggles the whole room or zone, and nothing on the double
 * tap. Null when the page has no sides.
 */
export function changeToWholeScreen(
  recipes: RoundRecipe[],
  pageId: string,
  group: PageGroup,
): RoundRecipe[] | null {
  if (!pageHasSides(recipes, pageId)) return null;
  return replacePage(recipes, pageId, [
    {
      pageId,
      event: "short",
      action: "toggle",
      target: { rtype: "grouped_light", rid: group.groupedLightRid },
    },
  ]);
}

/**
 * Puts a light on one side. A light that is on the other side swaps the two, so a page never has
 * the same light twice. A two-light double tap follows the page's lights.
 */
export function pickSideLight(
  recipes: RoundRecipe[],
  pageId: string,
  side: PageSide,
  rid: string,
): { recipes: RoundRecipe[]; swapped: boolean } {
  const other: PageSide = side === "left" ? "right" : "left";
  const mine = sideRid(recipes, pageId, side);
  if (mine === rid) return { recipes, swapped: false };
  const swapped = sideRid(recipes, pageId, other) === rid;
  // Nothing to give the other side in exchange: the page would lose it.
  if (swapped && !mine) return { recipes, swapped: false };
  const next = recipes.flatMap((recipe) => {
    if (recipe.pageId !== pageId) return [recipe];
    if (recipe.event === side) return [];
    if (recipe.event === other && swapped && mine) return [sideRecipe(pageId, other, mine)];
    return [recipe];
  });
  next.push(sideRecipe(pageId, side, rid));
  const lights = bothLights(next, pageId);
  return {
    swapped,
    recipes: next.map((recipe) =>
      recipe.pageId === pageId && recipe.event === "double_click" && recipe.action !== "recall_scene"
        ? { pageId, event: "double_click", action: recipe.action, targets: lights }
        : recipe,
    ),
  };
}

/** The double tap of a page with left and right: nothing, both lights, or scenes of the group. */
export function setSidesDoubleTap(
  recipes: RoundRecipe[],
  pageId: string,
  action: GestureAction,
): RoundRecipe[] {
  const current = findRoundRecipe(recipes, pageId, "double_click");
  const without = recipes.filter(
    (recipe) => !(recipe.pageId === pageId && recipe.event === "double_click"),
  );
  if (action === "scenes") {
    return [
      ...without,
      { pageId, event: "double_click", action: "recall_scene", targets: recipeScenes(current) },
    ];
  }
  if (action === "toggle" || action === "on" || action === "off") {
    return [
      ...without,
      { pageId, event: "double_click", action, targets: bothLights(recipes, pageId) },
    ];
  }
  return without;
}

function recipeAction(recipe: RoundRecipe | undefined): GestureAction {
  if (!recipe) return "none";
  return recipe.action === "recall_scene" ? "scenes" : recipe.action;
}

/** "Toggles Floor lamp", the header of a Left or Right card. */
export function sideSummary(recipe: RoundRecipe | undefined, snapshot: TopologySnapshot): string {
  if (!recipe?.target) return "No light picked";
  return summarizeGesture("toggle", recipe.target, [], snapshot, "");
}

/** "Turns off Floor lamp and Desk lamp", "Cycles Relax → Read" or "Does nothing". */
export function sidesDoubleTapSummary(
  recipe: RoundRecipe | undefined,
  snapshot: TopologySnapshot,
): string {
  const action = recipeAction(recipe);
  const [first, ...rest] = recipeLights(recipe);
  if (!first) {
    return summarizeGesture(action, recipe?.target, recipeScenes(recipe), snapshot, "Does nothing");
  }
  return [
    summarizeGesture(action, first, [], snapshot, ""),
    ...rest.map((light) => describeTarget(light, snapshot)),
  ].join(" and ");
}

/**
 * The last row of a page with left and right. `face` is the face the switch draws: on Fill each
 * side's drag dims its own light, on Classic the ring dims both. A light that cannot dim is not
 * in `dim`, and is left out.
 */
export function sidesDimRow(input: {
  face: PageFace;
  dim: DimSet | null;
  recipes: RoundRecipe[];
  pageId: string;
  snapshot: TopologySnapshot;
}): { label: string; text: string } {
  const { face, dim, recipes, pageId, snapshot } = input;
  const label = face === "fill" ? "Drag" : "Ring";
  const rids = dim?.mode === "lights" ? dim.rids : [];
  const sides = (["left", "right"] as const).flatMap((side) => {
    const rid = sideRid(recipes, pageId, side);
    return rid && rids.includes(rid)
      ? [{ side, name: describeTarget({ rtype: "light", rid }, snapshot) }]
      : [];
  });
  if (sides.length === 0) return { label, text: "Unused" };
  if (face === "fill") {
    const text = sides.map(({ side, name }) => `${side} side dims ${name}`).join(", ");
    return { label, text: text.charAt(0).toUpperCase() + text.slice(1) };
  }
  const names = sides.map(({ name }) => name);
  return {
    label,
    text: names.length === 2 ? `Dims ${names.join(" and ")} together` : `Dims ${names[0]}`,
  };
}
