import { jsonError, jsonOk } from "@/lib/http";
import { isWifiRole, parseSsid } from "@/lib/wifi";
import { nextNetworkId } from "@/lib/wifi-db";
import { loadHomeView, runHomeOp } from "@/lib/wifi-flow";
import { parseSeals, readJson, withBridge } from "@/lib/wifi-http";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ bridgeid: string; item: string }> };

/** Replace the backup. A primary or secondary changes through a prepared change instead. */
export async function PUT(req: Request, context: Context) {
  const { item } = await context.params;
  return withBridge(context, async (userId, bridgeid) => {
    if (item === "primary" || item === "secondary") return jsonError(409, "use_change");
    if (item !== "backup") return jsonError(404, "not_found");
    const body = await readJson(req);
    if (!body) return jsonError(400, "invalid_json");
    const ssid = parseSsid(body.ssid);
    if (!ssid) return jsonError(400, "validation_error", { details: "ssid must be 1-32 bytes of UTF-8" });
    const seals = parseSeals(body.seals);
    if (!seals.ok) return jsonError(400, seals.error, { details: "seals" });
    const now = Date.now();
    const result = await runHomeOp(userId, bridgeid, { kind: "replace", ssid, seals: seals.seals }, now, nextNetworkId);
    if (!result.ok) return jsonError(result.status, result.error, result.switches ? { switches: result.switches } : undefined);
    return jsonOk({ ...(await loadHomeView(userId, bridgeid, now)), skipped: result.skipped ?? [] });
  });
}

/** Remove the secondary or the backup from every switch. */
export async function DELETE(_req: Request, context: Context) {
  const { item } = await context.params;
  return withBridge(context, async (userId, bridgeid) => {
    if (!isWifiRole(item)) return jsonError(404, "not_found");
    const now = Date.now();
    const result = await runHomeOp(userId, bridgeid, { kind: "remove", role: item }, now, nextNetworkId);
    if (!result.ok) return jsonError(result.status, result.error, result.switches ? { switches: result.switches } : undefined);
    return jsonOk(await loadHomeView(userId, bridgeid, now));
  });
}
