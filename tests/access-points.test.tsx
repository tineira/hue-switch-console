// @vitest-environment jsdom
// Access points on the Wi-Fi networks page (contract #124, TIN-2000): the table's column, the rows
// that open in place, the one load of the history they share with the diagram, and the name field.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RenameForm } from "@/app/switches/networks/[bridgeid]/access-points";
import { HomeWifi } from "@/app/switches/networks/[bridgeid]/home-wifi";
import type { HomeNetworks, HomeSwitch } from "@/lib/wifi-api";
import { presetWindow, type ApHistory, type ApHourRow, type ApSlot, type HistoryWindow } from "@/lib/wifi-history";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

type DiagramProps = {
  history: ApHistory;
  switches: { mac: string; label: string; product?: string; reports?: boolean }[];
  slots: Map<string, ApSlot>;
  win: HistoryWindow;
  onWindow: (win: HistoryWindow) => void;
  pinned: string | null;
  onPin: (id: string | null) => void;
  onNamed: (ap: string, name: string | null) => void;
  onDrag?: (active: boolean) => void;
};
/** What the page last gave the diagram (another author's component, replaced here). */
let diagram: DiagramProps | null = null;

vi.mock("@/app/switches/networks/[bridgeid]/access-points-over-time", () => ({
  AccessPointsOverTime: (props: DiagramProps) => {
    diagram = props;
    return <section id="access-points-over-time" aria-label="Access points over time" />;
  },
}));

const HISTORY = "/api/bridges/B1/networks/access-points";
const KITCHEN = "aabbccddee01";
type Call = { url: string; method: string; body: string | null };
let calls: Call[] = [];
let home: HomeNetworks;
let history: ApHistory;
let answer: (call: Call) => Response | Promise<Response> | null;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function sw(mac: string, label: string, ap: { ap: string; name: string | null } | null, reports = true): HomeSwitch {
  return {
    mac, label, product: "simple", firmware: "0.12.0", wifi_capable: true, key: "confirmed",
    wifi_pk: "lOA59w7_o7azx_RmYCZMbnZFfvrhYtovmzI0u4XEaXM", fingerprint: null, pending_fingerprint: null, conflict: null, blocked: false,
    net_in_use: null, net_in_use_since: null, wifi_signal: null, reports_access_points: reports,
    access_point: ap && { ...ap, signal: -70, seen_at: new Date().toISOString() },
    networks: [{ id: "u1", role: "primary", next: false, ssid: "Casa", delivered: true }], reenter: [],
  };
}

const view = (): HomeNetworks => ({
  bridgeid: "B1",
  roles: {
    primary: { current: [{ ssid: "Casa", switches: 3, delivered: 3 }], next: null },
    secondary: { current: [], next: null },
    backup: { current: [], next: null },
  },
  switches: [
    sw(KITCHEN, "Kitchen", { ap: "0d0e0f", name: null }),
    sw("aabbccddee02", "Hall", { ap: "a1b2c3", name: "Living room" }),
    sw("aabbccddee03", "Laundry", null, false),
  ],
});

/** The last day on one access point. */
const day = (ap: string, dbm: number): ApHourRow[] => Array.from({ length: 24 }, (_, i): ApHourRow => [696 + i, ap, 3600, 3600 * dbm]);

