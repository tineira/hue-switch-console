import { getSwitchByMac } from "@/lib/db";
import { jsonError, jsonOk } from "@/lib/http";
import { parseRange } from "@/lib/switch-reports";
import { loadReports } from "@/lib/switch-reports-db";
import { withMac } from "@/lib/wifi-http";

export const dynamic = "force-dynamic";

/** One switch's check-ins over a time range (docs/device-api.md, "Check-in history"). */
export async function GET(req: Request, context: { params: Promise<{ mac: string }> }) {
  const now = Date.now();
  const range = parseRange(new URL(req.url).searchParams, now);
  return withMac(context, async (userId, mac) => {
    if (!range) return jsonError(400, "validation_error");
    const sw = await getSwitchByMac(userId, mac);
    if (!sw) return jsonError(404, "not_found");
    return jsonOk(await loadReports(sw.id, mac, range.from, range.to, now));
  });
}
