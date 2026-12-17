// @vitest-environment jsdom
// The switch page's Wi-Fi (TIN-1790): in the normal state, On now, Wi-Fi and Set up are rows of the
// ⓘ details and nothing about Wi-Fi shows above the editor; an alert that needs action still shows
// without opening ⓘ. Rendered through the whole Switches workspace with a mocked fetch.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SwitchesWorkspace } from "@/app/switches/workspace";
import type { BridgeSwitch, LoadedBridge } from "@/lib/bridge-switches";
import type { HomeNetworks, HomeSwitch } from "@/lib/wifi-api";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const MAC = "aabbccddee01";
const BRIDGE = "001788FFFE123456";
const NOW = Date.parse("2026-12-17T12:00:00Z");

vi.mock("next/navigation", () => ({
  usePathname: () => `/switches/${MAC}`,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
}));

function wifiOf(extra: Partial<HomeSwitch> = {}): HomeSwitch {
  return {
    mac: MAC,
    label: "Velador",
    product: "simple",
    firmware: "0.9.0",
    wifi_capable: true,
    key: "confirmed",
    wifi_pk: undefined,
    fingerprint: "AB12 CD34 EF56",
    pending_fingerprint: null,
    conflict: null,
    blocked: false,
    net_in_use: { id: "u1", role: "primary", next: false, ssid: "Casa" },
    net_in_use_since: null,
    networks: [{ id: "u1", role: "primary", next: false, ssid: "Casa", delivered: true }],
    reenter: [],
    ...extra,
  } as HomeSwitch;
}

function homeOf(item: HomeSwitch): HomeNetworks {
  return {
    bridgeid: BRIDGE,
    roles: {
      primary: { current: [{ ssid: "Casa", switches: 1, delivered: 1 }], next: null },
      secondary: { current: [], next: null },
      backup: { current: [], next: null },
    },
    switches: [item],
  } as HomeNetworks;
}

const seen = new Date(NOW - 5 * 60_000).toISOString();

const board: BridgeSwitch = {
  mac: MAC,
  label: "Velador",
  firmware: "0.9.0",
  bridgeid: BRIDGE,
  bridge_ip: null,
  channels: [],
  rev: 1,
  last_seen_at: seen,
  product: "simple",
  pageSwipeAxis: "horizontal",
  screenTimeoutSec: 30,
  applied_rev: 1,
  config_status: "applied",
  rev_changed_at: null,
  next_poll_at: new Date(NOW + 10 * 60_000).toISOString(),
  firmware_seen_at: seen,
  ota_capable: true,
  ota_offered_at: null,
  ota_error: null,
  ota_error_at: null,
  simpleChannels: [],
  pages: [],
  roundRecipes: [],
} as unknown as BridgeSwitch;

const bridge: LoadedBridge = {
  bridgeid: BRIDGE,
  bridgeIp: null,
  label: "Home",
  updatedAt: seen,
  snapshot: { receivedAt: seen, bridgeid: BRIDGE, lights: [], rooms: [], scenes: [] },
};

let wifi: HomeSwitch;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  wifi = wifiOf();
  vi.stubGlobal("fetch", async (url: string) => {
    if (String(url).includes("/networks")) return json(homeOf(wifi));
    if (String(url).includes("/api/switches/sync")) return json({ switches: [] });
    return json({});
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderPage() {
  render(
    <SwitchesWorkspace
      bridges={[bridge]}
      switches={[board]}
      latestFirmware={{ round: "0.11.0", simple: "0.9.0" }}
      releaseNotes={{ round: [], simple: [] }}
      renderedAt={NOW}
    />,
  );
  await act(async () => {});
  const header = screen.getByRole("region", { name: /settings$/ }).querySelector("header");
  if (!header) throw new Error("no switch header");
  return header as HTMLElement;
}

function toggleDetails(header: HTMLElement) {
  fireEvent.click(within(header).getByRole("button", { name: "Details" }));
}

function openDetails(header: HTMLElement) {
  toggleDetails(header);
  const details = within(header).getByText("Firmware").closest("dl");
  if (!details) throw new Error("no details list");
  return details as HTMLElement;
}

function rowsOf(list: HTMLElement): Record<string, string> {
  const terms = within(list).getAllByRole("term").map((el) => el.textContent ?? "");
  const values = within(list).getAllByRole("definition").map((el) => el.textContent ?? "");
  return Object.fromEntries(terms.map((term, i) => [term, values[i]]));
}

describe("switch page Wi-Fi (TIN-1790)", () => {
  it("shows no Wi-Fi block outside ⓘ in the normal state, and On now / Wi-Fi / Set up inside it", async () => {
    const header = await renderPage();
    const details = openDetails(header);
    // The Wi-Fi state arrives after the first render: its rows show up once it loaded.
    await waitFor(() => expect(within(details).getByText("On now")).toBeTruthy());
    const rows = rowsOf(details);
    expect(Object.keys(rows).slice(0, 6)).toEqual(["Firmware", "Last check-in", "Next check-in", "On now", "Wi-Fi", "Set up"]);
    expect(rows["On now"]).toContain("Casa");
    expect(rows["Wi-Fi"]).toBe("Primary Casa · Manage");
    expect(rows["Set up"]).toBe("Confirmed over USB" + "Wi-Fi key AB12 CD34 EF56");
    expect(within(details).getByRole("link", { name: "Manage" }).getAttribute("href")).toBe(
      `/switches/networks/${BRIDGE}`,
    );
    // The key is no longer a row of its own.
    expect(within(details).queryByText("Wi-Fi key", { selector: "dt" })).toBeNull();

    // Closed again: nothing about Wi-Fi in the header.
    toggleDetails(header);
    expect(within(header).queryByText("Firmware")).toBeNull();
    expect(within(header).queryByText("On now")).toBeNull();
    expect(within(header).queryByText("Wi-Fi")).toBeNull();
    expect(within(header).queryByText("Wi-Fi key")).toBeNull();
    expect(within(header).queryByText(/Casa/)).toBeNull();
    expect(within(header).queryByRole("alert")).toBeNull();
  });

  it("keeps a key conflict's alert outside ⓘ", async () => {
    wifi = wifiOf({ conflict: "key", pending_fingerprint: "99AA BBCC DDEE" } as Partial<HomeSwitch>);
    const header = await renderPage();
    const alert = await within(header).findByRole("alert");
    expect(alert.textContent).toContain("Unusual: this switch came back with a different Wi-Fi key");
    expect(within(alert).getByRole("button", { name: "Block this switch" })).toBeTruthy();
    // Not inside the closed details: the details list isn't rendered at all.
    expect(within(header).queryByText("Firmware")).toBeNull();
    expect(within(header).queryByText("On now")).toBeNull();

    const details = openDetails(header);
    await waitFor(() => expect(rowsOf(details)["Set up"]).toContain("Wi-Fi key under review"));
  });

  it("shows trusted on first use, and no Set up row for a switch with no key yet", async () => {
    wifi = wifiOf({ key: "trusted" });
    const header = await renderPage();
    let details = openDetails(header);
    await waitFor(() => expect(rowsOf(details)["Set up"]).toBe("Trusted on first use" + "Wi-Fi key AB12 CD34 EF56"));
    cleanup();

    wifi = wifiOf({ key: "none", fingerprint: null });
    const second = await renderPage();
    details = openDetails(second);
    await waitFor(() => expect(within(details).getByText("On now")).toBeTruthy());
    expect(rowsOf(details)["Set up"]).toBeUndefined();
  });
});
