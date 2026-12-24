// @vitest-environment jsdom
// What a switch's row opens to on the Wi-Fi networks page (TIN-2000): its shares, its charts and
// their one readout, and what it says when there is nothing to draw.

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apColor, momentText, stampText, windowText } from "@/app/switches/networks/[bridgeid]/over-time-layout";
import { SwitchHistory, dropsSentence, keyNote, type HistoryLoad } from "@/app/switches/networks/[bridgeid]/switch-history";
import type { ReportsLoad } from "@/app/switches/networks/[bridgeid]/use-switch-reports";
import type { SwitchReports } from "@/lib/switch-reports";
import type { ReactNode } from "react";
import type { HomeSwitch } from "@/lib/wifi-api";
import { apSlots, presetWindow, type ApHistory, type ApHourRow, type HistoryWindow, type SwitchHistory as Hours, type TxHourRow } from "@/lib/wifi-history";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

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

const NOW = Date.parse("2026-12-23T14:30:00.000Z");
const MIN = 60_000;
/** The console's answer for the last `hours`; without points, a console that kept no check-in yet. */
function reports(extra: Partial<SwitchReports> = {}, hours = 24): ReportsLoad {
  return {
    status: "ready",
    reports: {
      mac: MAC, from: new Date(NOW - hours * 60 * MIN).toISOString(), to: new Date(NOW).toISOString(), now: new Date(NOW).toISOString(),
      since: null, points: [], drops: [], restarts: [], has_battery: false, battery_full_at: null, ...extra,
    },
  };
}
const hoursOf = (win: HistoryWindow) => win.to - win.from;

function show(item: HomeSwitch, load: HistoryLoad, win: HistoryWindow = DAY, checkIns: ReportsLoad = reports({}, hoursOf(win))) {
  const on = { window: vi.fn(), retry: vi.fn() };
  render(<SwitchHistory item={item} load={load} reports={checkIns} onRetry={on.retry} win={win} onWindow={on.window} />);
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
    // To the minute: the last 24 hours, not since the start of an hour.
    expect(screen.getByText(`${momentText(NOW - 24 * 60 * MIN)} – now · 24 hours`)).toBeTruthy();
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
      ["3 hours", "false"],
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

  it("links to the switch's settings", () => {
    show(sw(), ready(history()));
    const link = screen.getByRole("link", { name: "Settings of Study" });
    expect([link.textContent, link.getAttribute("href")]).toEqual(["Switch settings", `/switches/${MAC}`]);
  });

  it("describes both charts in words", () => {
    show(sw(), ready(history()));
    expect(screen.getByRole("img", { name: /^Access point and signal of Study, .* · 24 hours\. Living room 98%, no report 2% of this time\. Signal -67 dBm\.$/ })).toBeTruthy();
    expect(screen.getByRole("img", { name: /^Transmit power of Study, .*: from 14 dBm to 20 dBm\. Limited on battery to 14 dBm in part of it\.$/ })).toBeTruthy();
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
    // Stop 0 is the half hour before the first report.
    fireEvent.change(input, { target: { value: "4" } });
    expect(screen.getByText(`${at(data, 699)} · Living room · Strong · -67 dBm`)).toBeTruthy();
    expect(screen.getByText("Transmit power: 20 dBm")).toBeTruthy();
    fireEvent.blur(input);
    expect(screen.getByText("Signal, average per hour")).toBeTruthy();
    expect(screen.getByText("Transmit power, highest per hour, dBm")).toBeTruthy();
  });

  it("keeps the keyboard and the moment being read when a refresh moves the charts along", () => {
    const props = { item: sw(), onRetry: vi.fn(), onWindow: vi.fn(), win: DAY };
    const data = history();
    const { rerender } = render(<SwitchHistory {...props} load={ready(data)} reports={reports()} />);
    slider().focus();
    fireEvent.change(slider(), { target: { value: "4" } });
    expect(slider().getAttribute("aria-valuetext")).toContain(at(data, 699));
    // An hour later the same hour has another number, and is another stop.
    const later = { ...data, start: "2026-11-23T16:00:00.000Z", now: "2026-12-23T15:30:00.000Z" };
    later.switches = [{ ...data.switches[0], ap_hours: apHours().map(([h, ...rest]): ApHourRow => [h - 1, ...rest]), tx_hours: [] }];
    const moved = new Date(NOW + 60 * MIN).toISOString();
    rerender(<SwitchHistory {...props} load={ready(later)} reports={reports({ from: new Date(NOW - 23 * 60 * MIN).toISOString(), to: moved, now: moved })} />);
    expect(document.activeElement).toBe(slider());
    expect(slider().getAttribute("aria-valuetext")).toContain(at(data, 699));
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
    fireEvent.change(input, { target: { value: "1" } });
    expect(screen.getByText(`${at(data, 700)} · No Wi-Fi`)).toBeTruthy();
    fireEvent.change(input, { target: { value: "2" } });
    expect(screen.getByText(`${at(data, 701)} · Living room · Weak · -80 dBm`)).toBeTruthy();
    fireEvent.change(input, { target: { value: "3" } });
    expect(screen.getByText(`${at(data, 702)} · no report`)).toBeTruthy();
  });

  it("ends with the drops and the key only when they need a look", () => {
    show(sw(), ready(history()));
    expect(screen.getByText("11 Wi-Fi drops in the 6 days since it started. The last: the access point ended the connection.")).toBeTruthy();
    expect(screen.queryByText(/Wi-Fi key/)).toBeNull();
    cleanup();
    show(sw({ key: "trusted", wifi_signal: { ...sw().wifi_signal!, drops: 0 } }), ready(history()));
    expect(screen.queryByText(/Wi-Fi drops?/)).toBeNull();
    expect(screen.getByText(/^Its Wi-Fi key was trusted on first use\./)).toBeTruthy();
  });
});

