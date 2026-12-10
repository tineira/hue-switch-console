import { getSessionUser } from "@/lib/auth";
import { BRIDGE_LABEL_MAX } from "@/lib/bridge-label";
import { getBridge, removeBridge, updateBridgeLabel } from "@/lib/db";
import { isDbConfigured } from "@/lib/env";
import { databaseError, jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  context: { params: Promise<{ bridgeid: string }> },
) {
  if (!isDbConfigured()) {
    return jsonError(503, "database_not_configured");
  }
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthorized");
  const { bridgeid } = await context.params;
  try {
    const row = await getBridge(user.id, bridgeid);
    if (!row) return jsonError(404, "not_found");
    return jsonOk({
      bridgeid: row.bridgeid,
      bridge_ip: row.bridge_ip,
      label: row.label,
      updated_at: row.updated_at,
      snapshot: row.snapshot,
    });
  } catch (err) {
    return databaseError(err);
  }
}

/**
 * Sets the Bridge's display name for this account: `{ label: string | null }`, trimmed,
 * at most BRIDGE_LABEL_MAX characters; empty or null clears it. Console only (TIN-1581).
 */
export async function PATCH(
  req: Request,
  context: { params: Promise<{ bridgeid: string }> },
) {
  if (!isDbConfigured()) {
    return jsonError(503, "database_not_configured");
  }
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthorized");
  const { bridgeid } = await context.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError(400, "invalid_json");
  }
  if (!body || typeof body !== "object" || !("label" in body)) {
    return jsonError(400, "label is required");
  }
  const raw = (body as { label: unknown }).label;
  let label: string | null = null;
  if (raw !== null) {
    if (typeof raw !== "string") {
      return jsonError(400, "label must be a string or null");
    }
    const trimmed = raw.trim();
    if (trimmed.length > BRIDGE_LABEL_MAX) {
      return jsonError(400, `label must be at most ${BRIDGE_LABEL_MAX} characters`);
    }
    label = trimmed.length ? trimmed : null;
  }

  try {
    const row = await updateBridgeLabel(user.id, bridgeid, label);
    if (!row) return jsonError(404, "not_found");
    return jsonOk({ bridgeid: row.bridgeid, label: row.label });
  } catch (err) {
    return databaseError(err);
  }
}

/** Removes a Bridge that no switch of the account is on; `409 bridge_has_switches` otherwise. */
export async function DELETE(
  _req: Request,
  context: { params: Promise<{ bridgeid: string }> },
) {
  if (!isDbConfigured()) {
    return jsonError(503, "database_not_configured");
  }
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthorized");
  const { bridgeid } = await context.params;
  try {
    const result = await removeBridge(user.id, bridgeid);
    if (result === "not_found") return jsonError(404, "not_found");
    if (result === "has_switches") return jsonError(409, "bridge_has_switches");
    return jsonOk({ removed: true });
  } catch (err) {
    return databaseError(err);
  }
}
