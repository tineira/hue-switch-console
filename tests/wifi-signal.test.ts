// The Wi-Fi report on the config poll (docs/device-api.md, "Wi-Fi report"; contract #121).

import { describe, expect, it } from "vitest";
import { parseWifiReport, reasonText, signalLevel, wifiSignalOfRow, wifiSignalRows } from "@/lib/wifi-signal";

const q = (query: string) => parseWifiReport(new URLSearchParams(query));

describe("parseWifiReport", () => {
  it("reads all four values", () => {
    expect(q("rssi=-58&wifi_drops=2&wifi_reason=200&uptime=4321")).toEqual({
      rssi: -58,
      drops: 2,
      reason: 200,
      uptimeMin: 4321,
    });
  });

  it("is null for a poll from older firmware", () => {
    expect(q("mac=aabbccddeeff&rev=3&firmware=0.16.0")).toBeNull();
  });

  it("ignores malformed values and never throws", () => {
    expect(q("rssi=abc")).toBeNull();
    expect(q("rssi=50")).toBeNull();
    expect(q("rssi=-128")).toBeNull();
    expect(q("wifi_drops=-1")).toBeNull();
    expect(q("uptime=1.5")).toBeNull();
    expect(q("uptime=99999999999")).toBeNull();
    expect(q("rssi=-60&wifi_drops=x&wifi_reason=999&uptime=")).toEqual({
      rssi: -60,
      drops: null,
      reason: null,
      uptimeMin: null,
    });
  });

  it("does not count wifi_reason alone as a report", () => {
    expect(q("wifi_reason=8")).toBeNull();
  });

  it("accepts zero and the range edges", () => {
    expect(q("rssi=0&wifi_drops=0&uptime=0")).toEqual({ rssi: 0, drops: 0, reason: null, uptimeMin: 0 });
    expect(q("rssi=-127")?.rssi).toBe(-127);
    expect(q("rssi=-70&wifi_reason=0")?.reason).toBe(0);
    expect(q("rssi=-70&wifi_reason=255")?.reason).toBe(255);
  });
});

describe("wifiSignalOfRow", () => {
  it("is null for a switch that never reported", () => {
    expect(wifiSignalOfRow({ wifi_rssi: null, wifi_seen_at: null })).toBeNull();
  });

  it("reads the stored columns, a Date or a string time", () => {
    expect(
      wifiSignalOfRow({ wifi_rssi: -70, wifi_drops: "3", wifi_reason: null, uptime_min: 12, wifi_seen_at: new Date("2026-12-23T08:30:00Z") }),
    ).toEqual({ rssi: -70, drops: 3, reason: null, uptimeMin: 12, seenAt: "2026-12-23T08:30:00.000Z" });
    expect(wifiSignalOfRow({ wifi_rssi: "x", wifi_seen_at: "2026-12-23 08:30:00+00" })).toEqual({
      rssi: null,
      drops: null,
      reason: null,
      uptimeMin: null,
      seenAt: "2026-12-23 08:30:00+00",
    });
  });
});

describe("signal words", () => {
  it("splits strong, fair and weak", () => {
    expect(signalLevel(-50)).toBe("strong");
    expect(signalLevel(-67)).toBe("strong");
    expect(signalLevel(-68)).toBe("fair");
    expect(signalLevel(-75)).toBe("fair");
    expect(signalLevel(-76)).toBe("weak");
  });

  it("names known reasons and numbers the rest", () => {
    expect(reasonText(200)).toBe("lost the access point's beacon");
    expect(reasonText(99)).toBe("reason 99");
  });
});

describe("wifiSignalRows", () => {
  const now = Date.parse("2026-12-22T20:00:00Z");
  const fresh = "2026-12-22T19:50:00Z";

  it("is null for a switch that never sent a report", () => {
    expect(wifiSignalRows(null, now)).toBeNull();
  });

  it("gives signal, drops in the up time and the last reason", () => {
    expect(
      wifiSignalRows({ rssi: -58, drops: 2, reason: 200, uptimeMin: 3 * 24 * 60 + 5, seenAt: fresh }, now),
    ).toEqual({
      signal: "Strong · -58 dBm",
      weak: false,
      drops: "2 in 3 days · the last: lost the access point's beacon",
      stale: null,
    });
  });

  it("marks a weak signal and says None for no drops", () => {
    expect(wifiSignalRows({ rssi: -80, drops: 0, reason: 8, uptimeMin: 90, seenAt: fresh }, now)).toEqual({
      signal: "Weak · -80 dBm",
      weak: true,
      drops: "None in 1 h",
      stale: null,
    });
  });

  it("says how old a report is once it is older than a check-in", () => {
    expect(
      wifiSignalRows({ rssi: -70, drops: null, reason: null, uptimeMin: null, seenAt: "2026-12-22T17:00:00Z" }, now),
    ).toEqual({ signal: "Fair · -70 dBm", weak: false, drops: null, stale: "3 h ago" });
  });

  it("says since it started right after a restart", () => {
    expect(wifiSignalRows({ rssi: -60, drops: 0, reason: null, uptimeMin: 0, seenAt: fresh }, now)?.drops).toBe(
      "None since it started",
    );
  });

  it("is null for a report with only an up time", () => {
    expect(wifiSignalRows({ rssi: null, drops: null, reason: null, uptimeMin: 5, seenAt: fresh }, now)).toBeNull();
  });
});