describe("the check-ins in an open row", () => {
  const H = 3600;
  /** Every 30 min, then every 30 s from 23 h on; on USB (no level) in the hour before that. */
  const checkIns = (extra: Partial<SwitchReports> = {}) =>
    reports({
      since: new Date(NOW - 20 * 60 * MIN).toISOString(),
      points: [
        [4 * H, 4.5 * H, -72, "a1b2c3", 14, 14, 21],
        [4.5 * H, 5 * H, -72, "a1b2c3", 14, 14, 20],
        [5 * H, 6 * H, -72, "a1b2c3", 20, null, 9],
        [22 * H, 23 * H, -47, "0d0e0f", 8.5, null, null],
        [23 * H, 23 * H + 30, -47, "0d0e0f", 8.5, null, 100],
        [23 * H + 30, 24 * H, -48, "0d0e0f", 8.5, null, 98],
      ],
      drops: [[5 * H, 2, 200]],
      restarts: [[22 * H, 1, "0.21.0"]],
      has_battery: true,
      battery_full_at: new Date(NOW - 60 * MIN).toISOString(),
      ...extra,
    });
  const stop = (n: number) => {
    fireEvent.change(slider(), { target: { value: String(n) } });
    return slider().getAttribute("aria-valuetext") ?? "";
  };

  it("take over from the hourly history at the first one kept", () => {
    show(sw(), ready(history()), DAY, checkIns());
    expect(screen.getByText(`Signal, average per hour until ${momentText(NOW - 20 * 60 * MIN)}`)).toBeTruthy();
    // Half an hour of nothing, the hours from 15:00 to 18:30, then the check-ins and the silence between them.
    expect(slider().max).toBe("11");
    expect(stop(4)).toMatch(/Living room · Fair · -67 dBm|Living room · Strong · -67 dBm/);
    expect(stop(5)).toContain(`${momentText(NOW - 20 * 60 * MIN)} · Living room · Fair · -72 dBm · Transmit power: 14 dBm · limited to 14 dBm on battery · Battery: 21%`);
  });

  it("read signal, power, battery and what happened at one moment", () => {
    show(sw(), ready(history()), DAY, checkIns());
    expect(stop(7)).toContain("Living room · Fair · -72 dBm · 2 Wi-Fi drops: lost the access point's beacon · Transmit power: 20 dBm · Battery: 9%");
    expect(screen.getByText("Battery: 9%").className).toContain("text-danger");
    expect(stop(8)).toContain("no report · Transmit power: no report · Battery: no report");
    expect(stop(9)).toContain("0d0e0f · Strong · -47 dBm · Restarted, now on 0.21.0 · Transmit power: 8.5 dBm · Battery: no report");
    expect(stop(10)).toContain("Battery: Full or on USB power");
  });

  it("draw the battery in its own color, and low levels in the warning and error colors", () => {
    show(sw(), ready(history()), DAY, checkIns());
    const chart = screen.getByRole("img", { name: /^Battery of Study, .*: from 9% to 100%\.$/ });
    expect([...chart.querySelectorAll("g")].map((g) => g.getAttribute("fill"))).toEqual(["var(--ok)", "var(--warn)", "var(--danger)"]);
    expect(screen.getByText(`Last at 100%: ${momentText(NOW - 60 * MIN)}`)).toBeTruthy();
  });

  it("mark drops and restarts across every chart, and count them", () => {
    show(sw(), ready(history()), DAY, checkIns());
    const marks = [...document.querySelectorAll("path[vector-effect]")].map((path) => [path.getAttribute("stroke"), path.getAttribute("d")]);
    expect(marks).toEqual(Array(3).fill([["var(--foreground)", "M916.67 0V100"], ["var(--danger)", "M208.33 0V100"]]).flat());
    expect(screen.getByText("2 Wi-Fi drops")).toBeTruthy();
    expect(screen.getByText("1 restart")).toBeTruthy();
    expect(screen.getByRole("img", { name: /^Access point and signal .* 2 Wi-Fi drops, 1 restart\.$/ })).toBeTruthy();
  });

  it("have no battery chart for a switch that never reported a level, and say so when only this time has none", () => {
    show(sw(), ready(history()), DAY, checkIns({ has_battery: false }));
    expect(screen.queryByText(/Battery/)).toBeNull();
    cleanup();
    show(sw(), ready(history()), DAY, checkIns({ points: [[22 * H, 24 * H, -47, "0d0e0f", 8.5, null, null]] }));
    expect(screen.queryByRole("img", { name: /^Battery/ })).toBeNull();
    expect(screen.getByText("No battery level in this time. A Round connected to a computer reports none.")).toBeTruthy();
  });

  it("show the signal of a switch that reports it but not its access points", () => {
    show(sw({ product: "simple", reports_access_points: false, access_point: null }), ready(history({ ap_hours: [], tx_hours: [] })), DAY,
      reports({ since: new Date(NOW - 60 * MIN).toISOString(), points: [[23 * H, 24 * H, -58, null, null, null, null]] }));
    expect(screen.getByText("Study doesn't report its access points: it needs Simple 0.11.0 or later.")).toBeTruthy();
    expect(screen.getByRole("img", { name: /access point not reported 4%.* Signal -58 dBm\./ })).toBeTruthy();
  });

  it("while they load or when they fail, leave the hourly history", () => {
    show(sw(), ready(history()), DAY, { status: "loading", last: null });
    expect(screen.getByText("Signal, average per hour")).toBeTruthy();
    expect(screen.queryByText(/Couldn't load/)).toBeNull();
    cleanup();
    const retry = vi.fn();
    show(sw(), ready(history()), DAY, { status: "error", retry });
    expect(screen.getByText("Signal, average per hour")).toBeTruthy();
    expect(screen.getByText(/^Couldn't load its check-ins\. What shows here is the hourly history\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("say so when they fail and there is no hourly history either", () => {
    const retry = vi.fn();
    show(sw({ product: "simple", reports_access_points: false }), ready(history({ ap_hours: [], tx_hours: [] })), DAY, { status: "error", retry });
    expect(screen.queryByText(/doesn't report its access points|Nothing in its history/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("of another time keep the row and its charts while the new time loads", () => {
    const day = checkIns();
    const last = day.status === "ready" ? day.reports : null;
    show(sw({ product: "simple", reports_access_points: false }), ready(history({ ap_hours: [], tx_hours: [] })), presetWindow("3h"), { status: "loading", last });
    expect(screen.getByRole("button", { name: "3 hours", pressed: true })).toBeTruthy();
    // The last three hours of the day that was loaded: 21:00 to 22:00 had no check-in.
    expect(slider().max).toBe("3");
    expect(stop(2)).toContain("Battery: Full or on USB power");
    expect(screen.getByText("1 restart")).toBeTruthy();
    expect(screen.queryByText(/Wi-Fi drops$/)).toBeNull();
  });

  it("keep the moment being read at the start when a refresh moves past it", () => {
    const props = { item: sw(), load: ready(history()), onRetry: vi.fn(), onWindow: vi.fn(), win: DAY };
    const { rerender } = render(<SwitchHistory {...props} reports={checkIns()} />);
    slider().focus();
    fireEvent.change(slider(), { target: { value: "0" } });
    const later = (min: number) => checkIns({ from: new Date(NOW - (24 * 60 - min) * MIN).toISOString(), to: new Date(NOW + min * MIN).toISOString(), now: new Date(NOW + min * MIN).toISOString() });
    // Each refresh leaves it a little further behind.
    for (const min of [5, 15, 25, 35]) {
      rerender(<SwitchHistory {...props} reports={later(min)} />);
      expect(slider().value).toBe("0");
    }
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
    expect(screen.getByText("Over time")).toBeTruthy();
    expect(screen.getByText("Study doesn't report its access points: it needs Round 0.19.0 or later.")).toBeTruthy();
    expect(screen.getByRole("img", { name: /^Transmit power of Study/ })).toBeTruthy();
    expect(screen.queryByRole("img", { name: /^Access point and signal/ })).toBeNull();
    expect(screen.getByRole("link", { name: "Settings of Study" })).toBeTruthy();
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
    expect(screen.getByRole("link", { name: "Settings of Study" })).toBeTruthy();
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
    expect(screen.getByRole("img", { name: /No Wi-Fi 98%, no report 2% of this time\.$/ })).toBeTruthy();
  });
});

describe("the drops and key sentences", () => {
  const signal = (drops: number | null, uptimeMin: number | null, reason: number | null = null) => ({ rssi: -60, drops, reason, uptimeMin, txPower: null, txLimit: null, seenAt: "2026-12-23T14:20:00.000Z" });

  it("counts the drops since the switch started", () => {
    expect(dropsSentence(null)).toBeNull();
    expect(dropsSentence(signal(null, 60))).toBeNull();
    // None is nothing to say: the Drops column has the zero.
    expect(dropsSentence(signal(0, 12 * 1440))).toBeNull();
    expect(dropsSentence(signal(1, 180, 200))).toBe("1 Wi-Fi drop in the 3 h since it started. The last: lost the access point's beacon.");
    expect(dropsSentence(signal(2, 0))).toBe("2 Wi-Fi drops since it started.");
  });

  it("says what each key state means, and nothing about a confirmed one", () => {
    expect(keyNote(sw({ key: "confirmed" }))).toBeNull();
    expect(keyNote(sw({ key: "trusted" }))).toMatch(/^Its Wi-Fi key was trusted on first use\./);
    expect(keyNote(sw({ conflict: "key" }))).toMatch(/^It came back with a different Wi-Fi key\./);
    expect(keyNote(sw({ conflict: "firmware" }))).toMatch(/^It checked in with older firmware than before\./);
    expect(keyNote(sw({ key: "pending" }))).toMatch(/^It reported a Wi-Fi key the console hasn't confirmed\./);
    expect(keyNote(sw({ blocked: true }))).toMatch(/^Blocked\. Its buttons still work/);
    expect(keyNote(sw({ key: "none" }))).toBe("It has not reported a Wi-Fi key yet.");
  });
});
