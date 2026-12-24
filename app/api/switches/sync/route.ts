import { getSessionUser } from "@/lib/auth";
import { EDITING_WINDOW_MIN } from "@/lib/config-sync";
import { listSwitches, markSwitchesEditing, toSwitchPublic } from "@/lib/db";
import { ensureSchema } from "@/lib/ensure-schema";
import { isDbConfigured } from "@/lib/env";
import { databaseError, jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

/**
 * The Switches area calls this while it is open: every switch of the account polls
 * fast for the next few minutes, and the reply carries each switch's config status
 * (docs/archive/specs/config-sync.md §4.3, §4.6).
 */
export async function POST() {
  if (!isDbConfigured()) {
    return jsonError(503, "database_not_configured");
  }
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthorized");
  try {
    await ensureSchema();
    await markSwitchesEditing(user.id, EDITING_WINDOW_MIN);
    const switches = (await listSwitches(user.id)).map(toSwitchPublic);
    return jsonOk({
      switches: switches.map((item) => ({
        mac: item.mac,
        rev: item.rev,
        applied_rev: item.applied_rev,
        config_status: item.config_status,
        rev_changed_at: item.rev_changed_at,
        next_poll_at: item.next_poll_at,
        last_seen_at: item.last_seen_at,
        firmware: item.firmware,
        firmware_seen_at: item.firmware_seen_at,
        ota_offered_at: item.ota_offered_at,
        ota_error: item.ota_error,
        ota_error_at: item.ota_error_at,
        ota_error_version: item.ota_error_version,
        restart_capable: item.restart_capable,
        restart_requested_at: item.restart_requested_at,
        restarted_at: item.restarted_at,
        wifi_signal: item.wifi_signal,
        battery: item.battery,
      })),
    });
  } catch (err) {
    return databaseError(err);
  }
}
