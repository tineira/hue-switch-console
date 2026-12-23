// @vitest-environment jsdom
// A switch's Wi-Fi report rows in its details on Switches (app/switches/wifi-signal-rows.tsx).

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { WifiSignalRows } from "@/app/switches/wifi-signal-rows";

afterEach(cleanup);

const now = Date.parse("2026-12-23T12:00:00Z");
const seenAt = "2026-12-23T11:55:00Z";

describe("WifiSignalRows", () => {
  it("shows the transmit power, and a battery limit in the warning color with dBm as written", () => {
    render(
      <dl>
        <WifiSignalRows
          signal={{ rssi: -42, drops: 1, reason: 6, uptimeMin: 120, txPower: 8.5, txLimit: 14, seenAt }}
          nowMs={now}
        />
      </dl>,
    );
    expect(screen.getByText("Transmit power")).toBeTruthy();
    const limit = screen.getByText("· limited to 14 dBm on battery");
    expect(limit.className).toContain("text-warn");
    expect(limit.parentElement?.textContent).toBe("8.5 dBm · limited to 14 dBm on battery");
  });

  it("has no transmit power row for a switch that does not report it", () => {
    render(
      <dl>
        <WifiSignalRows
          signal={{ rssi: -60, drops: 0, reason: null, uptimeMin: 60, txPower: null, txLimit: null, seenAt }}
          nowMs={now}
        />
      </dl>,
    );
    expect(screen.queryByText("Transmit power")).toBeNull();
    expect(screen.getByText("Signal")).toBeTruthy();
  });
});
