import { describe, expect, it } from "vitest";
import { isOpenNetwork, manualEntryOpen, shouldAutoScan } from "@/lib/web-setup/wifi-step";

describe("isOpenNetwork", () => {
  it("reads Improv's auth flag", () => {
    expect(isOpenNetwork("NO")).toBe(true);
    expect(isOpenNetwork(" no ")).toBe(true);
    expect(isOpenNetwork("YES")).toBe(false);
    expect(isOpenNetwork("")).toBe(false);
  });
});

describe("shouldAutoScan", () => {
  const ready = {
    stepOpen: true,
    sessionAlive: true,
    card: { ssid: "" },
    busy: false,
    listed: false,
    tried: false,
  };

  it("scans a connected board with no network saved", () => {
    expect(shouldAutoScan(ready)).toBe(true);
  });

  it("waits for the step, the port and an idle page", () => {
    expect(shouldAutoScan({ ...ready, stepOpen: false })).toBe(false);
    expect(shouldAutoScan({ ...ready, sessionAlive: false })).toBe(false);
    expect(shouldAutoScan({ ...ready, busy: true })).toBe(false);
  });

  it("does not scan a board with a saved network, or firmware without HUEGET", () => {
    expect(shouldAutoScan({ ...ready, card: { ssid: "HomeWiFi" } })).toBe(false);
    expect(shouldAutoScan({ ...ready, card: null })).toBe(false);
  });

  it("scans once per connection and not over a list", () => {
    expect(shouldAutoScan({ ...ready, tried: true })).toBe(false);
    expect(shouldAutoScan({ ...ready, listed: true })).toBe(false);
  });
});

describe("manualEntryOpen", () => {
  it("stays closed while the scan can still list networks", () => {
    expect(manualEntryOpen({ hasCard: true, scanHint: null })).toBe(false);
  });

  it("opens when the scan gave nothing or failed", () => {
    expect(manualEntryOpen({ hasCard: true, scanHint: "No networks reported." })).toBe(true);
  });

  it("opens on firmware without HUEGET", () => {
    expect(manualEntryOpen({ hasCard: false, scanHint: null })).toBe(true);
  });
});
