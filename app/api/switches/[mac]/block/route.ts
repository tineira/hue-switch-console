import { jsonError, jsonOk } from "@/lib/http";
import { blockSwitch } from "@/lib/wifi-flow";
import { withMac } from "@/lib/wifi-http";

export const dynamic = "force-dynamic";

/**
 * Block: revokes every device key recorded for the switch's conflict or pending key, keeps its
 * recipes, pages, label and networks, and names every switch on those keys.
 */
export async function POST(_req: Request, context: { params: Promise<{ mac: string }> }) {
  return withMac(context, async (userId, mac) => {
    const result = await blockSwitch(userId, mac, Date.now());
    if (!result.ok) return jsonError(result.error === "not_found" ? 404 : 409, result.error);
    return jsonOk({ blocked: true, revoked_key_ids: result.revokedKeyIds, switches: result.switches });
  });
}
