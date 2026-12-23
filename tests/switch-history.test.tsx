// @vitest-environment jsdom
// What a switch's row opens to on the Wi-Fi networks page (TIN-2000): its shares, its charts and
// their one readout, and what it says when there is nothing to draw.

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apColor, stampText, windowText } from "@/app/switches/networks/[bridgeid]/over-time-layout";
import { SwitchHistory, dropsSentence, keyNote, type HistoryLoad } from "@/app/switches/networks/[bridgeid]/switch-history";
import type { HomeSwitch } from "@/lib/wifi-api";
import { apSlots, presetWindow, type ApHistory, type ApHourRow, type HistoryWindow, type SwitchHistory as Hours, type TxHourRow } from "@/lib/wifi-history";

afterEach(cleanup);

const MAC = "aabbccddee01";
const DAY = presetWindow("24h");

function sw(extra: Partial<HomeSwitch> = {}): HomeSwitch {
  return {
    mac: MAC, label: "Study", product: "round", firmware: "0.19.0", wifi_capable: true, key: "confirmed",
    wifi_pk: undefined, fingerprint: null, pending_fingerprint: null, conflict: null, blocked: false,
    net_in_use: null, net_in_use_since: null,
    wifi_signal: { rssi: -72, drops: 11, reason: 3, uptimeMin: 6 * 1440, txPower: 14, txLimit: 14, seenAt: "2026-12-23T14:20:00.000Z" },
    reports_access_points: true, access_point: { ap: "a1b2c3", name: "Living room", signal: -72, seen_at: "2026-12-23T14:20:00.000Z" },
    networks: [], reenter: [],
    ...extra,
  } as HomeSwitch;
}

/** The last day: two thirds of each hour on a1b2c3 at -72 dBm, a third on 0d0e0f at -58. */
const apHours = (): ApHourRow[] =>
  Array.from({ length: 24 }, (_, i) => 696 + i).flatMap((h): ApHourRow[] => [
    [h, "a1b2c3", 2400, 2400 * 72],
    [h, "0d0e0f", 1200, 1200 * 58],
  ]);

/** 20 dBm, then 14 with a battery limit of 14 for the last six hours. */
const txHours = (): TxHourRow[] => Array.from({ length: 24 }, (_, i): TxHourRow => [696 + i, i < 18 ? 20 : 14, i < 18 ? null : 14]);

function history(hours: Partial<Hours> = {}): ApHistory {
  return {
    bridgeid: "B1",
    start: "2026-11-23T15:00:00.000Z",
    hours: 720,
    now: "2026-12-23T14:30:00.000Z",
    names: { a1b2c3: "Living room" },
    switches: [{ mac: MAC, ap_hours: apHours(), tx_hours: txHours(), ...hours }],
  };
}

const ready = (data: ApHistory): HistoryLoad => ({ status: "ready", history: data, slots: apSlots(data) });

function show(item: HomeSwitch, load: HistoryLoad, win: HistoryWindow = DAY) {
  const on = { window: vi.fn(), show: vi.fn(), retry: vi.fn() };
  render(<SwitchHistory item={item} load={load} onRetry={on.retry} win={win} onWindow={on.window} onShow={on.show} />);
  return on;
}

const slider = () => screen.getByRole("slider", { name: "Point in time on the charts of Study" }) as HTMLInputElement;
const at = stampText;

describe("the texts of a window", () => {
  it("writes a time as month, day and 24-hour clock", () => {
    expect(stampText({ start: new Date(2026, 11, 16, 14, 0).toISOString() }, 0)).toBe("Dec 16, 14:00");
    expect(stampText({ start: new Date(2026, 0, 2, 7, 30).toISOString() }, 24)).toBe("Jan 3, 07:30");
  });

  it("says where it starts, where it ends and how long it is", () => {
    const data = history();
    expect(windowText(data, DAY)).toBe(`${at(data, 696)} – now · 24 hours`);
    expect(windowText(data, presetWindow("7d"))).toBe(`${at(data, 552)} – now · 7 days`);
    expect(windowText(data, { from: 600, to: 660 })).toBe(`${at(data, 600)} – ${at(data, 660)} · 2.5 days`);
  });
});

