// Request plumbing for the home Wi-Fi routes (session cookie). Scope: the signed-in user, and a
// Bridge or a switch MAC of theirs.

import { getSessionUser } from "@/lib/auth";
import { isDbConfigured } from "@/lib/env";
import { ensureSchema } from "@/lib/ensure-schema";
import { jsonError } from "@/lib/http";
import { normalizeMac } from "@/lib/tokens";
import { isSealed, isWifiPk } from "@/lib/wifi";
import { bridgeExists, wifiDatabaseError } from "@/lib/wifi-db";
import type { SealInput } from "@/lib/wifi-flow";

export async function withBridge(
  context: { params: Promise<{ bridgeid: string }> },
  run: (userId: string, bridgeid: string) => Promise<Response>,
): Promise<Response> {
  if (!isDbConfigured()) return jsonError(503, "database_not_configured");
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthorized");
  const { bridgeid: raw } = await context.params;
  try {
    let bridgeid: string;
    try {
      bridgeid = decodeURIComponent(raw).trim();
    } catch {
      return jsonError(404, "not_found");
    }
    if (!bridgeid) return jsonError(404, "not_found");
    await ensureSchema();
    if (!(await bridgeExists(user.id, bridgeid))) return jsonError(404, "not_found");
    return await run(user.id, bridgeid);
  } catch (err) {
    return wifiDatabaseError(err);
  }
}

export async function withMac(
  context: { params: Promise<{ mac: string }> },
  run: (userId: string, mac: string) => Promise<Response>,
): Promise<Response> {
  if (!isDbConfigured()) return jsonError(503, "database_not_configured");
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthorized");
  const { mac: raw } = await context.params;
  const mac = normalizeMac(raw);
  if (!mac) return jsonError(400, "mac must be 12 hex digits");
  try {
    await ensureSchema();
    return await run(user.id, mac);
  } catch (err) {
    return wifiDatabaseError(err);
  }
}

export async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await req.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** `seals`: `{ "<mac>": { "wifi_pk", "sealed" } }`, at least one. */
export function parseSeals(raw: unknown): { ok: true; seals: SealInput[] } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "validation_error" };
  const seals: SealInput[] = [];
  for (const [rawMac, value] of Object.entries(raw as Record<string, unknown>)) {
    const mac = normalizeMac(rawMac);
    if (!mac || !value || typeof value !== "object") return { ok: false, error: "validation_error" };
    const v = value as Record<string, unknown>;
    if (!isWifiPk(v.wifi_pk)) return { ok: false, error: "validation_error" };
    if (!isSealed(v.sealed)) return { ok: false, error: "invalid_sealed" };
    seals.push({ mac, wifiPk: v.wifi_pk, sealed: v.sealed });
  }
  if (seals.length === 0) return { ok: false, error: "validation_error" };
  return { ok: true, seals };
}
