import { jsonError, jsonOk } from "@/lib/http";
import { isWifiRole } from "@/lib/wifi";
import { nextNetworkId } from "@/lib/wifi-db";
import { loadHomeView, runHomeOp } from "@/lib/wifi-flow";
import { withBridge } from "@/lib/wifi-http";

export const dynamic = "force-dynamic";

/** Cancel the prepared change of a role: only while no switch has reported `wifi` on it. */
export async function DELETE(_req: Request, context: { params: Promise<{ bridgeid: string; item: string }> }) {
  const { item } = await context.params;
  return withBridge(context, async (userId, bridgeid) => {
    if (!isWifiRole(item)) return jsonError(404, "not_found");
    const now = Date.now();
    const result = await runHomeOp(userId, bridgeid, { kind: "cancel", role: item }, now, nextNetworkId);
    if (!result.ok) return jsonError(result.status, result.error);
    return jsonOk(await loadHomeView(userId, bridgeid, now));
  });
}