describe("an open row", () => {
  it("lists the share of time on each access point with its average signal", () => {
    const data = history();
    show(sw(), ready(data));
    const list = screen.getByRole("list", { name: "Time of Study on each access point" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Living roomFair · -72 dBm avg67%",
      "0d0e0fStrong · -58 dBm avg33%",
    ]);
    // An access point without a name shows its id in the mono face, and its full name on hover.
    expect(within(list).getByText("0d0e0f").className).toContain("font-mono");
    expect(within(list).getByText("Living room").getAttribute("title")).toBe("Living room");
    expect(screen.getByText(`${at(data, 696)} – now · 24 hours`)).toBeTruthy();
  });

  it("gives each access point its color of the page, and no Wi-Fi its own gray", () => {
    const slots = apSlots(history());
    // Slots go by id: 0d0e0f before a1b2c3.
    expect(apColor(slots, "0d0e0f")).toBe("var(--ap-0)");
    expect(apColor(slots, "a1b2c3")).toBe("var(--ap-1)");
    expect(apColor(slots, "ffffff")).toBe("var(--ap-neutral)");
    expect(apColor(slots, "other")).toBe("var(--ap-neutral)");
    expect(apColor(slots, "none")).toBe("var(--ap-none)");
  });

  it("marks the window's preset as pressed, and none for any other window", () => {
    const on = show(sw(), ready(history()));
    const group = screen.getByRole("group", { name: "Time shown" });
    expect(within(group).getAllByRole("button").map((b) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([
      ["24 hours", "true"],
      ["7 days", "false"],
      ["30 days", "false"],
    ]);
    fireEvent.click(within(group).getByRole("button", { name: "30 days" }));
    expect(on.window).toHaveBeenCalledWith(presetWindow("30d"));
    cleanup();
    show(sw(), ready(history()), { from: 600, to: 700 });
    expect(within(screen.getByRole("group", { name: "Time shown" })).queryByRole("button", { pressed: true })).toBeNull();
  });

  it("Show in the diagram asks the page for this switch", () => {
    const on = show(sw(), ready(history()));
    fireEvent.click(screen.getByRole("button", { name: "Show Study in the diagram" }));
    expect(on.show).toHaveBeenCalledTimes(1);
  });

  it("describes both charts in words", () => {
    const data = history();
    show(sw(), ready(data));
    expect(screen.getByRole("img", { name: new RegExp("^Access point and signal of Study, .* · 24 hours\\. Of 24 steps, mostly on Living room in 24\\. Signal -67 dBm\\.$") })).toBeTruthy();
    expect(screen.getByRole("img", { name: /^Transmit power of Study, .*\. From 14 dBm to 20 dBm\. Limited on battery to 14 dBm in 6 of 24 steps\.$/ })).toBeTruthy();
    expect(screen.getByText("Signal, average per hour")).toBeTruthy();
    expect(screen.getByText("Transmit power, highest per hour, dBm")).toBeTruthy();
    expect(screen.getByText("The most it transmits on battery, learned after drops")).toBeTruthy();
  });

  it("says the step length of a longer window", () => {
    show(sw(), ready(history()), presetWindow("7d"));
    expect(screen.getByText("Signal, average every 2 h")).toBeTruthy();
    expect(screen.getByText("Transmit power, highest every 2 h, dBm")).toBeTruthy();
  });

  it("reads one point in time on both charts with the keyboard", () => {
    const data = history();
    show(sw(), ready(data));
    const input = slider();
    expect(input.getAttribute("aria-valuetext")).toBe("Now. Use the arrow keys to read a point in time.");
    fireEvent.focus(input);
    // Focus starts at the last step: the running hour.
    const last = `${at(data, 719)} · Living room · Strong · -67 dBm`;
    expect(input.getAttribute("aria-valuetext")).toBe(`${last} · Transmit power: 14 dBm · limited to 14 dBm on battery`);
    expect(screen.getByText(last)).toBeTruthy();
    expect(screen.getByText("Transmit power: 14 dBm · limited to 14 dBm on battery")).toBeTruthy();
    fireEvent.change(input, { target: { value: "3" } });
    expect(screen.getByText(`${at(data, 699)} · Living room · Strong · -67 dBm`)).toBeTruthy();
    expect(screen.getByText("Transmit power: 20 dBm")).toBeTruthy();
    fireEvent.blur(input);
    expect(screen.getByText("Signal, average per hour")).toBeTruthy();
    expect(screen.getByText("Transmit power, highest per hour, dBm")).toBeTruthy();
  });

  it("keeps the keyboard on the charts when a refresh only renumbers the window, and starts over", () => {
    const data = history();
    const props = { item: sw(), onRetry: vi.fn(), onWindow: vi.fn(), onShow: vi.fn() };
    const { rerender } = render(<SwitchHistory {...props} load={ready(data)} win={{ from: 690, to: 714 }} />);
    slider().focus();
    fireEvent.change(slider(), { target: { value: "3" } });
    expect(slider().getAttribute("aria-valuetext")).toContain(at(data, 693));
    // An hour later the same dates are one hour earlier in the history.
    const later = { ...data, start: "2026-11-23T16:00:00.000Z", now: "2026-12-23T15:30:00.000Z" };
    rerender(<SwitchHistory {...props} load={ready(later)} win={{ from: 689, to: 713 }} />);
    expect(document.activeElement).toBe(slider());
    expect(screen.getByText("Signal, average per hour")).toBeTruthy();
  });

  it("says since when it has data, when the window starts before that", () => {
    const data = history();
    show(sw(), ready(data), presetWindow("7d"));
    expect(screen.getByText(new RegExp(`· 7 days · Data since ${at(data, 696)}$`))).toBeTruthy();
    cleanup();
    show(sw(), ready(data));
    expect(screen.queryByText(/Data since/)).toBeNull();
  });

  it("tells no report from no Wi-Fi", () => {
    const rows: ApHourRow[] = [[700, "none", 3000, 0], [701, "a1b2c3", 3600, 3600 * 80]];
    const data = history({ ap_hours: rows, tx_hours: [] });
    show(sw(), ready(data));
    const input = slider();
    fireEvent.change(input, { target: { value: "4" } });
    expect(screen.getByText(`${at(data, 700)} · No Wi-Fi`)).toBeTruthy();
    fireEvent.change(input, { target: { value: "5" } });
    expect(screen.getByText(`${at(data, 701)} · Living room · Weak · -80 dBm`)).toBeTruthy();
    fireEvent.change(input, { target: { value: "6" } });
    expect(screen.getByText(`${at(data, 702)} · no report`)).toBeTruthy();
  });

  it("ends with the drops and what the key means", () => {
    show(sw(), ready(history()));
    expect(screen.getByText("11 Wi-Fi drops in the 6 days since it started. The last: the access point ended the connection.")).toBeTruthy();
    expect(screen.getByText("Its Wi-Fi key was confirmed over USB.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Rename|Name access point/ })).toBeNull();
  });
});

describe("transmit power in an open row", () => {
  it("has no chart for a Round without that history yet, and says so", () => {
    show(sw(), ready(history({ tx_hours: [] })));
    expect(screen.queryByRole("img", { name: /^Transmit power/ })).toBeNull();
    expect(screen.getByText("No transmit power history yet: the console keeps it from the switch's next reports on.")).toBeTruthy();
  });

  it("names the firmware for a Round that does not report it", () => {
    show(sw({ wifi_signal: { rssi: -60, drops: 0, reason: null, uptimeMin: 60, txPower: null, txLimit: null, seenAt: "2026-12-23T14:20:00.000Z" } }), ready(history({ tx_hours: [] })));
    expect(screen.getByText("No transmit power history: a Round reports it from firmware 0.18.0.")).toBeTruthy();
  });

  it("says nothing about it for a Simple", () => {
    show(sw({ product: "simple" }), ready(history({ tx_hours: [] })));
    expect(screen.queryByText(/transmit power/i)).toBeNull();
    expect(screen.getByRole("img", { name: /^Access point and signal of Study/ })).toBeTruthy();
  });

  it("is all there is for a switch that reports it but not its access points", () => {
    show(sw({ reports_access_points: false, access_point: null }), ready(history({ ap_hours: [] })));
    expect(screen.getByText("Transmit power over time")).toBeTruthy();
    expect(screen.getByText("Study doesn't report its access points: it needs Round 0.19.0 or later.")).toBeTruthy();
    expect(screen.getByRole("img", { name: /^Transmit power of Study/ })).toBeTruthy();
    expect(screen.queryByRole("img", { name: /^Access point and signal/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Show Study in the diagram" })).toBeNull();
  });
});

describe("an open row with nothing to draw", () => {
  it("waits for the history, with the drops and the key already there", () => {
    show(sw(), { status: "loading" });
    expect(screen.getByRole("status").textContent).toBe("Loading the history…");
    expect(screen.getByText(/^11 Wi-Fi drops/)).toBeTruthy();
  });

  it("says when the history could not load, and tries again", () => {
    const on = show(sw(), { status: "error", text: "Couldn't load the access point history: the console had a problem." });
    expect(screen.getByText(/Couldn't load the access point history/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(on.retry).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Its Wi-Fi key was confirmed over USB.")).toBeTruthy();
  });

  it("says a switch on older firmware reports none of it", () => {
    show(sw({ product: "simple", reports_access_points: false, access_point: null, wifi_signal: null, key: "none" }), ready(history({ ap_hours: [], tx_hours: [] })));
    expect(screen.getByText("Study doesn't report its access points: it needs Simple 0.11.0 or later.")).toBeTruthy();
    expect(screen.getByText("It has not reported a Wi-Fi key yet.")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Time shown" })).toBeNull();
    expect(screen.queryByRole("slider")).toBeNull();
  });

  it("says a switch that reports has no history yet, also one the history does not list", () => {
    show(sw(), ready({ ...history(), switches: [] }));
    expect(screen.getByText("Nothing in its history yet. It fills in as the switch checks in.")).toBeTruthy();
  });

  it("offers a longer time when the window has no reports", () => {
    show(sw({ product: "simple" }), ready(history({ ap_hours: [[100, "a1b2c3", 3600, 3600 * 60]], tx_hours: [] })));
    expect(screen.getByText("No reports in this time. Pick a longer one.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "30 days" })).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("shows a switch that never had Wi-Fi as that, not as silent", () => {
    const rows: ApHourRow[] = Array.from({ length: 24 }, (_, i): ApHourRow => [696 + i, "none", 3000, 0]);
    show(sw({ product: "simple" }), ready(history({ ap_hours: rows, tx_hours: [] })));
    const list = screen.getByRole("list", { name: "Time of Study on each access point" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["No Wi-Fi100%"]);
    expect(screen.getByText("It had no Wi-Fi in all the time it reported here.")).toBeTruthy();
    expect(screen.getByRole("img", { name: /Of 24 steps, mostly on No Wi-Fi in 24\.$/ })).toBeTruthy();
  });
});

describe("the drops and key sentences", () => {
  const signal = (drops: number | null, uptimeMin: number | null, reason: number | null = null) => ({ rssi: -60, drops, reason, uptimeMin, txPower: null, txLimit: null, seenAt: "2026-12-23T14:20:00.000Z" });

  it("counts the drops since the switch started", () => {
    expect(dropsSentence(null)).toBeNull();
    expect(dropsSentence(signal(null, 60))).toBeNull();
    expect(dropsSentence(signal(0, 12 * 1440))).toBe("No Wi-Fi drops in the 12 days since it started.");
    expect(dropsSentence(signal(1, 180, 200))).toBe("1 Wi-Fi drop in the 3 h since it started. The last: lost the access point's beacon.");
    expect(dropsSentence(signal(2, 0))).toBe("2 Wi-Fi drops since it started.");
  });

  it("says what each key state means", () => {
    expect(keyNote(sw({ key: "trusted" }))).toMatch(/^Its Wi-Fi key was trusted on first use\./);
    expect(keyNote(sw({ conflict: "key" }))).toMatch(/^It came back with a different Wi-Fi key\./);
    expect(keyNote(sw({ conflict: "firmware" }))).toMatch(/^It checked in with older firmware than before\./);
    expect(keyNote(sw({ key: "pending" }))).toMatch(/^It reported a Wi-Fi key the console hasn't confirmed\./);
    expect(keyNote(sw({ blocked: true }))).toMatch(/^Blocked\. Its buttons still work/);
    expect(keyNote(sw({ key: "none" }))).toBe("It has not reported a Wi-Fi key yet.");
  });
});
