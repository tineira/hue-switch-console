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
    fireEvent.click(screen.getByRole("button", { name: "Send to 2 switches" }));
    // Sealing is still running (WebCrypto is async): the owner closes the form.
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(password.value).toBe("");
    // Give any late seal the time to finish; it must not reach the console.
    await act(async () => {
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
    expect(screen.getByRole("link", { name: "Kitchen" })).toBeTruthy();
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
  beforeEach(() => {
    const casa = [{ id: "c1", role: "primary" as const, next: false, ssid: "Casa", delivered: true }];
    view = homeOf([
      sw("aabbccddee01", "Kitchen", { networks: casa, net_in_use: { id: "c1", role: "primary", next: false, ssid: "Casa" } }),
      sw("aabbccddee02", "Hall", { networks: casa, net_in_use: { id: "c1", role: "primary", next: false, ssid: "Casa" } }),
      sw("aabbccddee03", "Office", {
        key: "confirmed",
        wifi_pk: "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA",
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
    fireEvent.click(await screen.findByRole("button", { name: "Prepare a password change" }));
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
