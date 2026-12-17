import { jsonError, jsonOk } from "@/lib/http";
import { isNetId } from "@/lib/wifi";
import { nextNetworkId } from "@/lib/wifi-db";
import { loadHomeView, runHomeOp } from "@/lib/wifi-flow";
import { parseSeals, readJson, withBridge } from "@/lib/wifi-http";

export const dynamic = "force-dynamic";

/** New blobs for network `id`: "re-enter the password", or a switch whose key became usable later. */
export async function PUT(req: Request, context: { params: Promise<{ bridgeid: string; item: string }> }) {
  const { item } = await context.params;
  return withBridge(context, async (userId, bridgeid) => {
    if (!isNetId(item)) return jsonError(404, "not_found");
    const body = await readJson(req);
    if (!body) return jsonError(400, "invalid_json");
    const seals = parseSeals(body.seals);
    if (!seals.ok) return jsonError(400, seals.error, { details: "seals" });
    const now = Date.now();
    const result = await runHomeOp(userId, bridgeid, { kind: "seals", id: item, seals: seals.seals }, now, nextNetworkId);
    if (!result.ok) return jsonError(result.status, result.error, result.switches ? { switches: result.switches } : undefined);
    return jsonOk({
      ...(await loadHomeView(userId, bridgeid, now)),
      skipped: result.skipped ?? [],
      // Switches left out because the new row would drop the credential they are on right now.
      in_use: result.inUse ?? [],
    });
  });
}
