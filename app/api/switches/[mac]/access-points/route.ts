import { jsonError, jsonOk } from "@/lib/http";
import { deleteOldAps, loadApDetails } from "@/lib/wifi-ap-db";
import { logWifiError } from "@/lib/wifi-db";
import { withMac } from "@/lib/wifi-http";

export const dynamic = "force-dynamic";

/** The access point the switch is on, and its time and signal on each one per period. */
export async function GET(_req: Request, context: { params: Promise<{ mac: string }> }) {
  return withMac(context, async (userId, mac) => {
    const now = Date.now();
    const details = await loadApDetails(userId, mac, now);
    if (!details) return jsonError(404, "not_found");
    // Also here, for when no switch reports anymore. Its failure is not this request's.
    try {
      await deleteOldAps(now);
    } catch (err) {
      logWifiError(err);
    }
    return jsonOk(details);
  });
}
