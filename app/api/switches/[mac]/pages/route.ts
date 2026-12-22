import { getSessionUser } from "@/lib/auth";
import { EDITING_WINDOW_MIN } from "@/lib/config-sync";
import {
  getBridge,
  getSwitchByMac,
  isRoundSwitch,
  listPages,
  listRoundRecipes,
  markSwitchEditing,
  replaceRoundConfig,
  toSwitchPublic,
} from "@/lib/db";
import { ensureSchema } from "@/lib/ensure-schema";
import { isDbConfigured } from "@/lib/env";
import { databaseError, jsonError, jsonOk } from "@/lib/http";
import {
  parsePageSwipeAxis,
  parseRoundPages,
  parseRoundRecipes,
  parseScreenTimeoutSec,
  roundPageFaceError,
} from "@/lib/parse";
import {
  DEFAULT_SCREEN_TIMEOUT_SEC,
  prepareRoundSave,
  recipesAsSides,
  validateRoundConfig,
  withSceneNames,
} from "@/lib/pages";
import { snapshotFromJson } from "@/lib/recipes";
import { normalizeMac } from "@/lib/tokens";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  context: { params: Promise<{ mac: string }> },
) {
  if (!isDbConfigured()) {
    return jsonError(503, "database_not_configured");
  }
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthorized");
  try {
    await ensureSchema();
  } catch (err) {
    return databaseError(err);
  }
  const { mac: rawMac } = await context.params;
  const mac = normalizeMac(rawMac);
  if (!mac) return jsonError(400, "mac must be 12 hex digits");

  try {
    const sw = await getSwitchByMac(user.id, mac);
    if (!sw) return jsonError(404, "not_found");
    if (!isRoundSwitch(sw)) {
      return jsonError(400, "not_a_round_display");
    }
    const bridge = await getBridge(user.id, sw.bridgeid);
    const snapshot = snapshotFromJson(bridge?.snapshot);
    const pages = await listPages(sw.id);
    const recipes = recipesAsSides(await listRoundRecipes(sw.id));
    return jsonOk({
      ...toSwitchPublic(sw),
      pages,
      recipes: snapshot ? withSceneNames(recipes, snapshot) : recipes,
    });
  } catch (err) {
    return databaseError(err);
  }
}

export async function PUT(
  req: Request,
  context: { params: Promise<{ mac: string }> },
) {
  if (!isDbConfigured()) {
    return jsonError(503, "database_not_configured");
  }
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthorized");
  try {
    await ensureSchema();
  } catch (err) {
    return databaseError(err);
  }
  const { mac: rawMac } = await context.params;
  const mac = normalizeMac(rawMac);
  if (!mac) return jsonError(400, "mac must be 12 hex digits");

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError(400, "invalid_json");
  }
  if (!body || typeof body !== "object") {
    return jsonError(400, "invalid_payload");
  }
  const raw = body as Record<string, unknown>;
  const requestedAxis = parsePageSwipeAxis(raw.pageSwipeAxis) ?? "horizontal";
  const parsedTimeout = parseScreenTimeoutSec(raw.screenTimeoutSec);
  if (parsedTimeout === null) {
    return jsonError(400, "screenTimeoutSec must be 0 or 10–600");
  }
  const screenTimeoutSec = parsedTimeout ?? DEFAULT_SCREEN_TIMEOUT_SEC;
  const faceError = roundPageFaceError(raw.pages);
  if (faceError) return jsonError(400, "validation_error", { details: faceError });
  const parsedPages = parseRoundPages(raw.pages);
  // The old two-light pair (an editor tab from before left and right) is fine too:
  // replaceRoundConfig stores it as sides.
  const recipes = parseRoundRecipes(raw.recipes);
  if (!parsedPages || !recipes) {
    return jsonError(400, "pages[] and recipes[] are required");
  }

  try {
    const sw = await getSwitchByMac(user.id, mac);
    if (!sw) return jsonError(404, "not_found");
    if (!isRoundSwitch(sw)) {
      return jsonError(400, "not_a_round_display");
    }
    const bridge = await getBridge(user.id, sw.bridgeid);
    const snapshot = snapshotFromJson(bridge?.snapshot);
    if (!snapshot) {
      return jsonError(400, "no topology snapshot for this bridge");
    }
    // A page without face keeps its stored one; a Fill page makes the swipe horizontal.
    const { pages, pageSwipeAxis } = prepareRoundSave({
      requestedAxis,
      pages: parsedPages,
      existingPages: await listPages(sw.id),
    });
    const invalid = validateRoundConfig(pages, recipes, snapshot);
    if (invalid) return jsonError(400, "validation_error", { details: invalid });

    await markSwitchEditing(sw.id, EDITING_WINDOW_MIN);
    const saved = await replaceRoundConfig(sw, {
      pageSwipeAxis,
      screenTimeoutSec,
      pages,
      recipes,
      snapshot,
    });
    return jsonOk({
      ok: true,
      mac,
      rev: saved.rev,
      product: "round",
      pageSwipeAxis: saved.pageSwipeAxis,
      screenTimeoutSec: saved.screenTimeoutSec,
      pages: saved.pages,
      recipes: saved.recipes,
    });
  } catch (err) {
    return databaseError(err);
  }
}
