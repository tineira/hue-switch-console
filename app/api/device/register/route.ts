import {
  getSwitchByMac,
  upsertBridge,
  upsertSwitch,
} from "@/lib/db";
import { authenticateDevice } from "@/lib/device-auth";
import { ensureSchema } from "@/lib/ensure-schema";
import { isDbConfigured } from "@/lib/env";
import { parseRegisterFirmware } from "@/lib/ota";
import { databaseError, jsonError, jsonOk } from "@/lib/http";
import { accountLimits, recordRegisterRefused, registerLimitHit } from "@/lib/limits";
import {
  asString,
  parseChannels,
  parseLights,
  parseMac,
  parseProduct,
  parseRooms,
  parseScenes,
} from "@/lib/parse";
import type { TopologySnapshot } from "@/lib/types";
import { firmwareSupportsWifi, parseWifiList, parseWifiPk, reportCounts } from "@/lib/wifi";
import { getWifiSwitch, wifiDatabaseError } from "@/lib/wifi-db";
import { applyDeviceKeyEvent, mergeRegisterWifiList, recordWifiListError } from "@/lib/wifi-flow";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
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

  let limits;
  let text: string;
  try {
    limits = await accountLimits(device.userId);
    text = await req.text();
  } catch (err) {
    return databaseError(err);
  }
  if (Buffer.byteLength(text) > limits.snapshotKb * 1024) {
    await recordRegisterRefused(device.userId, "payload_too_large").catch(() => {});
    return jsonError(413, "payload_too_large", { details: `limit ${limits.snapshotKb} KB` });
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return jsonError(400, "invalid_json");
  }
  if (!body || typeof body !== "object") {
    return jsonError(400, "invalid_payload");
  }

  const raw = body as Record<string, unknown>;
  const bridgeid = asString(raw.bridgeid);
  const lights = parseLights(raw.lights);
  const rooms = parseRooms(raw.rooms);
  const scenes = parseScenes(raw.scenes);
  const channels = parseChannels(raw.channels);
  const mac = parseMac(raw.mac);
  const product = parseProduct(raw.product);
  if (mac === null) {
    return jsonError(400, "mac must be 12 hex digits");
  }
  if (mac && !product) {
    // A switch must say what it is (docs/archive/specs/require-product-on-register.md).
    return jsonError(400, "product_required", { details: 'product must be "round" or "simple"' });
  }
  if (!bridgeid || !lights || !rooms || !scenes) {
    return jsonError(
      400,
      "bridgeid, lights[], rooms[], scenes[] are required arrays (empty [] is allowed)",
    );
  }
  if (!channels) {
    return jsonError(400, "channels[] is invalid");
  }
  // Home Wi-Fi (docs/device-api.md, § Home Wi-Fi networks). A malformed wifi_pk or wifi_list
  // is ignored with a field error, so a firmware bug never takes a switch off the console.
  const parsedPk = parseWifiPk(raw.wifi_pk);
  const wifiPk = parsedPk ?? undefined;
  const wifiPkError = parsedPk === null ? "wifi_pk must be 43 base64url characters" : null;
  const wifiList = parseWifiList(raw.wifi_list);
  const wifiListError = wifiList === null ? "wifi_list is invalid" : null;

  if (mac) {
    // A Blocked switch stays off the console until Setup's Link, whatever key it uses.
    try {
      const wifi = await getWifiSwitch(device.userId, mac);
      if (wifi?.key.blockedAt) return jsonError(401, "unauthorized");
    } catch (err) {
      return wifiDatabaseError(err);
    }
  }

  const snapshot: TopologySnapshot = {
    receivedAt: new Date().toISOString(),
    bridgeid,
    bridgeIp: asString(raw.bridge_ip),
    source: asString(raw.source) ?? (mac ? "xiao" : "unknown"),
    lights,
    rooms,
    scenes,
  };

  try {
    const hit = await registerLimitHit({
      userId: device.userId,
      limits,
      mac: mac ?? null,
      bridgeid,
      snapshot,
      label: asString(raw.label),
    });
    if (hit) {
      await recordRegisterRefused(device.userId, `limit_reached:${hit}`);
      return jsonError(403, "limit_reached", { details: hit });
    }
    const bridge = await upsertBridge({ userId: device.userId, snapshot });
    const snapshotStatus = bridge.kept ? "kept" : "stored";
    // A mac always comes with a product (checked above); no mac is push-from-bridge.
    if (!mac || !product) {
      return jsonOk({
        ok: true,
        bridgeid,
        lights: lights.length,
        rooms: rooms.length,
        scenes: scenes.length,
        snapshot: snapshotStatus,
      });
    }

    const sw = await upsertSwitch({
      userId: device.userId,
      mac,
      label: asString(raw.label),
      firmware: parseRegisterFirmware(raw.firmware),
      bridgeid,
      bridgeIp: asString(raw.bridge_ip),
      channels,
      apiKeyId: device.keyId,
      product,
    });
    const stored = await getSwitchByMac(device.userId, mac);

    const now = Date.now();
    const firmware = parseRegisterFirmware(raw.firmware);
    const key = await applyDeviceKeyEvent(device.userId, mac, {
      kind: "register",
      apiKeyId: device.keyId,
      wifiPk: wifiPk ?? null,
      firmwareOk: firmwareSupportsWifi(product, firmware ?? null),
      now,
    });
    // Only the switch's pinned device key, with a usable key, changes its network state (each
    // step checks it again on the state it writes against).
    if (reportCounts(key, device.keyId, now)) {
      if (wifiList) await mergeRegisterWifiList(device.userId, mac, device.keyId, wifiList, now);
      const fieldError = wifiPkError ?? wifiListError;
      if (fieldError) await recordWifiListError(device.userId, mac, device.keyId, fieldError, now);
    }

    return jsonOk({
      ok: true,
      mac: sw.mac,
      bridgeid: sw.bridgeid,
      rev: stored?.rev ?? sw.rev,
      product: stored?.product ?? sw.product,
      lights: lights.length,
      rooms: rooms.length,
      scenes: scenes.length,
      snapshot: snapshotStatus,
      ...(wifiPkError ? { wifi_pk_error: wifiPkError } : {}),
      ...(wifiListError ? { wifi_list_error: wifiListError } : {}),
    });
  } catch (err) {
    return wifiDatabaseError(err);
  }
}
