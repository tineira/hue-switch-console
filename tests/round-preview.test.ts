import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { RoundDial } from "@/app/switches/round-dial";
import { ROUND_THEMES, ROUND_THEME_IDS, roundThemeById } from "@/lib/round-themes";
import { levelY, wavePath, waveY } from "@/lib/round-waves";

// The Fill preview of a page with left and right: two waves, the right one in the theme's Bright.

// Approved with the design (Linear TIN-1967): one Bright for each of the 20 themes.
const BRIGHT: Record<string, string> = {
  ember: "#bd6100",
  night: "#a84a10",
  coal: "#884115",
  graphite: "#8f7957",
  ink: "#22857d",
  ocean: "#1d7aa6",
  nord: "#658194",
  plum: "#9f5f75",
  violet: "#7d61ac",
  dracula: "#8461ae",
  matrix: "#068d27",
  forest: "#766f1e",
  copper: "#ae582c",
  snow: "#6d98ed",
  paper: "#d48b5d",
  sand: "#ca8260",
  linen: "#949b67",
  meadow: "#6da66d",
  sky: "#5fa6dd",
  porcelain: "#d48494",
};

describe("Bright", () => {
  it("is pinned for every theme", () => {
    expect(Object.keys(BRIGHT)).toEqual([...ROUND_THEME_IDS]);
    expect(Object.fromEntries(ROUND_THEMES.map((theme) => [theme.id, theme.bright]))).toEqual(BRIGHT);
  });
});

// WCAG relative luminance and contrast ratio of two "#rrggbb" colors.
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("text over the two waves", () => {
  it("the contrast helper matches known values", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
  });

  it("page name and scene name, both in ink, are at least 3:1 over fillOn and bright in all 20 themes", () => {
    expect(ROUND_THEMES).toHaveLength(20);
    for (const theme of ROUND_THEMES) {
      for (const water of [theme.fillOn, theme.bright]) {
        expect(contrast(theme.ink, water), `${theme.id} ink over ${water}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("mute is not enough over bright, which is why the scene name is not in mute there", () => {
    const low = ROUND_THEMES.filter((theme) => contrast(theme.mute, theme.bright) < 3).map((theme) => theme.id);
    expect(low).toHaveLength(19);
    expect(contrast(roundThemeById("ember").mute, roundThemeById("ember").bright)).toBeLessThan(1.05);
  });
});

describe("the two waves", () => {
  it("each wave shows its own level on its own side", () => {
    expect(waveY("left", 0, 38, 54)).toBeCloseTo(levelY(38), 6);
    expect(waveY("right", 240, 38, 54)).toBeCloseTo(levelY(54), 6);
    expect(levelY(38)).toBeCloseTo(148.8, 6);
  });

  it("falls to 70% of the lower level on the other side", () => {
    const far = levelY(0.7 * 38);
    expect(waveY("left", 240, 38, 54)).toBeCloseTo(far, 6);
    expect(waveY("right", 0, 38, 54)).toBeCloseTo(far, 6);
  });

  it("ripples in the middle only, with the approved length and phase", () => {
    // x = 120: u = 0.5, so each wave is halfway between its level and the far level, and the
    // ripple is at its full 6 px.
    const mid = (own: number) => 240 - 2.4 * (0.7 * 38 + (own - 0.7 * 38) * 0.5);
    expect(waveY("left", 120, 38, 54)).toBeCloseTo(mid(38) - 6 * Math.sin((2 * Math.PI * 120) / 140 + 0.6), 6);
    expect(waveY("right", 120, 38, 54)).toBeCloseTo(mid(54) - 6 * Math.sin((2 * Math.PI * 120) / 189 + 2.4), 6);
  });

  it("a low light ripples less: the height scales with its level up to 12", () => {
    const flat = 240 - 2.4 * (0.7 * 6 + (6 - 0.7 * 6) * 0.5);
    expect(waveY("left", 120, 6, 6)).toBeCloseTo(flat - 3 * Math.sin((2 * Math.PI * 120) / 140 + 0.6), 6);
    expect(waveY("left", 120, 0, 50)).toBeCloseTo(240, 6);
  });

  it("the path closes under the glass", () => {
    const path = wavePath("left", 38, 54);
    expect(path.startsWith("M0 241L0 148.8L2 ")).toBe(true);
    expect(path.endsWith("L240 241Z")).toBe(true);
  });
});

describe("RoundDial", () => {
  const dial = (props: Partial<Parameters<typeof RoundDial>[0]>) =>
    renderToStaticMarkup(
      createElement(RoundDial, { theme: "ocean", name: "Living", pageCount: 0, activeIndex: 0, on: true, ...props }),
    );
  const ocean = roundThemeById("ocean");

  it("Fill with left and right: the right wave behind in Bright, the left wave in front in fillOn", () => {
    const html = dial({ face: "fill", split: true });
    const right = html.indexOf(`fill="${ocean.bright}"`);
    const left = html.indexOf(`fill="${ocean.fillOn}"`);
    expect(right).toBeGreaterThan(0);
    expect(left).toBeGreaterThan(right);
    expect(html).toContain(wavePath("left", 38, 54));
    expect(html).toContain(wavePath("right", 38, 54));
    expect(html).not.toContain("round-dial-rise");
  });

  it("Fill with left and right draws the scene name in ink; a one-light Fill page keeps mute", () => {
    const ember = roundThemeById("ember");
    const props = { theme: "ember", face: "fill" as const, scene: "Relax" };
    expect(dial({ ...props, split: true })).toContain(`--t-scene:${ember.ink}`);
    expect(dial(props)).toContain(`--t-scene:${ember.mute}`);
  });

  it("Fill with left and right, lights off: no water, a line on each side", () => {
    const html = dial({ face: "fill", split: true, on: false });
    expect(html).not.toContain("<path");
    expect(html.match(/<rect /g)).toHaveLength(2);
  });

  it("Fill with one target keeps the single level, and Classic with two lights keeps the split disc", () => {
    expect(dial({ face: "fill" })).toContain("round-dial-rise");
    expect(dial({ face: "fill" })).not.toContain("<svg");
    const classic = dial({ face: "classic", split: true });
    expect(classic).toContain("round-dial-split");
    expect(classic).not.toContain("<svg");
  });
});
