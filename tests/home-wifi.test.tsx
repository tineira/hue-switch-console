// @vitest-environment jsdom
// The Wi-Fi networks page, rendered with real sealing and a mocked fetch (TIN-1551 #5, TIN-1534
// #2): what a send form lists, what goes over the wire, and what happens to the password.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { referenceOpen, switchKeys } from "./wifi-reference-opener";
import { HomeWifi } from "@/app/switches/networks/[bridgeid]/home-wifi";
import type { HomeNetworks, HomeSwitch } from "@/lib/wifi-api";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const BRIDGE = "001788FFFE123456";
const PASSWORD = "Sup3r-Secret ünï pw";
const LATEST = { round: "0.11.0", simple: "0.9.0" };

type Call = { url: string; method: string; body: string | null };
let calls: Call[] = [];
let keys: Record<string, Awaited<ReturnType<typeof switchKeys>>> = {};
/** Answers per request; the default answers every read with `view`. */
let answer: (call: Call) => Response | Promise<Response>;
let view: HomeNetworks;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function sw(mac: string, label: string, extra: Partial<HomeSwitch> = {}): HomeSwitch {
  return {
    mac,
    label,
    product: "simple",
    firmware: "0.9.0",
    wifi_capable: true,
    key: "confirmed",
    wifi_pk: keys[mac]?.wifiPk,
    fingerprint: null,
    pending_fingerprint: null,
    conflict: null,
    blocked: false,
    net_in_use: { id: "u1", role: "primary", next: false, ssid: "Casa" },
    net_in_use_since: null,
    wifi_signal: null,
    reports_access_points: false, access_point: null,
    networks: [{ id: "u1", role: "primary", next: false, ssid: "Casa", delivered: true }],
    reenter: [],
    ...extra,
  };
}

function homeOf(switches: HomeSwitch[]): HomeNetworks {
  return {
    bridgeid: BRIDGE,
    roles: {
      primary: { current: [{ ssid: "Casa", switches: switches.length, delivered: switches.length }], next: null },
      secondary: { current: [], next: null },
      backup: { current: [], next: null },
    },
    switches,
  } as HomeNetworks;
}

