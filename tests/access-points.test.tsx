// @vitest-environment jsdom
// Details of a switch on the Wi-Fi networks page (contract #124): when it is offered, when its
// history loads, what it shows, and naming an access point.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HomeWifi } from "@/app/switches/networks/[bridgeid]/home-wifi";
import type { ApDetails, ApPeriod } from "@/lib/wifi-ap";
import type { HomeNetworks, HomeSwitch } from "@/lib/wifi-api";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const PATH = "/api/switches/aabbccddee01/access-points";
type Call = { url: string; method: string; body: string | null };
let calls: Call[] = [];
let details: ApDetails;
let home: HomeNetworks;
let answer: (call: Call) => Response | Promise<Response> | null;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function sw(mac: string, label: string, reports: boolean): HomeSwitch {
  return {
    mac, label, product: "simple", firmware: "0.12.0", wifi_capable: true, key: "confirmed",
    wifi_pk: "lOA59w7_o7azx_RmYCZMbnZFfvrhYtovmzI0u4XEaXM", fingerprint: null, pending_fingerprint: null, conflict: null, blocked: false,
    net_in_use: null, net_in_use_since: null, wifi_signal: null, reports_access_points: reports,
    networks: [{ id: "u1", role: "primary", next: false, ssid: "Casa", delivered: true }], reenter: [],
  };
}

const view = (): HomeNetworks => ({
  bridgeid: "B1",
  roles: {
    primary: { current: [{ ssid: "Casa", switches: 2, delivered: 2 }], next: null },
    secondary: { current: [], next: null },
    backup: { current: [], next: null },
  },
  switches: [sw("aabbccddee01", "Kitchen", true), sw("aabbccddee02", "Hall", false)],
});

const period = (extra: Partial<ApPeriod> = {}): ApPeriod => ({
  id: "24h",
  seconds: 100_000,
  since: null,
  access_points: [
    { ap: "a1b2c3", name: "Living room", seconds: 69_600, signal: -58 },
    { ap: "0d0e0f", name: null, seconds: 30_000, signal: -80 },
    { ap: "other", name: null, seconds: 300, signal: -84 },
  ],
  no_wifi_seconds: 100,
  ...extra,
});

