import { describe, expect, it } from "vitest";
import {
  MANUAL_ENTRY_TITLE,
  isOpenNetwork,
  manualEntryOpen,
  nothingFoundParts,
  scanReallyStarts,
  shouldAutoScan,
  wifiIntro,
} from "@/lib/web-setup/wifi-step";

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

describe("scanReallyStarts", () => {
  it("counts the automatic scan as tried only once it gets past the busy guard", () => {
    expect(scanReallyStarts({ busy: false, sessionAlive: true })).toBe(true);
    expect(scanReallyStarts({ busy: true, sessionAlive: true })).toBe(false);
    expect(scanReallyStarts({ busy: false, sessionAlive: false })).toBe(false);
    expect(scanReallyStarts({ busy: true, sessionAlive: false })).toBe(false);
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

describe("wifiIntro", () => {
  const idle = {
    scanning: false,
    listed: false,
    scanHint: null,
    listsByItself: true,
    manualOpen: false,
  };

  it("says what is happening while the board scans", () => {
    expect(wifiIntro({ ...idle, scanning: true })).toBe("scanning");
  });

  it("asks for a pick once there is a list", () => {
    expect(wifiIntro({ ...idle, listed: true })).toBe("list");
  });

  it("points at manual entry when the scan gave nothing, open or collapsed", () => {
    expect(wifiIntro({ ...idle, scanHint: "No networks reported.", manualOpen: true })).toBe(
      "nothing-open",
    );
    expect(wifiIntro({ ...idle, scanHint: "No networks reported.", manualOpen: false })).toBe(
      "nothing-closed",
    );

    const open = nothingFoundParts(true);
    const closed = nothingFoundParts(false);
    expect(`${open.before}${MANUAL_ENTRY_TITLE}${open.after}Save Wi-Fi.`).toBe(
      "Type your 2.4 GHz network's name and password under Enter a network name yourself and click Save Wi-Fi.",
    );
    expect(`${closed.before}${MANUAL_ENTRY_TITLE}${closed.after}Save Wi-Fi.`).toBe(
      "Open Enter a network name yourself, type your 2.4 GHz network's name and password, and click Save Wi-Fi.",
    );
  });

  it("promises a list only before the scan that comes by itself", () => {
    expect(wifiIntro(idle)).toBe("coming");
    expect(wifiIntro({ ...idle, listsByItself: false })).toBe("click");
  });
});