beforeEach(async () => {
  calls = [];
  keys = { aabbccddee01: await switchKeys(), aabbccddee02: await switchKeys() };
  view = homeOf([
    sw("aabbccddee01", "Kitchen"),
    sw("aabbccddee02", "Hall", { key: "trusted" }),
    sw("aabbccddee03", "Office", { key: "pending", wifi_pk: undefined }),
  ]);
  answer = () => json(view);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const call = { url: String(url), method: init.method ?? "GET", body: typeof init.body === "string" ? init.body : null };
    calls.push(call);
    // The page's own load of the access point history (tests/access-points.test.tsx): none here.
    if (call.url.endsWith("/networks/access-points")) {
      return json({ bridgeid: BRIDGE, start: "2026-11-23T15:00:00.000Z", hours: 720, now: "2026-12-23T14:30:00.000Z", names: {}, switches: [] });
    }
    return answer(call);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderPage() {
  render(<HomeWifi bridgeid={BRIDGE} label="Home" latest={LATEST} />);
  // First a GET, then (a switch can use home networks) the fast-poll `sync`.
  await waitFor(() => expect(calls.some((call) => call.url.endsWith("/networks/sync"))).toBe(true));
  await screen.findByRole("heading", { name: "Wi-Fi networks" });
}

const writes = () => calls.filter((call) => call.method !== "GET" && !call.url.endsWith("/sync"));

describe("HomeWifi: signal and drops in the Switches table", () => {
  const table = () => screen.getByRole("region", { name: "Switches on this Bridge" });

  it("has no Signal or Drops column while no switch reports them", async () => {
    await renderPage();
    expect(within(table()).queryByRole("columnheader", { name: "Signal" })).toBeNull();
    expect(within(table()).queryByRole("columnheader", { name: "Drops" })).toBeNull();
  });

  const row = (name: string) => within(table()).getByRole("button", { name: `Details of ${name}` }).closest("tr") as HTMLElement;
  const cells = (name: string) => within(row(name)).getAllByRole("cell");

  it("shows each switch's signal as an icon and numbers, its drops compact, and Not reported for the rest", async () => {
    const seenAt = new Date().toISOString();
    view = homeOf([
      sw("aabbccddee01", "Kitchen", { wifi_signal: { rssi: -76, drops: 2, reason: 200, uptimeMin: 180, txPower: null, txLimit: null, seenAt } }),
      sw("aabbccddee02", "Hall", { wifi_signal: { rssi: -50, drops: 0, reason: null, uptimeMin: 180, txPower: null, txLimit: null, seenAt } }),
      sw("aabbccddee03", "Office"),
    ]);
    await renderPage();
    expect(within(table()).getByRole("columnheader", { name: "Signal" })).toBeTruthy();
    // The icon carries the words; the cell shows the received dBm; weak is in the warning color.
    const weak = within(row("Kitchen")).getByRole("img", { name: "Weak · -76 dBm" });
    expect(weak.getAttribute("class")).toContain("text-warn");
    expect(cells("Kitchen").map((cell) => cell.textContent)).toContain("↓-76");
    // Drops: "2 · 3 h" for the eye, the full words for tooltips and screen readers.
    const drops = cells("Kitchen").find((cell) => cell.getAttribute("title")?.startsWith("2 in 3 h")) as HTMLElement;
    expect(drops.className).toContain("text-warn");
    expect(drops.getAttribute("title")).toBe("2 in 3 h · the last: lost the access point's beacon");
    expect(drops.querySelector("[aria-hidden='true']")?.textContent).toBe("2 · 3 h");
    expect(within(drops).getByText("2 in 3 h · the last: lost the access point's beacon").className).toContain("sr-only");
    expect(within(row("Hall")).getByRole("img", { name: "Strong · -50 dBm" })).toBeTruthy();
    expect(cells("Hall").map((cell) => cell.querySelector("[aria-hidden='true']")?.textContent)).toEqual(
      expect.arrayContaining(["↓-50", "0 · 3 h"]),
    );
    expect(cells("Office").filter((cell) => cell.textContent === "Not reported")).toHaveLength(2);
  });

  it("shows the transmit power next to the signal, and a battery limit as a warning", async () => {
    const seenAt = new Date().toISOString();
    view = homeOf([
      sw("aabbccddee01", "Kitchen", {
        wifi_signal: { rssi: -42, drops: 1, reason: 6, uptimeMin: 180, txPower: 8.5, txLimit: 14, seenAt },
      }),
    ]);
    await renderPage();
    expect(within(row("Kitchen")).getByText("↓-42 ↑8.5")).toBeTruthy();
    expect(within(row("Kitchen")).getByText("max 14").className).toContain("text-warn");
    expect(within(row("Kitchen")).getByRole("img", { name: "Strong · -42 dBm · transmits at 8.5 dBm · limited to 14 dBm on battery" })).toBeTruthy();
  });

  it("says how old a report is, in the signal's words, once it is older than an idle check-in", async () => {
    const seenAt = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
    view = homeOf([sw("aabbccddee01", "Kitchen", { wifi_signal: { rssi: -60, drops: 0, reason: null, uptimeMin: 600, txPower: null, txLimit: null, seenAt } })]);
    await renderPage();
    expect(within(row("Kitchen")).getByRole("img", { name: "Strong · -60 dBm · reported 3 h ago" })).toBeTruthy();
    expect(within(row("Kitchen")).getByText("· 3 h ago")).toBeTruthy();  // visible too, for touch
  });

  it("sorts by any column from its header, which says so", async () => {
    const seenAt = new Date().toISOString();
    const signal = (rssi: number, drops: number) => ({ wifi_signal: { rssi, drops, reason: null, uptimeMin: 180, txPower: null, txLimit: null, seenAt } });
    view = homeOf([sw("aabbccddee01", "Kitchen", signal(-50, 0)), sw("aabbccddee02", "Hall", signal(-80, 2)), sw("aabbccddee03", "Office")]);
    await renderPage();
    const names = () => within(table()).getAllByRole("button", { name: /^Details of/ }).map((button) => button.getAttribute("aria-label")?.slice(11));
    const header = (name: string) => within(table()).getByRole("columnheader", { name });
    expect(names()).toEqual(["Hall", "Kitchen", "Office"]);
    expect(header("Switch").getAttribute("aria-sort")).toBe("ascending");
    fireEvent.click(within(table()).getByRole("button", { name: "Details of Office" }));
    fireEvent.click(within(header("Drops")).getByRole("button"));
    expect(names()).toEqual(["Hall", "Kitchen", "Office"]);
    expect(header("Drops").getAttribute("aria-sort")).toBe("descending");
    expect(header("Switch").getAttribute("aria-sort")).toBeNull();
    fireEvent.click(within(header("Drops")).getByRole("button"));
    expect(names()).toEqual(["Kitchen", "Hall", "Office"]);
    expect(within(table()).getByRole("button", { name: "Details of Office" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("starts with the networks: no introduction and no note under the cards", async () => {
    await renderPage();
    expect(screen.queryByText(/Passwords are sealed in this browser|2\.4 GHz only/)).toBeNull();
  });

  it("shows the network in use as its role chip, with the name beside it", async () => {
    view = homeOf([sw("aabbccddee01", "Kitchen")]);  // on Primary · Casa
    await renderPage();
    const chip = within(row("Kitchen")).getByText("Primary");
    expect(chip.className).toContain("rounded-full");
    expect(within(row("Kitchen")).getByText("Casa").className).toContain("text-muted");
  });
});

describe("HomeWifi: the key of each switch as an icon", () => {
  const table = () => screen.getByRole("region", { name: "Switches on this Bridge" });
  const row = (name: string) => within(table()).getByRole("button", { name: `Details of ${name}` }).closest("tr") as HTMLElement;
  const icon = (name: string) => row(name).querySelector("svg[data-key]") as SVGElement;
  const shield = (svg: SVGElement) => svg.querySelector("path") as SVGPathElement;

  beforeEach(() => {
    view = homeOf([
      sw("aabbccddee01", "Kitchen"),
      sw("aabbccddee02", "Hall", { key: "trusted" }),
      sw("aabbccddee03", "Office", { key: "none", wifi_pk: undefined }),
      sw("aabbccddee04", "Garage", { blocked: true }),
      sw("aabbccddee05", "Porch", { conflict: "key" }),
      sw("aabbccddee06", "Attic", { key: "pending", wifi_pk: undefined }),
    ]);
  });

  it("tells confirmed, trusted and none apart by shape, each with its name", async () => {
    await renderPage();
    // Confirmed over USB: a solid green shield with a check.
    const confirmed = within(row("Kitchen")).getByRole("img", { name: "Confirmed over USB" });
    expect(confirmed).toBe(icon("Kitchen"));
    expect(confirmed.getAttribute("data-key")).toBe("confirmed");
    expect(shield(icon("Kitchen")).getAttribute("fill")).toBe("currentColor");
    expect(icon("Kitchen").querySelectorAll("path")).toHaveLength(2);
    expect(icon("Kitchen").parentElement?.className).toContain("text-ok");
    // Trusted on first use: the same shield in outline, still green, still checked.
    const trusted = within(row("Hall")).getByRole("img", { name: "Trusted on first use" });
    expect(trusted.getAttribute("data-key")).toBe("trusted");
    expect(shield(icon("Hall")).getAttribute("fill")).toBe("none");
    expect(icon("Hall").querySelectorAll("path")).toHaveLength(2);
    expect(icon("Hall").parentElement?.className).toContain("text-ok");
    // None yet: a gray shield with nothing in it.
    const none = within(row("Office")).getByRole("img", { name: "None yet" });
    expect(none.getAttribute("data-key")).toBe("none");
    expect(icon("Office").querySelectorAll("path")).toHaveLength(1);
    expect(icon("Office").parentElement?.className).toContain("text-muted");
    expect(icon("Office").parentElement?.getAttribute("title")).toBe("None yet");
  });

  it("shows a blocked switch as a red shield with a cross, and one that needs a look as a red sign that links to it", async () => {
    await renderPage();
    const blocked = within(row("Garage")).getByRole("img", { name: "Blocked" });
    expect(blocked.getAttribute("data-key")).toBe("blocked");
    expect(icon("Garage").parentElement?.className).toContain("text-danger");
    for (const [name, words] of [["Porch", "New key reported · review"], ["Attic", "Unconfirmed key · review"]]) {
      const link = within(row(name)).getByRole("link", { name: words });
      expect(link.getAttribute("href")).toBe(`/switches/${view.switches.find((item) => item.label === name)?.mac}`);
      expect(link.className).toContain("text-danger");
      expect(link.querySelector("svg")?.getAttribute("data-key")).toBe("alert");
    }
  });

  it("keeps the alerts above the table, and explains the icons under it", async () => {
    await renderPage();
    expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([
      "Garage: blocked. It gets no Wi-Fi changes until it is set up again over USB. Review it",
      "Porch: it came back with a different Wi-Fi key. It gets no Wi-Fi changes until you choose. Review it",
      "Attic: it reported a Wi-Fi key the console hasn't confirmed. It gets no Wi-Fi changes until you choose. Review it",
    ]);
    const legend = within(table()).getByText("Key:").parentElement as HTMLElement;
    expect(legend.textContent).toBe(
      "Key:confirmed over USBtrusted on first usenone yetneeds a look: no Wi-Fi changes until you review itblocked: no longer syncs with the console",
    );
    expect([...legend.querySelectorAll("svg")].map((svg) => svg.getAttribute("data-key"))).toEqual(["confirmed", "trusted", "none", "alert", "blocked"]);
    // The legend's icons are decoration: the words beside them say it.
    expect(within(legend).queryByRole("img")).toBeNull();
  });

  it("adds the signal's signs to the legend once a switch reports its signal", async () => {
    view = homeOf([sw("aabbccddee01", "Kitchen", { wifi_signal: { rssi: -60, drops: 0, reason: null, uptimeMin: 60, txPower: null, txLimit: null, seenAt: new Date().toISOString() } })]);
    await renderPage();
    const signs = within(table()).getByText("Signal:").parentElement as HTMLElement;
    expect(signs.textContent).toBe("Signal: strong fair weak↓ received · ↑ transmit power (Round), dBm · max: the limit on batteryDrops: since the switch started");
    // The three icons differ by how many arcs are lit; weak also wears the warning color.
    expect(signs.querySelectorAll("svg")).toHaveLength(3);
    expect([...signs.querySelectorAll("svg")].map((svg) => svg.getAttribute("class")?.includes("text-warn"))).toEqual([false, false, true]);
  });
});

describe("HomeWifi: a send form", () => {
  it("lists each switch that gets a copy with its key state, and names the one that won't", async () => {
    await renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Add a backup network" }));
    const list = screen.getByRole("list", { name: "Switches that get it" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Kitchen — Confirmed over USB",
      "Hall — Trusted on first use",
    ]);
    expect(screen.getByText(/This switch won't get it/).parentElement?.textContent).toContain("Office: key not confirmed");
  });

  it("seals only for the listed switches, each copy opens to the password, and the field is cleared after", async () => {
    await renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Add a backup network" }));
    fireEvent.change(screen.getByLabelText("Network name"), { target: { value: "Phone" } });
    const password = screen.getByLabelText("Password for Phone") as HTMLInputElement;
    fireEvent.change(password, { target: { value: PASSWORD } });
    answer = (call) => json(call.method === "POST" && call.url.endsWith("/networks") ? { ...view, skipped: ["aabbccddee03"] } : view);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send to 2 switches" })));
    await waitFor(() => expect(writes()).toHaveLength(1));
    const write = writes()[0];
    expect(write.url).toBe(`/api/bridges/${BRIDGE}/networks`);
    expect(write.body).not.toContain(PASSWORD);
    const body = JSON.parse(write.body!) as { role: string; ssid: string; seals: Record<string, { wifi_pk: string; sealed: string }> };
    expect(body.role).toBe("backup");
    expect(body.ssid).toBe("Phone");
    expect(Object.keys(body.seals).sort()).toEqual(["aabbccddee01", "aabbccddee02"]);
    for (const [mac, seal] of Object.entries(body.seals)) {
      expect(seal.wifi_pk).toBe(keys[mac].wifiPk);
      expect(await referenceOpen(seal.sealed, keys[mac].privateKey, keys[mac].raw, mac, "backup", "Phone")).toBe(PASSWORD);
    }
    await screen.findByText(/Phone was sealed for 2 switches and is on its way/);
    expect(password.value).toBe("");
  });

  it("a form closed while sealing sends nothing", async () => {
    await renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Add a backup network" }));
    fireEvent.change(screen.getByLabelText("Network name"), { target: { value: "Phone" } });
    const password = screen.getByLabelText("Password for Phone") as HTMLInputElement;
    fireEvent.change(password, { target: { value: PASSWORD } });
    // Hold the re-read so the send is provably under way when the owner cancels.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    answer = async (call) => {
      if (call.method === "GET") await held;
      return json(view);
    };
    const gets = calls.filter((call) => call.method === "GET").length;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send to 2 switches" })));
    expect(screen.getByRole("button", { name: "Sealing and sending…" })).toBeTruthy();
    expect(calls.filter((call) => call.method === "GET").length).toBe(gets + 1);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(password.value).toBe("");
    // The re-read answers after Cancel: nothing may be sealed or sent.
    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(writes()).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Add a backup network" })).toBeTruthy();
  });
});

describe("HomeWifi: data from an earlier load", () => {
  it("keeps the last data and says so when a refresh fails", async () => {
    answer = (call) => (call.url.endsWith("/sync") ? json({ error: "busy" }, 503) : json(view));
    await renderPage();
    const note = await screen.findByText(/Showing what loaded last/);
    expect(note.getAttribute("role")).toBe("status");
    expect(note.textContent).toContain("Couldn't load this home's Wi-Fi networks");
    // The data from the first load is still on screen.
    expect(screen.getByRole("button", { name: "Details of Kitchen" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a backup network" })).toBeTruthy();
  });
});

// PR 2: NEW-A (freeze, re-read, shrink), TIN-1534 #3 (Tomas's rule), NEW-C (seal errors), F2.
describe("HomeWifi: the send re-reads the switches and sends only to unchanged targets", () => {
  async function openBackupForm() {
    await renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Add a backup network" }));
    fireEvent.change(screen.getByLabelText("Network name"), { target: { value: "Phone" } });
    const password = screen.getByLabelText("Password for Phone") as HTMLInputElement;
    fireEvent.change(password, { target: { value: PASSWORD } });
    return password;
  }

  it("reads the networks (GET) after Send is pressed and before anything is written", async () => {
    await openBackupForm();
    const before = calls.length;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send to 2 switches" })));
    await waitFor(() => expect(writes()).toHaveLength(1));
    const after = calls.slice(before).map((call) => `${call.method} ${call.url}`);
    expect(after[0]).toBe(`GET /api/bridges/${BRIDGE}/networks`);
    expect(after[1]).toBe(`POST /api/bridges/${BRIDGE}/networks`);
  });

  it("a switch whose key changed since the form opened gets nothing, and is named", async () => {
    await openBackupForm();
    const rekeyed = await switchKeys();
    const changed = homeOf([view.switches[0], { ...view.switches[1], wifi_pk: rekeyed.wifiPk }, view.switches[2]]);
    answer = (call) => json(call.method === "GET" ? changed : { ...changed, skipped: [] });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send to 2 switches" })));
    await waitFor(() => expect(writes()).toHaveLength(1));
    const seals = JSON.parse(writes()[0].body!).seals as Record<string, { wifi_pk: string }>;
    expect(Object.keys(seals)).toEqual(["aabbccddee01"]);
    expect(seals.aabbccddee01.wifi_pk).toBe(keys.aabbccddee01.wifiPk);
    await screen.findByText(/Phone was sealed for 1 switch and is on its way\. Hall changed since the form opened and got nothing\./);
  });

  it("when the re-read fails, nothing is sent and the password stays", async () => {
    const password = await openBackupForm();
    answer = (call) => (call.method === "GET" ? json({ error: "busy" }, 503) : json(view));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send to 2 switches" })));
    await screen.findByText("Couldn't check the switches' latest state. Nothing was sent.");
    expect(writes()).toHaveLength(0);
    expect(password.value).toBe(PASSWORD);
  });

  it("a later load never adds a switch to an open form: it says to reopen it", async () => {
    keys.aabbccddee04 = await switchKeys();
    await openBackupForm();
    view = homeOf([...view.switches, sw("aabbccddee04", "Desk")]);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await screen.findByText("Desk can take it now: close the form and open it again to include it.");
    expect(screen.getByRole("button", { name: "Send to 2 switches" })).toBeTruthy();
  });
});

describe("HomeWifi: a change when switches are on different networks (Tomas, 2026-12-17)", () => {
  beforeEach(async () => {
    keys.aabbccddee03 = await switchKeys();
    const casa = [{ id: "c1", role: "primary" as const, next: false, ssid: "Casa", delivered: true }];
    view = homeOf([
      sw("aabbccddee01", "Kitchen", { networks: casa, net_in_use: { id: "c1", role: "primary", next: false, ssid: "Casa" } }),
      sw("aabbccddee02", "Hall", { networks: casa, net_in_use: { id: "c1", role: "primary", next: false, ssid: "Casa" } }),
      sw("aabbccddee03", "Office", {
        key: "confirmed",
        wifi_pk: keys.aabbccddee03.wifiPk,
        networks: [{ id: "u5", role: "primary", next: false, ssid: "Casa2", delivered: true }],
        net_in_use: { id: "u5", role: "primary", next: false, ssid: "Casa2" },
      }),
    ]);
    view.roles.primary.current = [
      { ssid: "Casa", switches: 2, delivered: 2 },
      { ssid: "Casa2", switches: 1, delivered: 1 },
    ];
  });

  it("sends only to the switches on Casa and names the one that keeps Casa2, in the form and after", async () => {
    await renderPage();
    // The owner picks the network before the form opens; the card's own (console) network first.
    const buttons = (await screen.findAllByRole("button", { name: /^Prepare a password change/ })).map((b) => b.textContent);
    expect(buttons).toEqual(["Prepare a password change for Casa", "Prepare a password change for Casa2"]);
    fireEvent.click(screen.getByRole("button", { name: "Prepare a password change for Casa" }));
    expect(screen.getByRole("heading", { name: "Change the password of Casa" })).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Switches that get it" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Kitchen — Confirmed over USB",
      "Hall — Confirmed over USB",
    ]);
    expect(screen.getByText("Office keeps Casa2")).toBeTruthy();
    expect(screen.queryByText("Which network are you changing?")).toBeNull();
    fireEvent.change(screen.getByLabelText("New password for Casa"), { target: { value: PASSWORD } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send to 2 switches" })));
    await waitFor(() => expect(writes()).toHaveLength(1));
    const body = JSON.parse(writes()[0].body!) as { role: string; ssid: string; seals: Record<string, unknown> };
    expect(body).toMatchObject({ role: "primary", ssid: "Casa" });
    expect(Object.keys(body.seals).sort()).toEqual(["aabbccddee01", "aabbccddee02"]);
    await screen.findByText(/The new password for Casa was sealed for 2 switches and is on its way\. Office keeps Casa2\./);
  });
});

describe("HomeWifi: picking the minority network, and forms that stay what they were opened for", () => {
  it("Prepare a password change for Casa2 goes only to the switch on Casa2", async () => {
    keys.aabbccddee03 = await switchKeys();
    view = homeOf([
      sw("aabbccddee01", "Kitchen", { networks: [{ id: "c1", role: "primary", next: false, ssid: "Casa", delivered: true }] }),
      sw("aabbccddee03", "Office", { networks: [{ id: "u5", role: "primary", next: false, ssid: "Casa2", delivered: true }] }),
    ]);
    view.roles.primary.current = [{ ssid: "Casa", switches: 1, delivered: 1 }];
    await renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Prepare a password change for Casa2" }));
    expect(screen.getByText("Kitchen keeps Casa")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("New password for Casa2"), { target: { value: PASSWORD } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send to 1 switch" })));
    await waitFor(() => expect(writes()).toHaveLength(1));
    const body = JSON.parse(writes()[0].body!) as { ssid: string; seals: Record<string, unknown> };
    expect(body.ssid).toBe("Casa2");
    expect(Object.keys(body.seals)).toEqual(["aabbccddee03"]);
  });

  it("a change whose targets have no network of the role keeps the name it opened with", async () => {
    // Only Office (unconfirmed key) holds the secondary; Kitchen and Hall have none.
    view.switches[2] = { ...view.switches[2], networks: [...view.switches[2].networks, { id: "u6", role: "secondary", next: false, ssid: "OfficeWiFi", delivered: true }] };
    view.roles.secondary.current = [{ ssid: "OfficeWiFi", switches: 1, delivered: 1 }];
    await renderPage();
    const card = (await screen.findByText("OfficeWiFi")).closest("article")!;
    fireEvent.click(within(card as HTMLElement).getByRole("button", { name: "Prepare a password change" }));
    expect(screen.getByRole("heading", { name: "Change the password of OfficeWiFi" })).toBeTruthy();
    // A later load names another secondary on the card: the open form doesn't follow it.
    view = { ...view, roles: { ...view.roles, secondary: { current: [{ ssid: "AttackerNet", switches: 1, delivered: 1 }], next: null } } };
    const before = calls.length;
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(calls.length).toBeGreaterThan(before));
    expect(screen.getByRole("heading", { name: "Change the password of OfficeWiFi" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("New password for OfficeWiFi"), { target: { value: PASSWORD } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send to 2 switches" })));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(JSON.parse(writes()[0].body!).ssid).toBe("OfficeWiFi");
  });

  it("an add sends nothing once a switch got a network of that role while the form was open", async () => {
    await renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Add a secondary network" }));
    fireEvent.change(screen.getByLabelText("Network name"), { target: { value: "Downstairs" } });
    fireEvent.change(screen.getByLabelText("Password for Downstairs"), { target: { value: PASSWORD } });
    const later = homeOf([
      { ...view.switches[0], networks: [...view.switches[0].networks, { id: "u2", role: "secondary", next: false, ssid: "Upstairs", delivered: true }] },
      view.switches[1],
      view.switches[2],
    ]);
    answer = () => json(later);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send to 2 switches" })));
    await screen.findByText(
      "This home has a secondary network now: a switch got one while this form was open. Nothing was sent. Close the form and open it again.",
    );
    expect(writes()).toHaveLength(0);
  });

  it("re-enter sends only while the switch still has to re-enter that item", async () => {
    view.switches[1] = { ...view.switches[1], reenter: [{ id: "c7", role: "backup", next: false, ssid: "Phone" }] };
    await renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Re-enter the password" }));
    fireEvent.change(screen.getByLabelText("Password for Phone"), { target: { value: PASSWORD } });
    fireEvent.change(screen.getByLabelText("Type it again"), { target: { value: PASSWORD } });
    const later = homeOf([view.switches[0], { ...view.switches[1], reenter: [] }, view.switches[2]]);
    answer = () => json(later);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send to 1 switch" })));
    await screen.findByText("Nothing was sent: Hall changed since you opened this form. Close the form and open it again.");
    expect(writes()).toHaveLength(0);
  });
});

describe("HomeWifi: seal errors (NEW-C)", () => {
  it("network_in_use on the backup: who is on what, nothing sent, no 'prepare a change'", async () => {
    view.roles.backup.current = [{ ssid: "Phone", switches: 1, delivered: 1 }];
    view.switches[0] = {
      ...view.switches[0],
      networks: [...view.switches[0].networks, { id: "c7", role: "backup", next: false, ssid: "Phone", delivered: true }],
      net_in_use: { id: "c7", role: "backup", next: false, ssid: "Phone" },
    };
    await renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Replace" }));
    fireEvent.change(screen.getByLabelText("Network name"), { target: { value: "Phone2" } });
    fireEvent.change(screen.getByLabelText("Password for Phone2"), { target: { value: PASSWORD } });
    answer = (call) => (call.method === "PUT" ? json({ error: "network_in_use", switches: ["aabbccddee01"] }, 409) : json(view));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send to 2 switches" })));
    const alert = await screen.findByText(/right now, so it can't be given this network yet/);
    expect(alert.textContent).toBe("Kitchen is on Phone right now, so it can't be given this network yet. Nothing was sent.");
  });

  it("invalid_origin asks to reload the page", async () => {
    await renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Add a backup network" }));
    fireEvent.change(screen.getByLabelText("Network name"), { target: { value: "Phone" } });
    fireEvent.change(screen.getByLabelText("Password for Phone"), { target: { value: PASSWORD } });
    answer = (call) => (call.method === "POST" && !call.url.endsWith("/sync") ? json({ error: "invalid_origin" }, 403) : json(view));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send to 2 switches" })));
    await screen.findByText("Couldn't send it: the console didn't accept it from this page. Reload the page.");
  });

  it("a switch the seals route left out (in_use) is named as having got nothing", async () => {
    // Kitchen holds the backup c7; Hall doesn't have it: "Send to 1 more switch". Between the
    // re-read and the PUT, Hall joined a backup of its own (OldPhone): the route leaves it out.
    view.roles.backup.current = [{ ssid: "Phone", switches: 1, delivered: 1 }];
    view.switches[0] = {
      ...view.switches[0],
      networks: [...view.switches[0].networks, { id: "c7", role: "backup", next: false, ssid: "Phone", delivered: true }],
    };
    const raced = {
      ...view,
      switches: view.switches.map((item) =>
        item.mac === "aabbccddee02" ? { ...item, net_in_use: { id: "u8", role: "backup" as const, next: false, ssid: "OldPhone" } } : item,
      ),
    };
    await renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Send to 1 more switch" }));
    fireEvent.change(screen.getByLabelText("Password for Phone"), { target: { value: PASSWORD } });
    fireEvent.change(screen.getByLabelText("Type it again"), { target: { value: PASSWORD } });
    answer = (call) => (call.method === "PUT" ? json({ ...raced, skipped: ["aabbccddee02"], in_use: ["aabbccddee02"] }) : json(view));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send to 1 switch" })));
    await screen.findByText(/Phone reached no switch\. Hall got nothing: it is on a backup network right now that this would take away\./);
  });
});

describe("HomeWifi: names only switches reported (F2)", () => {
  it("marks a network only boards reported, and writes out hidden characters", async () => {
    view.switches = view.switches.map((item) => ({
      ...item,
      networks: [{ id: "u1", role: "primary" as const, next: false, ssid: "Casa‮evil", delivered: true }],
    }));
    view.roles.primary.current = [{ ssid: "Casa‮evil", switches: 3, delivered: 3 }];
    await renderPage();
    expect(await screen.findByText("Casa[U+202E]evil")).toBeTruthy();
    expect(screen.getByText("Reported by your switches: set over USB, not from this page.")).toBeTruthy();
  });
});
