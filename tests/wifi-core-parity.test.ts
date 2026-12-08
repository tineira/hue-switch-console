import { describe, expect, it } from "vitest";
import { subtle, switchKeys } from "./wifi-reference-opener";
import {
  ROUND_WIFI_MIN_FIRMWARE,
  SEALED_BYTES,
  SEALED_CHARS,
  SIMPLE_WIFI_MIN_FIRMWARE,
  WIFI_ROLES as CORE_ROLES,
  isSealed,
  isWifiPk,
  keyFingerprint,
} from "@/lib/wifi";
import { WIFI_FIRMWARE } from "@/lib/wifi-home";
import { SEALED_BLOB_BYTES, SEALED_LENGTH, WIFI_ROLES, sealPassword, wifiKeyFingerprint } from "@/lib/wifi-seal";

// The browser code can't import lib/wifi.ts's values (it uses node:crypto), so it keeps its own
// copies. This checks them against the console core (TIN-1525), which the server enforces.
describe("browser Wi-Fi values match the console core", () => {
  it("feature firmware versions, roles and sealed sizes", () => {
    expect(WIFI_FIRMWARE).toEqual({ simple: SIMPLE_WIFI_MIN_FIRMWARE, round: ROUND_WIFI_MIN_FIRMWARE });
    expect([...WIFI_ROLES]).toEqual([...CORE_ROLES]);
    expect(SEALED_BLOB_BYTES).toBe(SEALED_BYTES);
    expect(SEALED_LENGTH).toBe(SEALED_CHARS);
  });

  it("fingerprints a key as the server does, and the server accepts the key and the blob", async () => {
    for (let i = 0; i < 5; i++) {
      const sw = await switchKeys();
      expect(isWifiPk(sw.wifiPk)).toBe(true);
      expect(await wifiKeyFingerprint(sw.wifiPk, subtle)).toBe(keyFingerprint(sw.wifiPk));
      const sealed = await sealPassword({ wifiPk: sw.wifiPk, mac: "aabbccddeeff", role: "primary", ssid: "Casa", password: "hunter22" }, subtle);
      expect(isSealed(sealed)).toBe(true);
    }
  });
});
