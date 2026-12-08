import { jsonError, jsonOk } from "@/lib/http";
import { isWifiPk } from "@/lib/wifi";
import { pinWifiKey } from "@/lib/wifi-flow";
import { readJson, withMac } from "@/lib/wifi-http";

export const dynamic = "force-dynamic";

/**
 * Setup pins the key it read over USB (HUEPUB): the switch's confirmed key. Works before the
 * switch has registered and ends a conflict. Only `link: true` (sent by Link to console) also
 * ends a Block. Recorded in wifi_key_events in the same transaction.
 */
export async function PUT(req: Request, context: { params: Promise<{ mac: string }> }) {
  return withMac(context, async (userId, mac) => {
    const body = await readJson(req);
    if (!body) return jsonError(400, "invalid_json");
    if (!isWifiPk(body.wifi_pk)) return jsonError(400, "wifi_pk must be 43 base64url characters");
    await pinWifiKey(userId, mac, body.wifi_pk, body.link === true);
    return jsonOk({ ok: true, mac, status: "confirmed" });
  });
}
