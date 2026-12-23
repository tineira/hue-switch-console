// @vitest-environment jsdom
// A prepared change's buttons, rendered (TIN-1534 #1): once the owner says the router changed,
// Cancel goes and Finish shows, even before any switch reports on the new network.

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChangeProgress } from "@/app/switches/networks/[bridgeid]/change-progress";
import type { HomeNetworks, HomeSwitch, RoleNext } from "@/lib/wifi-api";

afterEach(cleanup);

function sw(mac: string): HomeSwitch {
  return {
    mac,
    label: `Switch ${mac.slice(-2)}`,
    product: "simple",
    firmware: "0.9.0",
    wifi_capable: true,
    key: "confirmed",
    wifi_pk: "k".repeat(43),
    fingerprint: null,
    pending_fingerprint: null,
    conflict: null,
    blocked: false,
    net_in_use: { id: "c1", role: "primary", next: false, ssid: "Casa" },
    net_in_use_since: null,
    wifi_signal: null,
    reports_access_points: false, access_point: null,
    networks: [
      { id: "c1", role: "primary", next: false, ssid: "Casa", delivered: true },
      { id: "c4", role: "primary", next: true, ssid: "Casa", delivered: true },
    ],
    reenter: [],
  };
}

const HOME = {
  bridgeid: "001788FFFE123456",
  roles: {
    primary: { current: [{ ssid: "Casa", switches: 2, delivered: 2 }], next: null },
    secondary: { current: [], next: null },
    backup: { current: [], next: null },
  },
  switches: [sw("aabbccddee01"), sw("aabbccddee02")],
} as HomeNetworks;

// Every switch received it, none moved yet, and the change can still be cancelled.
const NEXT: RoleNext = { id: "c4", ssid: "Casa", sealed_for: 2, received: 2, moved: 0, can_cancel: true, not_moved: ["aabbccddee01", "aabbccddee02"] };

function renderProgress(routerChanged: boolean) {
  render(
    <ChangeProgress
      home={HOME}
      role="primary"
      next={NEXT}
      lastKnown={NEXT}
      routerChanged={routerChanged}
      busy={false}
      onRouterChanged={vi.fn()}
      onCancel={vi.fn()}
      onFinish={vi.fn()}
      onSendLate={vi.fn()}
      onReenter={vi.fn()}
      onBack={vi.fn()}
    />,
  );
}

describe("ChangeProgress: Finish and Cancel", () => {
  it("before the router changes: I changed it and Cancel, no Finish", () => {
    renderProgress(false);
    expect(screen.getByRole("button", { name: "I changed it" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel the change" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Finish" })).toBeNull();
  });

  it("after I changed it, with can_cancel still true and 0 moved: Finish shows, Cancel is hidden", () => {
    renderProgress(true);
    expect(screen.getByRole("button", { name: "Finish" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel the change" })).toBeNull();
  });
});
