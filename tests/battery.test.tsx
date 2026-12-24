// @vitest-environment jsdom
// A Round's battery level on Switches (contract #126): lib/battery.ts, the icon, the tab's
// percentage and the details row.

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { BatteryPercent, BatteryRow } from "@/app/switches/battery-row";
import { ProductIcon } from "@/app/switches/product-icon";
import { batteryOfflineText, batteryOfRow, batteryPiePath, parseBattery } from "@/lib/battery";

afterEach(cleanup);

const now = Date.parse("2026-12-24T12:00:00Z");
const recent = "2026-12-24T11:50:00Z";
const q = (query: string) => parseBattery(new URLSearchParams(query));

describe("the poll's battery", () => {
  it("is an integer 0 to 100", () => {
    expect(q("battery=0")).toBe(0);
    expect(q("battery=64")).toBe(64);
    expect(q("battery=100")).toBe(100);
  });

  it("missing or malformed is none", () => {
    for (const bad of ["", "battery=", "battery=abc", "battery=-1", "battery=101", "battery=6.5", "battery=1e2", "battery=0x10", "battery=1000"]) {
      expect(q(bad), bad).toBeNull();
    }
  });

  it("reads the stored column", () => {
    expect(batteryOfRow(undefined)).toBeNull();
    expect(batteryOfRow(null)).toBeNull();
    expect(batteryOfRow(0)).toBe(0);
    expect(batteryOfRow(35)).toBe(35);
  });
});

describe("the Round icon", () => {
  const icon = (round: boolean, battery?: number | null) => {
    const { container } = render(<ProductIcon round={round} battery={battery} />);
    const svg = container.querySelector("svg") as SVGElement;
    return { svg, circles: [...svg.querySelectorAll("circle")].map((c) => c.getAttribute("r")), path: svg.querySelector("path")?.getAttribute("d") ?? null };
  };

  it("without a level, and on a Simple, is the icon it was", () => {
    const plain = icon(true, null);
    expect(plain.circles).toEqual(["9", "5"]);
    expect(plain.path).toBeNull();
    expect(plain.svg.getAttribute("aria-label")).toBe("Round");
    expect(plain.svg.getAttribute("class")).toContain("text-muted");
    const simple = icon(false, 5);
    expect(simple.circles).toEqual([]);
    expect(simple.svg.getAttribute("aria-label")).toBe("Simple");
    expect(simple.svg.getAttribute("class")).toContain("text-muted");
  });

  it("is a pie filled to the level, and says it", () => {
    const { svg, circles, path } = icon(true, 64);
    expect(circles).toEqual(["9.6", "6"]);
    expect(path).toBe(batteryPiePath(64));
    expect(svg.getAttribute("aria-label")).toBe("Round, battery: 64%");
    expect(svg.querySelector("title")?.textContent).toBe("Round, battery: 64%");
    expect(icon(true, 0).path).toBeNull();
  });

  it("changes color at 20 and at 10", () => {
    const tone = (level: number) => /text-(muted|warn|danger)/.exec(icon(true, level).svg.getAttribute("class") ?? "")?.[1];
    expect([21, 20, 11, 10, 0].map(tone)).toEqual(["muted", "warn", "warn", "danger", "danger"]);
  });

  it("empties clockwise from the top", () => {
    expect(batteryPiePath(75)).toBe("M12 12L18.00 12.00A6 6 0 1 1 12 6Z"); // the first quarter is gone
    expect(batteryPiePath(50)).toBe("M12 12L12.00 18.00A6 6 0 0 1 12 6Z");
    expect(batteryPiePath(25)).toBe("M12 12L6.00 12.00A6 6 0 0 1 12 6Z"); // only the last quarter is left
    expect(batteryPiePath(0)).toBeNull();
    expect(batteryPiePath(100)).toMatch(/^M12 6A6 6 0 1 1 12 18A6 6 0 1 1 12 6Z$/);
  });
});

describe("the percentage on the tab", () => {
  it("shows at 20% or less", () => {
    const text = (level: number | null) => render(<BatteryPercent level={level} />).container.textContent;
    expect([null, 100, 21, 20, 11, 10, 0].map(text)).toEqual(["", "", "", "20%", "11%", "10%", "0%"]);
  });
});

describe("the details row", () => {
  const row = (level: number | null, lastSeenAt: string | null = recent) =>
    render(<dl><BatteryRow level={level} lastSeenAt={lastSeenAt} nowMs={now} historyHref={null} /></dl>).container.textContent;

  it("shows the exact level, and nothing without one", () => {
    expect(row(null)).toBe("");
    expect(row(64)).toBe("Battery64%");
    expect(row(100)).toBe("BatteryFull or on USB power");
  });

  it("links to the battery's history", () => {
    render(<dl><BatteryRow level={64} lastSeenAt={recent} nowMs={now} historyHref="/switches/networks/B1?switch=aabbccddee01" /></dl>);
    expect(screen.getByRole("link", { name: "History" }).getAttribute("href")).toBe("/switches/networks/B1?switch=aabbccddee01");
  });

  it("says how old the level is when the last check-in is old", () => {
    expect(row(6, "2026-12-24T07:00:00Z")).toBe("Battery6% · reported 5 h ago");
    expect(screen.getByText("6%").className).toContain("text-danger");
  });
});

describe("the offline message", () => {
  it("names the battery only when it was low", () => {
    expect(batteryOfflineText(6)).toBe("Its battery was at 6% at the last check-in. Charge it.");
    expect(batteryOfflineText(20)).toContain("20%");
    for (const level of [21, 60, 100, null]) expect(batteryOfflineText(level)).toBeNull();
  });
});