beforeEach(() => {
  calls = [];
  diagram = null;
  home = view();
  history = {
    bridgeid: "B1",
    start: "2026-11-23T15:00:00.000Z",
    hours: 720,
    now: "2026-12-23T14:30:00.000Z",
    names: { a1b2c3: "Living room" },
    switches: [
      { mac: KITCHEN, ap_hours: day("0d0e0f", 80), tx_hours: [] },
      { mac: "aabbccddee02", ap_hours: day("a1b2c3", 58), tx_hours: [] },
      { mac: "aabbccddee03", ap_hours: [], tx_hours: [] },
    ],
  };
  answer = () => null;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const call = { url: String(url), method: init.method ?? "GET", body: typeof init.body === "string" ? init.body : null };
    calls.push(call);
    return (await answer(call)) ?? json(call.url === HISTORY ? history : home);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const historyReads = () => calls.filter((call) => call.url === HISTORY).length;
const syncs = () => calls.filter((call) => call.url.endsWith("/sync")).length;
const table = () => screen.getByRole("region", { name: "Switches on this Bridge" });
const row = (name: string) => within(table()).getByRole("button", { name: `Details of ${name}` }).closest("tr") as HTMLElement;
const opener = (name: string) => within(table()).getByRole("button", { name: `Details of ${name}` });
const panelOf = (name: string) => document.getElementById(opener(name).getAttribute("aria-controls") ?? "") as HTMLElement;
/** The page's own refresh, as when the tab comes back. */
const refresh = () => act(async () => void document.dispatchEvent(new Event("visibilitychange")));

async function renderPage() {
  render(<HomeWifi bridgeid="B1" label="Home" latest={{ round: "0.11.0", simple: "0.9.0" }} />);
  await waitFor(() => expect(syncs()).toBeGreaterThan(0));
  await screen.findByRole("button", { name: "Details of Kitchen" });
}

/** The page with the history loaded and the diagram on it. */
async function renderLoaded() {
  await renderPage();
  await waitFor(() => expect(diagram).not.toBeNull());
}

describe("the Access point column", () => {
  it("shows each switch's access point by name or id, in full on hover, and Not reported for the rest", async () => {
    await renderLoaded();
    expect(within(table()).getByRole("columnheader", { name: "Access point" })).toBeTruthy();
    const unnamed = within(row("Kitchen")).getByText("0d0e0f");
    expect(unnamed.className).toContain("font-mono");
    expect(unnamed.className).toContain("truncate");
    const named = within(row("Hall")).getByText("Living room");
    expect(named.getAttribute("title")).toBe("Living room");
    expect(named.className).not.toContain("font-mono");
    expect(within(row("Laundry")).getAllByText("Not reported").length).toBeGreaterThan(0);
    // The dot wears the access point's color of the page; the name does not.
    expect((unnamed.previousElementSibling as HTMLElement).style.background).toBe("var(--ap-0)");
    expect((named.previousElementSibling as HTMLElement).style.background).toBe("var(--ap-1)");
    expect(named.getAttribute("style")).toBeNull();
  });

  it("says how old the access point is for a switch that stopped reporting it, as the signal does", async () => {
    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    home.switches = home.switches.map((item, i) => (item.access_point ? { ...item, access_point: { ...item.access_point, seen_at: ago(i === 0 ? 180 : 20) } } : item));
    await renderLoaded();
    const old = await within(row("Kitchen")).findByText("· 3 h ago");
    expect(old.className).toContain("text-muted");
    expect(old.parentElement?.getAttribute("title")).toBe("0d0e0f · reported 3 h ago");
    // A report from the last check-in is just the access point.
    expect(within(row("Hall")).queryByText(/ago/)).toBeNull();
    expect(within(row("Hall")).getByText("Living room").getAttribute("title")).toBe("Living room");
  });

  it("is not there while no switch of the home reports access points", async () => {
    home.switches = home.switches.map((item) => ({ ...item, reports_access_points: false, access_point: null }));
    history.switches = history.switches.map((item) => ({ ...item, ap_hours: [] }));
    await renderPage();
    await waitFor(() => expect(historyReads()).toBe(1));
    await act(async () => {});
    expect(within(table()).queryByRole("columnheader", { name: "Access point" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Access points over time" })).toBeNull();
    expect(within(table()).getByText("What each switch has and which network it is on now")).toBeTruthy();
  });
});

describe("rows that open in place", () => {
  it("open with a button that says so and names what it opens, several at once", async () => {
    await renderLoaded();
    const kitchen = opener("Kitchen");
    expect(kitchen.getAttribute("aria-expanded")).toBe("false");
    expect(kitchen.getAttribute("aria-controls")).toBeNull();
    fireEvent.click(kitchen);
    fireEvent.click(opener("Hall"));
    expect(kitchen.getAttribute("aria-expanded")).toBe("true");
    expect(within(panelOf("Kitchen")).getByRole("list", { name: "Time of Kitchen on each access point" }).textContent).toBe("0d0e0fWeak · -80 dBm avg100%");
    expect(within(panelOf("Hall")).getByRole("list", { name: "Time of Hall on each access point" }).textContent).toBe("Living roomStrong · -58 dBm avg100%");
    // The open row is the next row of the same table: nothing replaces the page above it.
    expect(panelOf("Kitchen").previousElementSibling).toBe(row("Kitchen"));
    expect(screen.queryByRole("button", { name: "Back to Wi-Fi networks" })).toBeNull();
    fireEvent.click(kitchen);
    expect(kitchen.getAttribute("aria-expanded")).toBe("false");
    expect(opener("Hall").getAttribute("aria-expanded")).toBe("true");
  });

  it("open from anywhere on the row for a pointer, its name included", async () => {
    await renderLoaded();
    fireEvent.click(within(row("Kitchen")).getAllByRole("cell")[0]);
    expect(opener("Kitchen").getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(within(row("Kitchen")).getByText("Kitchen"));
    expect(opener("Kitchen").getAttribute("aria-expanded")).toBe("false");
    // The way to the switch's own page is in the open row.
    expect(within(row("Kitchen")).queryByRole("link")).toBeNull();
    fireEvent.click(within(row("Kitchen")).getByText("Kitchen"));
    expect(within(panelOf("Kitchen")).getByRole("link", { name: "Settings of Kitchen" }).getAttribute("href")).toBe(`/switches/${KITCHEN}`);
  });

  it("Open all opens every row, and then closes them all", async () => {
    const none = { from: "2026-12-23T00:00:00.000Z", to: "2026-12-24T00:00:00.000Z", now: "2026-12-24T00:00:00.000Z", since: null, points: [], drops: [], restarts: [], has_battery: false, battery_full_at: null };
    answer = (call) => (call.url.includes("/reports?") ? json({ mac: call.url.split("/")[3], ...none }) : null);
    await renderLoaded();
    fireEvent.click(opener("Hall"));
    fireEvent.click(within(table()).getByRole("button", { name: "Open all" }));
    expect(within(table()).getAllByRole("button", { name: /^Details of/ }).map((b) => b.getAttribute("aria-expanded"))).toEqual(["true", "true", "true"]);
    // A switch on older firmware opens too, and says why it has nothing.
    expect(await within(panelOf("Laundry")).findByText("Laundry doesn't report its access points: it needs Simple 0.11.0 or later.")).toBeTruthy();
    fireEvent.click(within(table()).getByRole("button", { name: "Close all" }));
    expect(within(table()).queryByRole("button", { expanded: true })).toBeNull();
    expect(within(table()).getByRole("button", { name: "Open all" })).toBeTruthy();
  });

  it("stay open through the page's refresh, and while a form with a password is open", async () => {
    await renderLoaded();
    fireEvent.click(opener("Kitchen"));
    const before = syncs();
    home = { ...home, switches: home.switches.map((item) => ({ ...item })) };
    await refresh();
    await waitFor(() => expect(syncs()).toBeGreaterThan(before));
    await act(async () => {});
    expect(opener("Kitchen").getAttribute("aria-expanded")).toBe("true");
    expect(panelOf("Kitchen").textContent).toContain("Time on each access point");
    fireEvent.click(screen.getByRole("button", { name: "Add a secondary network" }));
    expect((opener("Hall") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(opener("Hall"));
    expect(panelOf("Hall").textContent).toContain("Time on each access point");
    expect(screen.getByLabelText("Network name")).toBeTruthy();
  });
});

describe("a switch's own check-ins", () => {
  const reads = (mac: string) => calls.filter((call) => call.url.startsWith(`/api/switches/${mac}/reports?`)).map((call) => call.url.split("?")[1]);

  it("load only for an open row, for the window it shows, and once a drag rests", async () => {
    await renderLoaded();
    expect(reads(KITCHEN)).toEqual([]);
    fireEvent.click(opener("Kitchen"));
    await waitFor(() => expect(reads(KITCHEN)).toEqual(["hours=24"]));
    act(() => diagram?.onWindow({ from: 600, to: 650 }));
    act(() => diagram?.onWindow({ from: 600, to: 660 }));
    await waitFor(() => expect(reads(KITCHEN)).toHaveLength(2));
    // A window in the past ends at a date; one that ends now leaves that to the console's clock.
    expect(reads(KITCHEN)[1]).toBe(`hours=60&end=${encodeURIComponent("2026-12-21T03:00:00.000Z")}`);
    expect(reads("aabbccddee02")).toEqual([]);
  });

  it("an answer that is none leaves the hourly history on screen, and says so", async () => {
    await renderLoaded();
    fireEvent.click(opener("Kitchen"));
    expect(await within(panelOf("Kitchen")).findByText(/Couldn't load its check-ins\./)).toBeTruthy();
    expect(within(panelOf("Kitchen")).getByRole("img", { name: /^Access point and signal of Kitchen/ })).toBeTruthy();
  });
});

describe("the page opened for one switch", () => {
  it("starts with its row open and goes to it", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    render(<HomeWifi bridgeid="B1" label="Home" latest={{ round: "0.11.0", simple: "0.9.0" }} openMac="aabbccddee02" />);
    await screen.findByRole("button", { name: "Details of Hall" });
    expect(opener("Hall").getAttribute("aria-expanded")).toBe("true");
    expect(opener("Kitchen").getAttribute("aria-expanded")).toBe("false");
    expect(scroll.mock.contexts).toEqual([row("Hall")]);
    expect(document.activeElement).toBe(opener("Hall"));
  });
});

describe("the history the rows and the diagram share", () => {
  it("loads once with the page, not with each refresh or each row", async () => {
    await renderLoaded();
    fireEvent.click(within(table()).getByRole("button", { name: "Open all" }));
    const before = syncs();
    await refresh();
    await refresh();
    await waitFor(() => expect(syncs()).toBeGreaterThan(before));
    expect(historyReads()).toBe(1);
    expect(diagram?.history.switches).toHaveLength(3);
    // With what the diagram needs to say why a switch is not in it.
    expect(diagram?.switches).toEqual([
      { mac: KITCHEN, label: "Kitchen", product: "Simple", reports: true },
      { mac: "aabbccddee02", label: "Hall", product: "Simple", reports: true },
      { mac: "aabbccddee03", label: "Laundry", product: "Simple", reports: false },
    ]);
    expect(diagram?.slots.get("0d0e0f")).toBe(0);
  });

  it("leaves the table whole when it can't load, says so where it is used, and tries again", async () => {
    answer = (call) => (call.url === HISTORY ? json({ error: "database_error" }, 500) : null);
    await renderPage();
    const place = await screen.findByRole("region", { name: "Access points over time" });
    expect((await within(place).findByRole("alert")).textContent).toContain("Couldn't load the access point history: the console had a problem.");
    expect(within(row("Hall")).getByText("Living room")).toBeTruthy();
    expect(screen.queryByText(/Showing what loaded last/)).toBeNull();
    fireEvent.click(opener("Kitchen"));
    expect(panelOf("Kitchen").textContent).toContain("Couldn't load the access point history");
    answer = () => null;
    fireEvent.click(within(panelOf("Kitchen")).getByRole("button", { name: "Try again" }));
    await within(panelOf("Kitchen")).findByRole("list", { name: "Time of Kitchen on each access point" });
    expect(diagram).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("counts an answer that is not a history as a failed load", async () => {
    answer = (call) => (call.url === HISTORY ? json({ bridgeid: "B1", switches: [{ mac: KITCHEN }] }) : null);
    await renderPage();
    const place = await screen.findByRole("region", { name: "Access points over time" });
    expect((await within(place).findByRole("alert")).textContent).toContain("Couldn't load the access point history");
    expect(diagram).toBeNull();
  });

  it("a newer history waits while the diagram's window is being dragged", async () => {
    await renderLoaded();
    act(() => diagram?.onWindow({ from: 600, to: 660 }));
    // Eleven minutes on, the page reads the history again: it now starts an hour later.
    const later = Date.now() + 11 * 60_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    const first = history;
    history = { ...history, start: "2026-11-23T16:00:00.000Z", now: "2026-12-23T15:30:00.000Z" };
    act(() => diagram?.onDrag?.(true));
    await refresh();
    await waitFor(() => expect(historyReads()).toBe(2));
    await act(async () => {});
    expect(diagram?.history.start).toBe(first.start);
    expect(diagram?.win).toEqual({ from: 600, to: 660 });
    // The drag ends: the history comes in, and the window keeps its dates.
    act(() => diagram?.onDrag?.(false));
    expect(diagram?.history.start).toBe("2026-11-23T16:00:00.000Z");
    expect(diagram?.win).toEqual({ from: 599, to: 659 });
    // Without a drag it comes in at once.
    clock.mockReturnValue(later + 11 * 60_000);
    history = { ...history, start: "2026-11-23T17:00:00.000Z", now: "2026-12-23T16:30:00.000Z" };
    await refresh();
    await waitFor(() => expect(diagram?.history.start).toBe("2026-11-23T17:00:00.000Z"));
    expect(diagram?.win).toEqual({ from: 598, to: 658 });
    clock.mockRestore();
  });

  it("a refresh that fails is not tried again for ten minutes; Try again is at once", async () => {
    await renderLoaded();
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start + 11 * 60_000);
    answer = (call) => (call.url === HISTORY ? json({ error: "database_error" }, 500) : null);
    await refresh();
    await waitFor(() => expect(historyReads()).toBe(2));
    // What was on screen stays, without a word.
    expect(diagram?.history.switches).toHaveLength(3);
    expect(screen.queryByText(/Couldn't load the access point history/)).toBeNull();
    clock.mockReturnValue(start + 13 * 60_000);
    await refresh();
    clock.mockReturnValue(start + 20 * 60_000);
    await refresh();
    await act(async () => {});
    expect(historyReads()).toBe(2);
    clock.mockReturnValue(start + 22 * 60_000);
    await refresh();
    await waitFor(() => expect(historyReads()).toBe(3));
    clock.mockRestore();
  });

  it("a first load that fails waits too, and Try again asks at once", async () => {
    answer = (call) => (call.url === HISTORY ? json({ error: "database_error" }, 500) : null);
    await renderPage();
    const place = await screen.findByRole("region", { name: "Access points over time" });
    await within(place).findByRole("alert");
    await refresh();
    await act(async () => {});
    expect(historyReads()).toBe(1);
    fireEvent.click(within(place).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(historyReads()).toBe(2));
  });

  it("says it is loading until the history is there", async () => {
    let release: (res: Response) => void = () => {};
    answer = (call) => (call.url === HISTORY ? new Promise<Response>((resolve) => (release = resolve)) : null);
    await renderPage();
    fireEvent.click(opener("Kitchen"));
    expect(within(panelOf("Kitchen")).getByRole("status").textContent).toBe("Loading the history…");
    await act(async () => release(json(history)));
    await within(panelOf("Kitchen")).findByRole("list", { name: "Time of Kitchen on each access point" });
  });
});

describe("what the diagram tells the page", () => {
  it("a new name shows in the table and in the open rows at once; clearing it brings the id back", async () => {
    await renderLoaded();
    fireEvent.click(opener("Kitchen"));
    act(() => diagram?.onNamed("0d0e0f", "Attic"));
    expect(within(row("Kitchen")).getByText("Attic").className).not.toContain("font-mono");
    expect(within(panelOf("Kitchen")).getByRole("list").textContent).toContain("Attic");
    expect(diagram?.history.names).toEqual({ a1b2c3: "Living room", "0d0e0f": "Attic" });
    act(() => diagram?.onNamed("0d0e0f", null));
    expect(within(row("Kitchen")).getByText("0d0e0f")).toBeTruthy();
    expect(diagram?.history.names).toEqual({ a1b2c3: "Living room" });
  });

  it("a refresh read before the name was saved does not bring the old name back", async () => {
    await renderLoaded();
    let release: (res: Response) => void = () => {};
    const stale = json(home);
    answer = (call) => (call.url.endsWith("/sync") ? new Promise<Response>((resolve) => (release = resolve)) : null);
    const before = syncs();
    await refresh();
    await waitFor(() => expect(syncs()).toBeGreaterThan(before));
    act(() => diagram?.onNamed("0d0e0f", "Attic"));
    await act(async () => release(stale));
    expect(within(row("Kitchen")).getByText("Attic")).toBeTruthy();
  });

  it("a switch pinned in the diagram stays pinned until it lets go", async () => {
    await renderLoaded();
    act(() => diagram?.onPin("mac:aabbccddee02"));
    expect(diagram?.pinned).toBe("mac:aabbccddee02");
    act(() => diagram?.onPin(null));
    expect(diagram?.pinned).toBeNull();
  });

  it("one name for an access point everywhere: the newest the page knows", async () => {
    await renderLoaded();
    fireEvent.click(opener("Kitchen"));
    // Named somewhere else: the next poll of the home brings it, the history is ten minutes away.
    home = { ...home, switches: home.switches.map((item) => (item.mac === KITCHEN ? { ...item, access_point: { ...item.access_point!, name: "Attic" } } : item)) };
    const before = syncs();
    await refresh();
    await waitFor(() => expect(syncs()).toBeGreaterThan(before));
    await waitFor(() => expect(within(row("Kitchen")).getByText("Attic")).toBeTruthy());
    expect(historyReads()).toBe(1);
    expect(within(panelOf("Kitchen")).getByRole("list").textContent).toContain("Attic");
    expect(diagram?.history.names).toEqual({ a1b2c3: "Living room", "0d0e0f": "Attic" });
    // And cleared somewhere else.
    home = { ...home, switches: home.switches.map((item) => (item.mac === "aabbccddee02" ? { ...item, access_point: { ...item.access_point!, name: null } } : item)) };
    await refresh();
    await waitFor(() => expect(within(row("Hall")).getByText("a1b2c3")).toBeTruthy());
    expect(within(row("Hall")).queryByText("Living room")).toBeNull();
    expect(diagram?.history.names).toEqual({ "0d0e0f": "Attic" });
  });

  it("one time window for the rows and the diagram, whichever changes it", async () => {
    await renderLoaded();
    expect(diagram?.win).toEqual(presetWindow("24h"));
    fireEvent.click(opener("Kitchen"));
    fireEvent.click(opener("Hall"));
    fireEvent.click(within(panelOf("Kitchen")).getByRole("button", { name: "3 hours" }));
    expect(diagram?.win).toEqual(presetWindow("3h"));
    expect(within(panelOf("Hall")).getByRole("button", { name: "3 hours" }).getAttribute("aria-pressed")).toBe("true");
    // A window dragged in the diagram is no preset: none is pressed in the rows.
    act(() => diagram?.onWindow({ from: 600, to: 660 }));
    expect(within(panelOf("Kitchen")).queryByRole("button", { pressed: true })).toBeNull();
    expect(within(panelOf("Kitchen")).getByText("No reports in this time. Pick a longer one.")).toBeTruthy();
  });
});

describe("the field that names an access point", () => {
  function showForm(name: string | null = null) {
    const done = vi.fn();
    render(<RenameForm bridgeid="B1" ap="0d0e0f" name={name} onDone={done} />);
    return { done, field: screen.getByLabelText("Name of access point 0d0e0f") as HTMLInputElement };
  }

  it("takes the focus, saves the name for the home and says what was stored", async () => {
    answer = (call) => (call.method === "PUT" ? json({ ap: "0d0e0f", name: "Attic" }) : null);
    const { done, field } = showForm();
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: " Attic " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(done).toHaveBeenCalledWith({ name: "Attic" }));
    expect(calls).toEqual([{ url: "/api/bridges/B1/networks/access-points/0d0e0f", method: "PUT", body: JSON.stringify({ name: " Attic " }) }]);
  });

  it("keeps what was typed when it could not save, and Escape leaves the name as it was", async () => {
    answer = (call) => (call.method === "PUT" ? json({ error: "database_error" }, 500) : null);
    const { done, field } = showForm("Loft");
    expect(field.value).toBe("Loft");
    expect(screen.getByText(/Leave it empty to remove the name/)).toBeTruthy();
    fireEvent.change(field, { target: { value: "Attic" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't save the name");
    expect(field.value).toBe("Attic");
    expect(done).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(done).toHaveBeenCalledWith(null);
  });

  it("says when the name is too long or the access point is gone", async () => {
    answer = () => json({ error: "validation_error" }, 400);
    showForm();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Use at most 40 characters.");
    answer = () => json({ error: "not_found" }, 404);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("No switch in this home reports this access point anymore."));
  });
});
