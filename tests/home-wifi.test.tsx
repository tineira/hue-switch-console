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
