import { jsonError, jsonOk } from "@/lib/http";
import { AP_NAME_MAX, isApId, parseApName } from "@/lib/wifi-ap";
import { setApName } from "@/lib/wifi-ap-db";
import { readJson, withBridge } from "@/lib/wifi-http";

export const dynamic = "force-dynamic";

/** Names an access point for every switch of the home; null or an empty name clears it. */
export async function PUT(req: Request, context: { params: Promise<{ bridgeid: string; ap: string }> }) {
  const { ap } = await context.params;
  return withBridge(context, async (userId, bridgeid) => {
    if (!isApId(ap)) return jsonError(404, "not_found");
    const body = await readJson(req);
    if (!body) return jsonError(400, "invalid_json");
    const parsed = parseApName(body.name);
    if (!parsed.ok) {
      return jsonError(400, "validation_error", { details: `name must be text of at most ${AP_NAME_MAX} characters, or null` });
    }
    if (!(await setApName(userId, bridgeid, ap, parsed.name))) return jsonError(404, "not_found");
    return jsonOk({ ap, name: parsed.name });
  });
}
