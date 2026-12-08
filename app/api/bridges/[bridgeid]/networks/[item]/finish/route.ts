import { jsonError, jsonOk } from "@/lib/http";
import { isWifiRole } from "@/lib/wifi";
import { nextNetworkId } from "@/lib/wifi-db";
import { loadHomeView, runHomeOp } from "@/lib/wifi-flow";
import { withBridge } from "@/lib/wifi-http";

export const dynamic = "force-dynamic";

/** Finish: promote the role's prepared change now, naming the switches that have not moved. */
export async function POST(_req: Request, context: { params: Promise<{ bridgeid: string; item: string }> }) {
  const { item } = await context.params;
  return withBridge(context, async (userId, bridgeid) => {
    if (!isWifiRole(item)) return jsonError(404, "not_found");
    const now = Date.now();
    const result = await runHomeOp(userId, bridgeid, { kind: "finish", role: item }, now, nextNetworkId);
    if (!result.ok) return jsonError(result.status, result.error);
    return jsonOk({
      ...(await loadHomeView(userId, bridgeid, now)),
      promoted: result.promoted ?? [],
      not_moved: result.notMoved ?? [],
    });
  });
}
