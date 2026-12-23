import { getSessionUser } from "@/lib/auth";
import { EDITING_WINDOW_MIN } from "@/lib/config-sync";
import { getSwitchByMac, markSwitchEditing, setRestartRequest, toSwitchPublic } from "@/lib/db";
import { ensureSchema } from "@/lib/ensure-schema";
import { isDbConfigured } from "@/lib/env";
import { databaseError, jsonError, jsonOk } from "@/lib/http";
import { restartCapable } from "@/lib/restart";
import { normalizeMac } from "@/lib/tokens";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ mac: string }> };

async function withSwitch(
  context: Context,
  run: (userId: string, sw: NonNullable<Awaited<ReturnType<typeof getSwitchByMac>>>) => Promise<Response | null>,
) {
  if (!isDbConfigured()) return jsonError(503, "database_not_configured");
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthorized");
  const mac = normalizeMac((await context.params).mac);
  if (!mac) return jsonError(400, "mac must be 12 hex digits");
  try {
    await ensureSchema();
    const sw = await getSwitchByMac(user.id, mac);
    if (!sw) return jsonError(404, "not_found");
    const refused = await run(user.id, sw);
    if (refused) return refused;
    const next = await getSwitchByMac(user.id, mac);
    return next ? jsonOk({ ok: true, ...toSwitchPublic(next) }) : jsonError(404, "not_found");
  } catch (err) {
    return databaseError(err);
  }
}

/** The switch restarts at its next poll, once (contract #125, docs/device-api.md, § `restart`). */
export async function POST(_req: Request, context: Context) {
  return withSwitch(context, async (userId, sw) => {
    if (!restartCapable(sw)) {
      return jsonError(409, "not_restart_capable", {
        details: "This switch can't restart from the console yet. Update its firmware first.",
      });
    }
    await setRestartRequest(userId, sw.id, true);
    // It checks in often for a while after the restart, so Switches shows it soon.
    await markSwitchEditing(sw.id, EDITING_WINDOW_MIN);
    return null;
  });
}

/** Cancels it, if the switch has not picked it up yet. */
export async function DELETE(_req: Request, context: Context) {
  return withSwitch(context, async (userId, sw) => {
    await setRestartRequest(userId, sw.id, false);
    return null;
  });
}
