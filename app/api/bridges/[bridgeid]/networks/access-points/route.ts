import { jsonOk } from "@/lib/http";
import { deleteOldReports } from "@/lib/switch-reports-db";
import { deleteOldAps, loadApHistory } from "@/lib/wifi-ap-db";
import { logWifiError } from "@/lib/wifi-db";
import { withBridge } from "@/lib/wifi-http";

export const dynamic = "force-dynamic";

/** 30 days of hourly access points, signal and transmit power of every switch of the home. */
export async function GET(_req: Request, context: { params: Promise<{ bridgeid: string }> }) {
  return withBridge(context, async (userId, bridgeid) => {
    const now = Date.now();
    const history = await loadApHistory(userId, bridgeid, now);
    // Also here, for when no switch reports anymore. Its failure is not this request's.
    try {
      await deleteOldAps(now);
      await deleteOldReports(now);
    } catch (err) {
      logWifiError(err);
    }
    return jsonOk(history);
  });
}
