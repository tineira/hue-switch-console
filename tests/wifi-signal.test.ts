// The Wi-Fi report on the config poll (docs/device-api.md, "Wi-Fi report"; contract #121).

import { describe, expect, it } from "vitest";
import { parseWifiReport, reasonText, signalLevel, wifiSignalCompact, wifiSignalOfRow, wifiSignalRows } from "@/lib/wifi-signal";

const q = (query: string) => parseWifiReport(new URLSearchParams(query));

describe("parseWifiReport", () => {
  it("reads all four values", () => {
    expect(q("rssi=-58&wifi_drops=2&wifi_reason=200&uptime=4321")).toEqual({
      rssi: -58,
      drops: 2,
      reason: 200,
      uptimeMin: 4321,
      txPower: null,
      txLimit: null,
    });
  });

  it("reads the transmit power and the battery limit", () => {
    expect(q("rssi=-42&wifi_drops=0&uptime=60&tx_power=8.5&tx_limit=14")).toMatchObject({ txPower: 8.5, txLimit: 14 });
    expect(q("rssi=-42&uptime=60&tx_power=20.75")).toMatchObject({ txPower: 20.75, txLimit: null });
    // Malformed or out of range: none, never an error.
    expect(q("rssi=-42&tx_power=-3&tx_limit=31")).toMatchObject({ txPower: null, txLimit: null });
    expect(q("rssi=-42&tx_power=8.555&tx_limit=abc")).toMatchObject({ txPower: null, txLimit: null });
    // The transmit power alone is not a report.
    expect(q("tx_power=8.5")).toBeNull();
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
      txPower: null,
      txLimit: null,
    });
  });

  it("does not count wifi_reason alone as a report", () => {
    expect(q("wifi_reason=8")).toBeNull();
  });

  it("accepts zero and the range edges", () => {
    expect(q("rssi=0&wifi_drops=0&uptime=0")).toEqual({ rssi: 0, drops: 0, reason: null, uptimeMin: 0, txPower: null, txLimit: null });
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
    ).toEqual({ rssi: -70, drops: 3, reason: null, uptimeMin: 12, txPower: null, txLimit: null, seenAt: "2026-12-23T08:30:00.000Z" });
    // Postgres numeric comes back as a string.
    expect(
      wifiSignalOfRow({ wifi_rssi: -42, wifi_tx_power: "8.50", wifi_tx_limit: "14.00", wifi_seen_at: "2026-12-23 08:30:00+00" }),
    ).toMatchObject({ txPower: 8.5, txLimit: 14 });
    expect(wifiSignalOfRow({ wifi_rssi: "x", wifi_seen_at: "2026-12-23 08:30:00+00" })).toEqual({
      rssi: null,
      drops: null,
      reason: null,
      uptimeMin: null,
      txPower: null,
      txLimit: null,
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
      wifiSignalRows({ rssi: -58, drops: 2, reason: 200, uptimeMin: 3 * 24 * 60 + 5, txPower: null, txLimit: null, seenAt: fresh }, now),
    ).toEqual({
      signal: "Strong · -58 dBm",
      weak: false,
      drops: "2 in 3 days · the last: lost the access point's beacon",
      stale: null,
      tx: null,
      txLimit: null,
    });
  });

  it("marks a weak signal and says None for no drops", () => {
    expect(wifiSignalRows({ rssi: -80, drops: 0, reason: 8, uptimeMin: 90, txPower: null, txLimit: null, seenAt: fresh }, now)).toEqual({
      signal: "Weak · -80 dBm",
      weak: true,
      drops: "None in 1 h",
      stale: null,
      tx: null,
      txLimit: null,
    });
  });

  it("says how old a report is once it is older than a check-in", () => {
    expect(
      wifiSignalRows({ rssi: -70, drops: null, reason: null, uptimeMin: null, txPower: null, txLimit: null, seenAt: "2026-12-22T17:00:00Z" }, now),
    ).toEqual({ signal: "Fair · -70 dBm", weak: false, drops: null, stale: "3 h ago", tx: null, txLimit: null });
  });

  it("says since it started right after a restart", () => {
    expect(wifiSignalRows({ rssi: -60, drops: 0, reason: null, uptimeMin: 0, txPower: null, txLimit: null, seenAt: fresh }, now)?.drops).toBe(
      "None since it started",
    );
  });

  it("gives the transmit power and a battery limit", () => {
    const rows = wifiSignalRows(
      { rssi: -42, drops: 1, reason: 6, uptimeMin: 120, txPower: 8.5, txLimit: 14, seenAt: fresh },
      now,
    );
    expect(rows?.tx).toBe("8.5 dBm");
    expect(rows?.txLimit).toBe("14 dBm");
    expect(
      wifiSignalRows({ rssi: -42, drops: 0, reason: null, uptimeMin: 5, txPower: 20.75, txLimit: null, seenAt: fresh }, now),
    ).toMatchObject({ tx: "20.75 dBm", txLimit: null });
  });

  it("is null for a report with only an up time", () => {
    expect(wifiSignalRows({ rssi: null, drops: null, reason: null, uptimeMin: 5, txPower: null, txLimit: null, seenAt: fresh }, now)).toBeNull();
  });
});

describe("wifiSignalCompact (the Networks table)", () => {
  const now = Date.parse("2026-12-22T20:00:00Z");
  const fresh = "2026-12-22T19:50:00Z";

  it("is null for a switch that never sent a report", () => {
    expect(wifiSignalCompact(null, now)).toBeNull();
  });

  it("gives the level, arrows, limit, drops and the full words for tooltips", () => {
    expect(
      wifiSignalCompact({ rssi: -49, drops: 2, reason: 200, uptimeMin: 660, txPower: 8.5, txLimit: 14, seenAt: fresh }, now),
    ).toEqual({
      level: "strong",
      rx: "↓-49",
      tx: "↑8.5",
      limit: "max 14",
      signalTitle: "Strong · -49 dBm · transmits at 8.5 dBm · limited to 14 dBm on battery",
      drops: 2,
      span: "11 h",
      dropsTitle: "2 in 11 h · the last: lost the access point's beacon",
      stale: null,
    });
  });

  it("leaves out what the firmware does not send", () => {
    expect(
      wifiSignalCompact({ rssi: -78, drops: 0, reason: null, uptimeMin: 0, txPower: null, txLimit: null, seenAt: fresh }, now),
    ).toMatchObject({ level: "weak", rx: "↓-78", tx: null, limit: null, drops: 0, span: null, dropsTitle: "None since it started" });
  });
});