beforeEach(() => {
  calls = [];
  home = view();
  details = {
    mac: "aabbccddee01",
    bridgeid: "B1",
    now: { ap: "0d0e0f", name: null, signal: -79, seen_at: new Date().toISOString() },
    periods: [
      period(),
      period({ id: "7d", since: "2026-12-20T14:00:00.000Z", no_wifi_seconds: 0, access_points: [{ ap: "a1b2c3", name: "Living room", seconds: 100_000, signal: -60 }] }),
    ],
  };
  answer = () => null;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const call = { url: String(url), method: init.method ?? "GET", body: typeof init.body === "string" ? init.body : null };
    calls.push(call);
    return (await answer(call)) ?? json(call.url === PATH ? details : home);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const reads = () => calls.filter((call) => call.url === PATH).length;
const detailsButton = () => screen.findByRole("button", { name: "Details of Kitchen: its access points" });

async function openDetails() {
  render(<HomeWifi bridgeid="B1" label="Home" latest={{ round: "0.11.0", simple: "0.9.0" }} />);
  fireEvent.click(await detailsButton());
  return screen.findByRole("region", { name: "Access points of Kitchen" });
}

const lines = () => within(screen.getByRole("list", { name: "Time on each access point" })).getAllByRole("listitem").map((li) => li.textContent);

describe("Details", () => {
  it("is offered only for a switch that reports access points, and loads only when opened", async () => {
    render(<HomeWifi bridgeid="B1" label="Home" latest={{ round: "0.11.0", simple: "0.9.0" }} />);
    await detailsButton();
    expect(screen.getAllByRole("button", { name: /^Details/ })).toHaveLength(1);
    await waitFor(() => expect(calls.some((call) => call.url.endsWith("/sync"))).toBe(true));
    expect(reads()).toBe(0);
    fireEvent.click(await detailsButton());
    await screen.findByText("Connected now");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await act(async () => {});
    expect(reads()).toBe(1);
  });

  it("shows the access point now, each share with its signal, and No Wi-Fi", async () => {
    const region = await openDetails();
    const now = (await within(region).findByText("Connected now")).parentElement as HTMLElement;
    expect(now.textContent).toContain("0d0e0f");
    expect(now.textContent).toContain("Weak · -79 dBm");
    expect(lines()).toEqual([
      "Living room a1b2c370%Strong · -58 dBm on averageRename",
      "0d0e0f30%Weak · -80 dBm on averageName",
      "Other access points<1%Weak · -84 dBm on average",
      "No Wi-Fi <1%",
    ]);
    expect(within(region).queryByText(/Data since/)).toBeNull();
    expect(within(region).getByText(/end of its hardware \(MAC\) address/)).toBeTruthy();
  });

  it("offers only the periods with data, and says since when for one it does not cover", async () => {
    const region = await openDetails();
    fireEvent.click(await within(region).findByRole("radio", { name: "7 days" }));
    expect(within(region).queryByRole("radio", { name: "30 days" })).toBeNull();
    expect(within(region).getByText(/^Data since /)).toBeTruthy();
    expect(lines()).toEqual(["Living room a1b2c3100%Strong · -60 dBm on averageRename"]);
  });

  it("hides what has no data", async () => {
    details = { ...details, now: null, periods: [] };
    const region = await openDetails();
    await within(region).findByText("Nothing to show until the switch checks in again.");
    for (const gone of [/Connected now/, /Share of time/, /Shares are/, /hardware/]) expect(within(region).queryByText(gone)).toBeNull();
  });

  it("does not call an old report now", async () => {
    details.now!.seen_at = new Date(Date.now() - 5 * 3_600_000).toISOString();
    const region = await openDetails();
    expect(await within(region).findByText("Last connected to")).toBeTruthy();
    expect(within(region).getByText(/reported 5 h ago/)).toBeTruthy();
  });

  it("says when it could not load, and tries again", async () => {
    answer = (call) => (call.url === PATH ? json({ error: "database_error" }, 500) : null);
    const region = await openDetails();
    expect((await within(region).findByRole("alert")).textContent).toContain("Couldn't load this switch's access points");
    answer = () => null;
    fireEvent.click(within(region).getByRole("button", { name: "Try again" }));
    expect(await within(region).findByText("Connected now")).toBeTruthy();
  });

  it("takes the focus when it opens and gives it back to its button", async () => {
    const region = await openDetails();
    expect(document.activeElement).toBe(within(region).getByRole("heading", { name: "Access points of Kitchen" }));
    fireEvent.click(within(region).getByRole("button", { name: "Back to Wi-Fi networks" }));
    expect(screen.queryByRole("region", { name: "Access points of Kitchen" })).toBeNull();
    expect(document.activeElement).toBe(await detailsButton());
  });

  it("waits while a form with a password is open", async () => {
    render(<HomeWifi bridgeid="B1" label="Home" latest={{ round: "0.11.0", simple: "0.9.0" }} />);
    const button = (await detailsButton()) as HTMLButtonElement;
    fireEvent.click(screen.getByRole("button", { name: "Add a secondary network" }));
    expect(button.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(button.disabled).toBe(false);
  });
});

describe("Details while they are open", () => {
  /** The switch checked in: the page's refresh brings a newer report. */
  async function checkIn(minute: number) {
    const signal = { rssi: -60, drops: 0, reason: null, uptimeMin: minute, txPower: null, txLimit: null, seenAt: `2026-12-23T10:0${minute}:00.000Z` };
    home = { ...home, switches: home.switches.map((item, i) => (i === 0 ? { ...item, wifi_signal: signal } : item)) };
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  }
  const moved = () => {
    details = { ...details, now: { ap: "a1b2c3", name: "Living room", signal: -55, seen_at: new Date().toISOString() } };
  };
  const nowText = () => screen.getByText("Connected now").parentElement?.textContent;

  it("follow a newer report, without moving the focus", async () => {
    const region = await openDetails();
    const button = (await within(region).findAllByRole("button", { name: "Name access point 0d0e0f" }))[0];
    button.focus();
    moved();
    await checkIn(1);
    await waitFor(() => expect(nowText()).toContain("Living room"));
    expect(document.activeElement).toBe(button);
    expect(reads()).toBe(2);
  });

  it("keep what they show when a refresh fails", async () => {
    await openDetails();
    await screen.findByText("Connected now");
    answer = (call) => (call.url === PATH ? json({ error: "database_error" }, 500) : null);
    await checkIn(1);
    await waitFor(() => expect(reads()).toBe(2));
    await act(async () => {});
    expect(nowText()).toContain("0d0e0f");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("leave an open name field alone, and catch up with the next report", async () => {
    const region = await openDetails();
    fireEvent.click((await within(region).findAllByRole("button", { name: "Name access point 0d0e0f" }))[0]);
    const field = within(region).getByLabelText("Name of access point 0d0e0f") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "Att" } });
    moved();
    await checkIn(1);
    await waitFor(() => expect(reads()).toBe(2));
    await act(async () => {});
    expect(field.isConnected).toBe(true);
    expect(field.value).toBe("Att");
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(field, { key: "Escape" });
    await checkIn(2);
    await waitFor(() => expect(nowText()).toContain("Living room"));
  });

  it("a refresh that started before a name was saved does not bring the old one back", async () => {
    const region = await openDetails();
    fireEvent.click((await within(region).findAllByRole("button", { name: "Name access point 0d0e0f" }))[0]);
    let release: (res: Response) => void = () => {};
    answer = (call) => {
      if (call.method === "PUT") return json({ ap: "0d0e0f", name: "Attic" });
      return call.url === PATH ? new Promise<Response>((resolve) => (release = resolve)) : null;
    };
    await checkIn(1);
    await waitFor(() => expect(reads()).toBe(2));
    fireEvent.click(within(region).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(nowText()).toContain("Attic"));
    await act(async () => release(json(details)));
    expect(nowText()).toContain("Attic");
  });

  it("pressing Details of the same switch again goes to them", async () => {
    const region = await openDetails();
    const button = await detailsButton();
    button.focus();
    fireEvent.click(button);
    expect(document.activeElement).toBe(within(region).getByRole("heading", { name: "Access points of Kitchen" }));
    expect(reads()).toBe(1);
  });
});

describe("naming an access point", () => {
  const NAME = "Name access point 0d0e0f";

  it("saves the name for the home and shows it everywhere, with the focus back on its button", async () => {
    const region = await openDetails();
    answer = (call) => (call.method === "PUT" ? json({ ap: "0d0e0f", name: "Attic" }) : null);
    fireEvent.click((await within(region).findAllByRole("button", { name: NAME }))[1]);
    const field = within(region).getByLabelText("Name of access point 0d0e0f");
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: " Attic " } });
    fireEvent.click(within(region).getByRole("button", { name: "Save" }));
    const list = within(region).getByRole("list", { name: "Time on each access point" });
    const rename = await within(list).findByRole("button", { name: "Rename Attic" });
    expect(document.activeElement).toBe(rename);
    expect(calls.filter((call) => call.method === "PUT")).toEqual([
      { url: "/api/bridges/B1/networks/access-points/0d0e0f", method: "PUT", body: JSON.stringify({ name: " Attic " }) },
    ]);
    expect(within(region).getByText("Connected now").parentElement?.textContent).toContain("Attic");
    expect(within(region).queryByText(/hardware \(MAC\)/)).toBeNull();
    expect(reads()).toBe(1);
  });

  it("keeps what was typed when it could not save, and Escape leaves the name as it was", async () => {
    const region = await openDetails();
    answer = (call) => (call.method === "PUT" ? json({ error: "database_error" }, 500) : null);
    fireEvent.click((await within(region).findAllByRole("button", { name: NAME }))[1]);
    const field = within(region).getByLabelText("Name of access point 0d0e0f") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "Attic" } });
    fireEvent.click(within(region).getByRole("button", { name: "Save" }));
    expect((await within(region).findByRole("alert")).textContent).toContain("Couldn't save the name");
    expect(field.value).toBe("Attic");
    fireEvent.keyDown(field, { key: "Escape" });
    expect(document.activeElement).toBe(within(region).getAllByRole("button", { name: NAME })[1]);
  });

  it("an access point that is not in the list yet can be named where it is shown", async () => {
    details.now = { ap: "ffee00", name: null, signal: -50, seen_at: new Date().toISOString() };
    const region = await openDetails();
    expect(await within(region).findByRole("button", { name: "Name access point ffee00" })).toBeTruthy();
    expect(within(region).getAllByRole("button", { name: /^(Name|Rename) / })).toHaveLength(3);
  });
});
