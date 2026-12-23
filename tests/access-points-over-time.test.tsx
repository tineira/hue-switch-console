// @vitest-environment jsdom
// "Access points over time" on the Wi-Fi networks page: the window controls, the flow from
// switches to access points, its table, naming an access point, and the odd homes (none, one,
// many). The numbers themselves are lib/wifi-history.ts (tests/wifi-history.test.ts).

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccessPointsOverTime } from "@/app/switches/networks/[bridgeid]/access-points-over-time";
import {
  apCountText,
  flowData,
  flowLayout,
  lengthText,
  readoutText,
  silentTexts,
  timelinePaths,
  timelineStepText,
  windowText,
} from "@/app/switches/networks/[bridgeid]/over-time-layout";
import { apSlots, homeTotals, presetWindow, timeline, type ApHistory, type ApHourRow, type HistoryWindow } from "@/lib/wifi-history";

const A = "a1b2c3";
const B = "0d0e0f";
const HOUR = 3_600_000;
// Local time, so the texts read the same in any time zone the tests run in.
const START = new Date(2026, 10, 23, 15).getTime();
const NOW = START + 719 * HOUR + 30 * 60_000;

/** The same split in every finished hour of a range: `parts` are shares of the hour per access point. */
function hours(from: number, to: number, parts: Record<string, [share: number, dbm: number]>): ApHourRow[] {
  const rows: ApHourRow[] = [];
  for (let hour = from; hour < to; hour++) {
    for (const [ap, [share, dbm]] of Object.entries(parts)) rows.push([hour, ap, 3600 * share, 3600 * share * Math.abs(dbm)]);
  }
  return rows;
}

function historyOf(switches: Record<string, ApHourRow[]>, names: Record<string, string> = { [A]: "Living room" }): ApHistory {
  return {
    bridgeid: "B1",
    start: new Date(START).toISOString(),
    hours: 720,
    now: new Date(NOW).toISOString(),
    names,
    switches: Object.entries(switches).map(([mac, ap_hours]) => ({ mac, ap_hours, tx_hours: [] })),
  };
}

const LABELS = [
  { mac: "01", label: "Kitchen" },
  { mac: "02", label: "Study" },
  { mac: "03", label: "Garage" },
  { mac: "04", label: "Laundry", product: "Simple", reports: false },
];

/** Kitchen always on A; Study half and half; Garage only in the first ten days, with some time without Wi-Fi; Laundry never. */
const home = () =>
  historyOf({
    "01": hours(0, 719, { [A]: [1, -54] }),
    "02": hours(0, 719, { [A]: [0.5, -76], [B]: [0.5, -60] }),
    "03": hours(0, 240, { [B]: [0.9, -70], none: [0.1, 0] }),
    "04": [],
  });

type Call = { url: string; method: string; body: string | null };
let calls: Call[] = [];
/** What the section told the page about its window being dragged. */
let drags: boolean[] = [];
let answer: (call: Call) => Response;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  calls = [];
  drags = [];
  answer = (call) => json({ ap: B, name: JSON.parse(call.body ?? "{}").name.trim() || null });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const call = { url, method: init?.method ?? "GET", body: (init?.body as string) ?? null };
      calls.push(call);
      return answer(call);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The section with the parent's state: window, pin and names. */
function Harness({
  initial,
  start,
  pin = null,
  pinOutside = "mac:02",
}: {
  initial: ApHistory;
  start?: HistoryWindow;
  pin?: string | null;
  /** What the button outside the section pins. */
  pinOutside?: string;
}) {
  const [history, setHistory] = useState(initial);
  const [win, setWin] = useState(start ?? presetWindow("7d"));
  const [pinned, setPinned] = useState<string | null>(pin);
  const [show, setShow] = useState(0);
  return (
    <>
      <output data-testid="state">{`${win.from}-${win.to} ${pinned}`}</output>
      <button type="button" onClick={() => {
          setPinned(pinOutside);
          setShow((n) => n + 1);
        }}>
        pin outside
      </button>
      <AccessPointsOverTime
        history={history}
        switches={LABELS}
        slots={apSlots(history)}
        win={win}
        onWindow={setWin}
        pinned={pinned}
        onPin={setPinned}
        onDrag={(active) => drags.push(active)}
        show={show}
        onNamed={(ap, name) =>
          setHistory((known) => {
            const names = { ...known.names };
            if (name) names[ap] = name;
            else delete names[ap];
            return { ...known, names };
          })
        }
      />
    </>
  );
}

