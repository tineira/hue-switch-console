import { jsonError, jsonOk } from "@/lib/http";
import { dismissWifiConflict } from "@/lib/wifi-flow";
import { withMac } from "@/lib/wifi-http";

export const dynamic = "force-dynamic";

/** Dismiss a firmware-version or missing-`net` conflict on a confirmed key (exit d). */
export async function POST(_req: Request, context: { params: Promise<{ mac: string }> }) {
  return withMac(context, async (userId, mac) => {
    const result = await dismissWifiConflict(userId, mac);
    if (result === "not_found") return jsonError(404, "not_found");
    if (result === "not_dismissable") return jsonError(409, "not_dismissable");
    return jsonOk({ ok: true, mac });
  });
}
