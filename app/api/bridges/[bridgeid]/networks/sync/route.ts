import { EDITING_WINDOW_MIN } from "@/lib/config-sync";
import { jsonOk } from "@/lib/http";
import { markBridgeSwitchesEditing } from "@/lib/wifi-db";
import { loadHomeView } from "@/lib/wifi-flow";
import { withBridge } from "@/lib/wifi-http";

export const dynamic = "force-dynamic";

/**
 * The Wi-Fi networks page calls this every 30 s while visible: the Bridge's switches poll fast
 * for the next 15 min (the same editing window as /api/switches/sync).
 */
export async function POST(_req: Request, context: { params: Promise<{ bridgeid: string }> }) {
  return withBridge(context, async (userId, bridgeid) => {
    await markBridgeSwitchesEditing(userId, bridgeid, EDITING_WINDOW_MIN);
    return jsonOk(await loadHomeView(userId, bridgeid, Date.now()));
  });
}