const state = () => screen.getByTestId("state").textContent;
const readout = () => document.querySelector("[aria-live=polite]")?.textContent;
/** The bands' opacities, in drawing order. */
const bands = () => [...document.querySelectorAll("[role=group] > svg path")].map((path) => path.getAttribute("fill-opacity"));
const pressed = (name: string | RegExp) => screen.getByRole("button", { name }).getAttribute("aria-pressed");

describe("the texts", () => {
  const history = home();

  it("says the window as dates and a length", () => {
    expect(windowText(history, { from: 552, to: 720 })).toBe("Dec 16, 15:00 – now · 7 days");
    expect(windowText(history, { from: 0, to: 36 })).toBe("Nov 23, 15:00 – Nov 25, 03:00 · 36 hours");
    expect(lengthText({ from: 0, to: 60 })).toBe("2.5 days");
    expect(lengthText({ from: 0, to: 720 })).toBe("30 days");
  });

  it("counts switches with one decimal, and says when it is next to none", () => {
    expect(apCountText(3.74)).toBe("3.7 switches on average");
    expect(apCountText(3.74, true)).toBe("3.7 switches");
    expect(apCountText(0.04)).toBe("under 0.1 switches");
  });

  it("reads one step of the timeline", () => {
    const tl = timeline(history);
    expect(timelineStepText(history, tl, 3)).toBe(`Nov 23, 15:00 · ${B} 1.4 · Living room 1.5 · No Wi-Fi 0.1`);
    expect(timelineStepText(history, tl, 400)).toBe(`Dec 10, 03:00 · ${B} 0.5 · Living room 1.5`);
    expect(timelineStepText(historyOf({ "01": hours(0, 6, { [A]: [1, -50] }) }), timeline(historyOf({ "01": hours(0, 6, { [A]: [1, -50] }) })), 300)).toBe(
      "Dec 6, 03:00 · no report",
    );
  });

  it("draws the timeline as one path per access point, stacked to the number of switches", () => {
    const tl = timeline(history);
    const paths = timelinePaths(tl, apSlots(history));
    expect(tl.switches).toBe(3);
    expect(paths.map(({ ap, color }) => [ap, color])).toEqual([
      [B, "var(--ap-0)"],
      [A, "var(--ap-1)"],
      ["none", "var(--ap-none)"],
    ]);
    // The first step: B from the floor (3) up 1.4, then A up 1.5, then no Wi-Fi up 0.1.
    expect(paths[0].d.startsWith("M0 3.000V1.600h5.2V3.000z")).toBe(true);
    expect(paths[1].d.startsWith("M0 1.600V0.100h5.2V1.600z")).toBe(true);
    expect(paths[2].d.startsWith("M0 0.100V0.000h5.2V0.100z")).toBe(true);
  });

  it("names the switches that are not in the diagram, and why", () => {
    const data = flowData(history, homeTotals(history, presetWindow("7d")), LABELS, apSlots(history));
    expect(data.switches.map(({ name }) => name)).toEqual(["Kitchen", "Study"]);
    expect(silentTexts(data.silent)).toEqual([
      "Garage is not shown: it reported nothing in this time.",
      "Laundry doesn't report its access points: it needs Simple 0.11.0 or later.",
    ]);
    const quiet = (name: string) => ({ mac: name, name, ever: true, firmware: null });
    expect(silentTexts([quiet("X"), quiet("Y"), quiet("Z")])).toEqual(["X, Y and Z are not shown: they reported nothing in this time."]);
    // One that reports but has no history yet is not told to update; older firmware is named per product.
    const never = (name: string, firmware: string | null) => ({ mac: name, name, ever: false, firmware });
    expect(silentTexts([never("New", null), never("S1", "Simple"), never("R1", "Round"), never("S2", "Simple"), quiet("X")])).toEqual([
      "X is not shown: it reported nothing in this time.",
      "New is not shown: nothing in its history yet.",
      "S1 and S2 don't report their access points: they need Simple 0.11.0 or later.",
      "R1 doesn't report its access points: it needs Round 0.19.0 or later.",
    ]);
    // A switch the page gave no firmware facts for counts as one that reports.
    const bare = flowData(history, homeTotals(history, presetWindow("7d")), [{ mac: "04", label: "Laundry" }], apSlots(history));
    expect(silentTexts(bare.silent)[1]).toBe("Laundry is not shown: nothing in its history yet.");
    expect(silentTexts([])).toEqual([]);
  });

  it("sums the window up, or reads the focused switch, access point or band", () => {
    const data = flowData(history, homeTotals(history, { from: 0, to: 240 }), LABELS, apSlots(history));
    const names = history.names;
    expect(readoutText(data, null, names)).toBe(
      "Living room carries the most: 1.5 of 3 switches on average. Study splits its time between access points.",
    );
    expect(readoutText(data, { sw: "02" }, names)).toBe(`Study: 50% on ${B} (Strong · -60 dBm) · 50% on Living room (Weak · -76 dBm)`);
    expect(readoutText(data, { sw: "03" }, names)).toBe(`Garage: 90% on ${B} (Fair · -70 dBm) · 10% without Wi-Fi`);
    expect(readoutText(data, { sw: "03", ap: "none" }, names)).toBe("Garage: 10% without Wi-Fi");
    expect(readoutText(data, { ap: B }, names)).toBe(`${B}: 1.4 of 3 switches on average. Garage 90% · Study 50%`);
    expect(readoutText(data, { sw: "04" }, names)).toBe("Laundry: no report in this time.");
    expect(readoutText(data, { ap: "ffffff" }, names)).toBe("ffffff: no switch was on it in this time.");
  });

  it("does not count time without Wi-Fi as an access point to split with", () => {
    // Kitchen: 60% on A, 40% without Wi-Fi. Study: 60% on A, 40% on B.
    const history = historyOf({ "01": hours(0, 719, { [A]: [0.6, -54], none: [0.4, 0] }), "02": hours(0, 719, { [A]: [0.6, -70], [B]: [0.4, -60] }) });
    const data = flowData(history, homeTotals(history, presetWindow("7d")), LABELS, apSlots(history));
    expect(readoutText(data, null, history.names)).toBe(
      "Living room carries the most: 1.2 of 2 switches on average. Study splits its time between access points.",
    );
  });

  it("says an access point seen only in the running hour has no average yet", () => {
    const history = historyOf({ "01": [...hours(0, 719, { [A]: [1, -54] }), [719, B, 600, 600 * 60]] });
    const data = flowData(history, homeTotals(history, presetWindow("7d")), LABELS, apSlots(history));
    const fresh = data.aps.find(({ ap }) => ap === B)!;
    expect(fresh).toMatchObject({ switches: 0, fresh: true });
    expect(apCountText(fresh.switches, false, fresh.fresh)).toBe("since this hour");
    expect(readoutText(data, { ap: B }, history.names)).toBe(`${B}: since this hour, no average yet.`);
    render(<Harness initial={history} />);
    expect(screen.getByRole("button", { name: new RegExp(`^${B}since this hour$`) })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    expect(within(screen.getByRole("table")).getAllByRole("row").at(-1)?.textContent).toBe("Switches on average1.0since this hour");
  });

  it("says so when every switch keeps to one access point", () => {
    const steady = historyOf({ "01": hours(0, 719, { [A]: [1, -54] }), "02": hours(0, 719, { [B]: [0.9, -60], [A]: [0.1, -80] }) });
    const two = flowData(steady, homeTotals(steady, presetWindow("7d")), LABELS, apSlots(steady));
    expect(readoutText(two, null, steady.names)).toBe(
      "Living room carries the most: 1.1 of 2 switches on average. Every switch stays mostly on one access point.",
    );
    const alone = historyOf({ "01": hours(0, 719, { [A]: [1, -54] }) });
    const one = flowData(alone, homeTotals(alone, presetWindow("7d")), LABELS, apSlots(alone));
    expect(readoutText(one, null, alone.names)).toBe("Living room carries the most: 1.0 of 1 switch on average. Kitchen stays mostly on one access point.");
  });
});

describe("the flow's geometry", () => {
  const layoutOf = (history: ApHistory, width: number, win = presetWindow("7d")) => {
    const data = flowData(history, homeTotals(history, win), LABELS, apSlots(history));
    return { data, layout: flowLayout(data, width) };
  };

  it("gives every switch the same height, and each access point the shares on it", () => {
    const { data, layout } = layoutOf(home(), 1206, { from: 0, to: 240 });
    expect(layout.switches.map(({ height }) => height)).toEqual([28, 28, 28]);
    // Kitchen 1 + Study 0.5 on A; Study 0.5 + Garage 0.9 on B; Garage 0.1 without Wi-Fi.
    expect(data.aps.map(({ ap }) => ap)).toEqual([A, B, "none"]);
    expect(layout.aps.map(({ nodeHeight }) => Number(nodeHeight.toFixed(2)))).toEqual([42, 39.2, 2.8]);
    expect(layout.ribbons).toHaveLength(5);
    expect(layout.small).toBe(false);
  });

  it("keeps every access point's text apart, also with more access points than switches fit", () => {
    const many = Object.fromEntries(["111111", "222222", "333333", "444444", "555555", "666666", "other", "none"].map((ap) => [ap, [0.125, -70] as [number, number]]));
    const { layout } = layoutOf(historyOf({ "01": hours(0, 719, many) }), 1206);
    expect(layout.aps).toHaveLength(8);
    layout.aps.slice(1).forEach((ap, i) => expect(ap.labelTop).toBeGreaterThanOrEqual(layout.aps[i].labelTop + layout.aps[i].labelHeight));
    const last = layout.aps[layout.aps.length - 1];
    expect(last.labelTop + last.labelHeight).toBeLessThanOrEqual(layout.height);
    // The one switch sits in the middle of the taller side.
    expect(layout.switches[0].top).toBeCloseTo((layout.height - 28) / 2);
  });

  it("fits a phone: narrower labels, everything inside the width", () => {
    const { layout } = layoutOf(home(), 324);
    expect(layout.small).toBe(true);
    for (const ap of layout.aps) {
      expect(ap.nodeX).toBeGreaterThan(layout.switches[0].nodeX + layout.nodeWidth);
      expect(ap.labelLeft + ap.labelWidth).toBeLessThanOrEqual(324);
    }
  });
});

describe("the section", () => {
  it("has its id and title, and names the window", () => {
    render(<Harness initial={home()} />);
    const section = screen.getByRole("region", { name: "Access points over time" });
    expect(section.id).toBe("access-points-over-time");
    expect(within(section).getByText("Dec 16, 15:00 – now · 7 days")).toBeTruthy();
    expect(pressed("7 days")).toBe("true");
    expect(pressed("24 hours")).toBe("false");
  });

  it("picks a preset, and presses none for any other window", () => {
    render(<Harness initial={home()} />);
    fireEvent.click(screen.getByRole("button", { name: "24 hours" }));
    expect(state()).toBe("696-720 null");
    fireEvent.click(screen.getByRole("button", { name: "Earlier" }));
    expect(state()).toBe("672-696 null");
    for (const label of ["24 hours", "7 days", "30 days"]) expect(pressed(label)).toBe("false");
  });

  it("steps by one window length and stops at both ends", () => {
    render(<Harness initial={home()} start={{ from: 100, to: 268 }} />);
    const earlier = screen.getByRole("button", { name: "Earlier" });
    const later = screen.getByRole("button", { name: "Later" });
    fireEvent.click(earlier);
    expect(state()).toBe("0-168 null");
    expect(earlier.getAttribute("aria-disabled")).toBe("true");
    expect(later.getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(earlier);
    expect(state()).toBe("0-168 null");
    for (let i = 0; i < 5; i++) fireEvent.click(later);
    expect(state()).toBe("552-720 null");
    expect(later.getAttribute("aria-disabled")).toBe("true");
  });

  it("moves each edge with the keyboard, as a slider that says its time", () => {
    render(<Harness initial={home()} />);
    const from = screen.getByRole("slider", { name: "Start of the time window" });
    const to = screen.getByRole("slider", { name: "End of the time window" });
    expect(from.getAttribute("aria-valuenow")).toBe("552");
    expect(from.getAttribute("aria-valuetext")).toBe("Dec 16, 15:00");
    expect(from.getAttribute("aria-valuemax")).toBe("714");
    expect(to.getAttribute("aria-valuetext")).toBe("Now");
    expect(to.getAttribute("aria-valuemin")).toBe("558");

    fireEvent.keyDown(from, { key: "ArrowRight" });
    expect(state()).toBe("553-720 null");
    fireEvent.keyDown(from, { key: "PageDown" });
    expect(state()).toBe("529-720 null");
    fireEvent.keyDown(to, { key: "ArrowLeft" });
    expect(state()).toBe("529-719 null");
    expect(to.getAttribute("aria-valuetext")).toBe("Dec 23, 14:00");
    // An edge stops six hours from the other.
    fireEvent.keyDown(to, { key: "Home" });
    expect(state()).toBe("529-535 null");
    fireEvent.keyDown(from, { key: "End" });
    expect(state()).toBe("529-535 null");
    fireEvent.keyDown(from, { key: "Home" });
    expect(state()).toBe("0-535 null");
  });

  it("draws, moves and resizes the window with the pointer", () => {
    render(<Harness initial={home()} />);
    const track = document.querySelector<HTMLElement>("[data-timeline]")!;
    track.getBoundingClientRect = () => ({ left: 100, width: 720, top: 0, height: 64, right: 820, bottom: 64, x: 100, y: 0, toJSON: () => ({}) });
    const pointer = (type: "pointerDown" | "pointerMove" | "pointerUp", target: Element, hour: number) =>
      fireEvent[type](target, { clientX: 100 + hour, pointerId: 1, pointerType: "mouse", button: 0, buttons: type === "pointerUp" ? 0 : 1 });

    // Outside the window: a new one, once it is six hours long.
    pointer("pointerDown", track, 100);
    expect(drags).toEqual([true]);
    pointer("pointerMove", track, 103);
    expect(state()).toBe("552-720 null");
    pointer("pointerMove", track, 40);
    expect(state()).toBe("40-100 null");
    pointer("pointerUp", track, 40);
    expect(drags).toEqual([true, false]);
    pointer("pointerMove", track, 300);
    expect(state()).toBe("40-100 null");
    expect(drags).toEqual([true, false]);
    // A button let go where the chart couldn't see it ends the drag too.
    pointer("pointerDown", track, 50);
    fireEvent.pointerMove(track, { clientX: 100 + 400, pointerId: 1, pointerType: "mouse", buttons: 0 });
    expect(state()).toBe("40-100 null");
    expect(drags).toEqual([true, false, true, false]);

    // Inside it: the whole window moves, and stops at the start.
    pointer("pointerDown", track, 70);
    pointer("pointerMove", track, 170);
    expect(state()).toBe("140-200 null");
    pointer("pointerMove", track, 0);
    expect(state()).toBe("0-60 null");
    pointer("pointerUp", track, 0);

    // A handle: only its edge.
    const to = screen.getByRole("slider", { name: "End of the time window" });
    pointer("pointerDown", to, 60);
    pointer("pointerMove", to, 300);
    expect(state()).toBe("0-300 null");
    pointer("pointerMove", to, 2);
    expect(state()).toBe("0-6 null");
    pointer("pointerUp", to, 2);
    // Every drag told the page when it started and when it ended, so a newer history can wait.
    expect(drags).toEqual([true, false, true, false, true, false, true, false]);
  });

  it("ends a drag for the page when it goes away in the middle of one", () => {
    const { unmount } = render(<Harness initial={home()} />);
    fireEvent.pointerDown(document.querySelector("[data-timeline]")!, { clientX: 0, pointerId: 1, pointerType: "mouse", button: 0, buttons: 1 });
    unmount();
    expect(drags).toEqual([true, false]);
  });

  it("lists switches and access points with the average number of switches", () => {
    render(<Harness initial={home()} />);
    const diagram = screen.getByRole("group", { name: "Switches and the access points they were on" });
    expect(within(diagram).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Kitchen",
      "Study",
      "Living room1.5 switches on average",
      "",
      `${B}0.5 switches on average`,
      "",
    ]);
    expect(readout()).toBe("Living room carries the most: 1.5 of 2 switches on average. Study splits its time between access points.");
    expect(screen.getByText(/Garage is not shown: it reported nothing in this time\. Laundry doesn't report its access points: it needs Simple 0\.11\.0 or later\./)).toBeTruthy();
    expect(screen.getByText(/Every switch has the same height; a band is the share/)).toBeTruthy();
  });

  it("reads an item on focus and hover, and pins it on click", () => {
    render(<Harness initial={home()} />);
    const study = screen.getByRole("button", { name: "Study" });
    fireEvent.focus(study);
    // Half and half: the tie goes by id.
    expect(readout()).toBe(`Study: 50% on ${B} (Strong · -60 dBm) · 50% on Living room (Weak · -76 dBm)`);
    expect(bands()).toEqual(["0.08", "0.85", "0.85"]);
    fireEvent.blur(study);
    expect(readout()).toMatch(/^Living room carries the most/);

    fireEvent.click(study);
    expect(state()).toBe("552-720 mac:02");
    expect(study.getAttribute("aria-pressed")).toBe("true");
    expect(readout()).toMatch(/^Study: /);
    // Hover wins over the pin while it lasts.
    fireEvent.mouseEnter(screen.getByRole("button", { name: /^Living room/ }));
    expect(readout()).toBe("Living room: 1.5 of 2 switches on average. Kitchen 100% · Study 50%");
    fireEvent.mouseLeave(screen.getByRole("button", { name: /^Living room/ }));
    expect(readout()).toMatch(/^Study: /);

    fireEvent.click(study);
    expect(state()).toBe("552-720 null");
    fireEvent.click(screen.getByRole("button", { name: /^Living room/ }));
    expect(state()).toBe(`552-720 ap:${A}`);
  });

  it("clears the pin on Escape", () => {
    render(<Harness initial={home()} pin={`ap:${B}`} />);
    expect(pressed(new RegExp(`^${B}`))).toBe("true");
    fireEvent.keyDown(screen.getByRole("button", { name: "Kitchen" }), { key: "Escape" });
    expect(state()).toBe("552-720 null");
  });

  it("dims nothing for a pin the window doesn't have, and says so", () => {
    render(<Harness initial={home()} pin="mac:03" />);
    expect(readout()).toBe("Garage: no report in this time.");
    expect(bands()).toEqual(["0.5", "0.5", "0.5"]);
  });

  it("shows the same numbers as a table", () => {
    render(<Harness initial={home()} start={{ from: 0, to: 240 }} />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    expect(screen.queryByRole("group", { name: "Switches and the access points they were on" })).toBeNull();
    const rows = within(screen.getByRole("table")).getAllByRole("row").map((row) => [...row.children].map((cell) => cell.textContent));
    expect(rows).toEqual([
      ["Switch", "Living room", B, "No Wi-Fi"],
      ["Kitchen", "100% -54 dBm", "–No time", "–No time"],
      ["Study", "50% -76 dBm, weak", "50% -60 dBm", "–No time"],
      ["Garage", "–No time", "90% -70 dBm", "10%"],
      ["Switches on average", "1.5", "1.4", "0.1"],
    ]);
    expect(screen.queryByText(/Every switch has the same height/)).toBeNull();
    expect(screen.getByText(/Time without power is not counted/)).toBeTruthy();
  });

  it("comes back to the diagram for a pin set outside it, and takes the keyboard to the pinned item", () => {
    render(<Harness initial={home()} />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    const outside = screen.getByRole("button", { name: "pin outside" });
    outside.focus();
    fireEvent.click(outside);
    expect(pressed("Diagram")).toBe("true");
    expect(pressed("Study")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Study" }));
    expect(readout()).toMatch(/^Study: /);
    // Asked again for the same switch after going to the table: the diagram and the focus come back.
    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    expect(screen.queryByRole("button", { name: "Study" })).toBeNull();
    outside.focus();
    fireEvent.click(outside);
    expect(state()).toBe("552-720 mac:02");
    expect(pressed("Diagram")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Study" }));
    // Escape still lets go of the pin from there.
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(state()).toBe("552-720 null");
  });

  it("takes the keyboard to the heading when the window doesn't show the pinned switch", () => {
    render(<Harness initial={home()} pinOutside="mac:03" />);
    const outside = screen.getByRole("button", { name: "pin outside" });
    outside.focus();
    fireEvent.click(outside);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Access points over time" }));
    expect(readout()).toBe("Garage: no report in this time.");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(state()).toBe("552-720 null");
  });

  it("leaves the focus alone for a pin made inside it, and for one it starts with", () => {
    render(<Harness initial={home()} pin={`ap:${B}`} />);
    expect(document.activeElement).toBe(document.body);
    const kitchen = screen.getByRole("button", { name: "Kitchen" });
    kitchen.focus();
    fireEvent.click(screen.getByRole("button", { name: /^Living room/ }));
    expect(document.activeElement).toBe(kitchen);
  });

  it("names an access point from its pencil, and gives the focus back", async () => {
    render(<Harness initial={home()} />);
    expect(screen.queryByRole("button", { name: /No Wi-Fi/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: `Name access point ${B}` }));
    const field = screen.getByRole("textbox", { name: `Name of access point ${B}` });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: " Upstairs " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Rename Upstairs" })).toBeTruthy());
    expect(calls).toEqual([{ url: `/api/bridges/B1/networks/access-points/${B}`, method: "PUT", body: JSON.stringify({ name: " Upstairs " }) }]);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Rename Upstairs" }));
    expect(screen.getByRole("button", { name: /^Upstairs0\.5 switches/ })).toBeTruthy();
  });

  it("closes the name field on Escape without saving, and keeps the pin", () => {
    render(<Harness initial={home()} pin="mac:01" />);
    fireEvent.click(screen.getByRole("button", { name: "Rename Living room" }));
    const field = screen.getByRole<HTMLInputElement>("textbox", { name: `Name of access point ${A}` });
    expect(field.value).toBe("Living room");
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(calls).toEqual([]);
    expect(state()).toBe("552-720 mac:01");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Rename Living room" }));
  });

  it("keeps the field open with the reason when the name can't be saved", async () => {
    answer = () => json({ error: "not_found" }, 404);
    render(<Harness initial={home()} />);
    fireEvent.click(screen.getByRole("button", { name: `Name access point ${B}` }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toBe("No switch in this home reports this access point anymore.");
    expect(screen.getByRole("textbox")).toBeTruthy();
  });

  it("offers no pencil for time without Wi-Fi or for other access points", () => {
    const history = historyOf({ "01": hours(0, 719, { [A]: [0.6, -54], other: [0.3, -80], none: [0.1, 0] }) });
    render(<Harness initial={history} />);
    expect(screen.getByRole("button", { name: /^Other access points/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^No Wi-Fi/ })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^(Name access point|Rename) / })).toHaveLength(1);
  });

  it("says when the window has no data, and keeps the controls", () => {
    const history = historyOf({ "01": hours(0, 100, { [A]: [1, -54] }) });
    render(<Harness initial={history} />);
    expect(screen.getByText("No switch reported in this time. Choose another time on the chart.")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Switches and the access points they were on" })).toBeNull();
    expect(screen.getByText(/Kitchen is not shown: it reported nothing in this time\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "30 days" }));
    expect(screen.getByRole("button", { name: "Kitchen" })).toBeTruthy();
  });

  it("has only a line to show when there is no history at all", () => {
    render(<Harness initial={historyOf({ "01": [], "02": [] })} />);
    const section = screen.getByRole("region", { name: "Access points over time" });
    expect(section.id).toBe("access-points-over-time");
    expect(within(section).getByText(/Nothing to show yet\./)).toBeTruthy();
    expect(within(section).queryAllByRole("button")).toEqual([]);
    expect(within(section).queryByRole("slider")).toBeNull();
  });
});
