import { jsonError, jsonOk } from "@/lib/http";
import { isWifiRole, parseSsid } from "@/lib/wifi";
import { nextNetworkId } from "@/lib/wifi-db";
import { loadHomeView, runHomeOp } from "@/lib/wifi-flow";
import { parseSeals, readJson, withBridge } from "@/lib/wifi-http";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ bridgeid: string }> };

/** The home's networks and its switches (docs/device-api.md, § Home Wi-Fi networks). Never a blob. */
export async function GET(_req: Request, context: Context) {
  return withBridge(context, async (userId, bridgeid) => jsonOk(await loadHomeView(userId, bridgeid, Date.now())));
}

/** Create: add a role the home has none of, or prepare a change of the primary or secondary. */
export async function POST(req: Request, context: Context) {
  return withBridge(context, async (userId, bridgeid) => {
    const body = await readJson(req);
    if (!body) return jsonError(400, "invalid_json");
    if (!isWifiRole(body.role)) return jsonError(400, "validation_error", { details: "role" });
    const ssid = parseSsid(body.ssid);
    if (!ssid) return jsonError(400, "validation_error", { details: "ssid must be 1-32 bytes of UTF-8" });
    const seals = parseSeals(body.seals);
    if (!seals.ok) return jsonError(400, seals.error, { details: "seals" });
    const now = Date.now();
    const result = await runHomeOp(userId, bridgeid, { kind: "create", role: body.role, ssid, seals: seals.seals }, now, nextNetworkId);
    if (!result.ok) return jsonError(result.status, result.error, result.switches ? { switches: result.switches } : undefined);
    return jsonOk({ ...(await loadHomeView(userId, bridgeid, now)), skipped: result.skipped ?? [] });
  });
}
