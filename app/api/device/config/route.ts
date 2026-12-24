import { NextResponse } from "next/server";
import { parseBattery } from "@/lib/battery";
import { parseReportedRev, pollSecFor } from "@/lib/config-sync";
import {
  bumpSwitchRevPast,
  getBridge,
  getSwitchByMac,
  incrementSwitchRev,
  isRoundSwitch,
  listPages,
  listRoundRecipes,
  listSimpleChannels,
  persistPageGroupAndDim,
  recordConfigPoll,
  syncRecipeShape,
} from "@/lib/db";
import { authenticateDevice } from "@/lib/device-auth";
import { ensureSchema } from "@/lib/ensure-schema";
import { isDbConfigured } from "@/lib/env";
import { currentAppImage } from "@/lib/firmware";
import { databaseError, jsonError } from "@/lib/http";
import { otaCapable, parseOtaError, parseReportedFirmware, wifiDowngradeBlocked } from "@/lib/ota";
import {
  computeDim,
  deviceRoundConfig,
  inferPageGroup,
  recipeShapeFor,
  recipesForShape,
  resolvePageGroup,
  withSceneNames,
} from "@/lib/pages";
import { snapshotFromJson } from "@/lib/recipes";
import {
  deriveSimpleRecipes,
  deviceSimpleChannel,
  deviceSimpleRecipe,
  supportsChannelTypes,
  withSnapshotNames,
} from "@/lib/simple-channels";
import { restartFirmware } from "@/lib/restart";
import { recordReport } from "@/lib/switch-reports-db";
import { normalizeMac } from "@/lib/tokens";
import { parseApReport, parseBoot } from "@/lib/wifi-ap";
import { recordApReport, recordTxPower } from "@/lib/wifi-ap-db";
import { firmwareSupportsWifi, parseNetError, parseNetParam, parseWifiParam } from "@/lib/wifi";
import { getWifiSwitch, logWifiError, wifiDatabaseError } from "@/lib/wifi-db";
import { parseWifiReport } from "@/lib/wifi-signal";
import { wifiOnPoll } from "@/lib/wifi-flow";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!isDbConfigured()) {
    return jsonError(503, "database_not_configured");
  }

  try {
    await ensureSchema();
  } catch (err) {
    return databaseError(err);
  }

  let device;
  try {
    device = await authenticateDevice(req);
  } catch (err) {
    return databaseError(err);
  }
  if (!device) return jsonError(401, "unauthorized");
  if (device.suspended) return jsonError(403, "account_suspended");

  const url = new URL(req.url);
  const mac = normalizeMac(url.searchParams.get("mac") ?? "");
  if (!mac) return jsonError(400, "mac query parameter is required");
  // Optional: the revision in the switch's NVS (docs/archive/specs/config-sync.md §2.1).
  const reported = parseReportedRev(url.searchParams.get("rev"));
  // Optional: the running firmware and the last OTA failure (docs/archive/specs/ota.md §2.1).
  const reportedFirmware = parseReportedFirmware(url.searchParams.get("firmware"));
  const otaError = parseOtaError(url.searchParams.get("ota_error"));
  // Optional: the home Wi-Fi list (docs/device-api.md, § Home Wi-Fi networks, "Poll").
  // A `net` that is present but invalid (10+ digits, not a number) is ignored: never stored, no
  // `networks`, and no conflict (a present `net` is not the old-firmware signal).
  const { net, present: netPresent } = parseNetParam(url.searchParams.get("net"));
  const wifiInUse = parseWifiParam(url.searchParams.get("wifi"));
  const netError = parseNetError(url.searchParams.get("net_error"));
  // Optional: signal, drops, last drop reason and up time (docs/device-api.md, "Wi-Fi report").
  const wifiReport = parseWifiReport(url.searchParams);
  // Optional: the time on each access point (docs/device-api.md, "Access points").
  const apReport = parseApReport(url.searchParams);
  // Optional: the battery level (docs/device-api.md, "Battery"). None clears the stored one.
  const battery = parseBattery(url.searchParams);

  try {
    const stored = await getSwitchByMac(device.userId, mac);
    if (!stored) return jsonError(404, "not_found");
    // A Blocked switch gets 401 from every key until Setup's Link to console.
    const wifi = await getWifiSwitch(device.userId, mac);
    if (wifi?.key.blockedAt) return jsonError(401, "unauthorized");
    // What the switch runs now decides what it can be served.
    const sw = reportedFirmware ? { ...stored, firmware: reportedFirmware } : stored;

    // A switch holding a higher revision than ours keeps its NVS and ignores us.
    // When we have a config for it, move past that revision so ours wins (§4.4).
    const serve = async (rev: number, hasConfig: boolean) =>
      reported !== null && reported > rev && hasConfig
        ? bumpSwitchRevPast(sw.id, reported)
        : rev;

    let rev: number;
    let hasConfig: boolean;
    let body: Record<string, unknown>;
    if (isRoundSwitch(sw)) {
      // Before the pages and recipes are read, and before `rev` is compared: a new firmware
      // version can change how two-light pages are written, and then `rev` goes up.
      const shape = recipeShapeFor(sw.firmware);
      const current = await syncRecipeShape(sw, shape);
      const bridge = await getBridge(device.userId, sw.bridgeid);
      const snapshot = snapshotFromJson(bridge?.snapshot);
      const pages = await listPages(sw.id);
      const rawRecipes = await listRoundRecipes(sw.id);
      const recipes = snapshot ? withSceneNames(rawRecipes, snapshot) : rawRecipes;
      const persisted = await persistPageGroupAndDim(sw.id, pages, recipes, snapshot);
      // Every Round has a default page; it is configured once a gesture is set.
      hasConfig = recipes.length > 0;
      rev = await serve(persisted ? await incrementSwitchRev(sw.id) : current, hasConfig);
      const filled = await listPages(sw.id);
      const payloadPages = filled.map((page) => {
        const pageRecipes = recipes.filter((recipe) => recipe.pageId === page.id);
        const group = snapshot
          ? (resolvePageGroup(snapshot, page.group) ??
            inferPageGroup(pageRecipes, snapshot) ??
            page.group)
          : page.group;
        const dim = computeDim(pageRecipes, group?.groupedLightRid, snapshot);
        return { ...page, group, dim };
      });
      body = deviceRoundConfig({
        rev,
        pageSwipeAxis: sw.page_swipe_axis,
        screenTimeoutSec: sw.screen_timeout_sec,
        pages: payloadPages,
        recipes: recipesForShape(recipes, shape),
      });
    } else if (!supportsChannelTypes(sw.firmware)) {
      // Firmware < 0.3.0 cannot run channel settings: it gets nothing to do
      // until it is reflashed (docs/archive/specs/simple-channel-types.md §3).
      hasConfig = true;
      rev = sw.rev;
      body = { rev, recipes: [] };
    } else {
      const registered = new Set(sw.channels.map((channel) => channel.id));
      const bridge = await getBridge(device.userId, sw.bridgeid);
      const channels = withSnapshotNames(
        (await listSimpleChannels(sw.id)).filter((config) => registered.has(config.id)),
        snapshotFromJson(bridge?.snapshot),
      );
      hasConfig = channels.length > 0;
      rev = await serve(sw.rev, hasConfig);
      body = {
        rev,
        product: "simple",
        channels: channels.map(deviceSimpleChannel),
        recipes: deriveSimpleRecipes(channels).map(deviceSimpleRecipe),
      };
    }

    // An offer is always the current release, looked up now (docs/archive/specs/ota.md §2.2, §3.2).
    // A failure arriving now is stored with the release current now (TIN-1791), so look it up too.
    const pendingOta = Boolean(sw.ota_offered_at || sw.ota_error || otaError);
    const image = pendingOta && otaCapable(sw) ? await currentAppImage(sw.product) : null;
    const otaDone = image !== null && image.version === sw.firmware;
    // Never offer a release below the home Wi-Fi feature version to a switch that holds networks:
    // it would come back with no network. No `ota` field, which every firmware already handles.
    const wifiLoss =
      image !== null &&
      wifiDowngradeBlocked(
        {
          product: sw.product,
          firmware: sw.firmware,
          hasWifiKey: wifi ? Boolean(wifi.key.wifiPk || wifi.key.pendingPk) : true,
        },
        image.version,
      );
    const ota =
      image && !otaDone && !wifiLoss && sw.ota_offered_at
        ? {
            version: image.version,
            url: `/firmware/${sw.product}/${image.version}/firmware.bin`,
            sha256: image.sha256,
            size: image.size,
          }
        : null;

    const pollSec = pollSecFor({
      hasConfig,
      editingUntil: sw.editing_until,
      behind: reported !== null && reported < rev,
      mac,
    });
    const boot = parseBoot(url.searchParams);
    const restartBoot = await recordConfigPoll({
      id: sw.id,
      apiKeyId: device.keyId,
      reported,
      // Served this config before and still reports an older one: it did not keep it.
      applyFailed: reported !== null && sw.served_rev !== null && reported < sw.served_rev,
      servedRev: rev,
      pollSec,
      firmware: reportedFirmware,
      otaError,
      // The release this poll offers: what a failure reported now was for (TIN-1791).
      otaErrorVersion: image?.version ?? null,
      otaDone,
      // A guarded offer is withdrawn, not left armed (it would show "Updating to …" for good).
      otaWithdrawn: wifiLoss && Boolean(sw.ota_offered_at),
      wifiReport,
      battery,
      boot,
      restartUnsupported: !restartFirmware(sw),
    });
    // Tied to the start the switch is on (docs/device-api.md, § `restart`): it restarts once.
    const restart = restartBoot ? { boot: restartBoot } : null;

    // History for the owner to look at: whatever goes wrong here, the poll is answered.
    try {
      await recordReport({ switchId: sw.id, pollSec, firmware: reportedFirmware, boot, wifiReport, apReport, battery });
    } catch (err) {
      logWifiError(err);
    }
    if (wifiReport && wifiReport.txPower !== null) {
      try {
        await recordTxPower(sw.id, wifiReport.txPower, wifiReport.txLimit, Date.now());
      } catch (err) {
        logWifiError(err);
      }
    }
    // The switch sends running totals, so the next report brings what this one could not store.
    if (apReport) {
      try {
        await recordApReport(sw.id, apReport, Date.now());
      } catch (err) {
        logWifiError(err);
      }
    }

    // Home Wi-Fi: nothing at all for a switch without a key that does not send `net`
    // (older firmware: no `networks`, and no extra writes).
    // A Wi-Fi failure never fails the poll (an OTA image confirms itself on a 200 or 204): the
    // config is served without `networks`. The Blocked check above stays fail-closed.
    let networks: Awaited<ReturnType<typeof wifiOnPoll>> = null;
    if (wifi && (netPresent || wifi.key.wifiPk || wifi.key.pendingPk)) {
      try {
        networks = await wifiOnPoll(device.userId, mac, sw.bridgeid, {
          apiKeyId: device.keyId,
          net,
          netPresent,
          wifi: wifiInUse,
          netError,
          firmwareOk: firmwareSupportsWifi(sw.product, reportedFirmware),
          now: Date.now(),
        });
      } catch (err) {
        logWifiError(err);
        networks = null;
      }
    }

    const headers = { "X-Poll-Sec": String(pollSec) };
    // A pending offer, a new network list or a restart needs a body even when the config is
    // unchanged (§2.3).
    if (reported === rev && !ota && !networks && !restart) {
      return new Response(null, { status: 204, headers });
    }
    return NextResponse.json(
      {
        ...body,
        ...(ota ? { ota } : {}),
        ...(networks ? { networks } : {}),
        ...(restart ? { restart } : {}),
        pollSec,
      },
      { headers },
    );
  } catch (err) {
    return wifiDatabaseError(err);
  }
}
