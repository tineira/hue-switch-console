// The two waves of a Fill page with left and right, as the Round draws them on its 240 x 240
// glass (docs/round-pages.md §6.6). The previews draw calm water: nothing moves.

export const ROUND_SCREEN = 240;

export type WaveSide = "left" | "right";

const WAVES: Record<WaveSide, { length: number; phase: number }> = {
  left: { length: 140, phase: 0.6 },
  right: { length: 189, phase: 2.4 },
};

/** 0 at the left of the glass, 1 at the right, level over the middle 140 px. */
function across(x: number): number {
  const u = Math.min(1, Math.max(0, (x - 50) / 140));
  return u * u * (3 - 2 * u);
}

/**
 * The height (y, 0 at the top) of one light's wave at `x`. Levels are 0–100. Each wave shows its
 * own level on its own side and falls to 70% of the lower level on the other side.
 */
export function waveY(side: WaveSide, x: number, leftLevel: number, rightLevel: number): number {
  const u = across(x);
  const own = side === "left" ? leftLevel : rightLevel;
  const weight = side === "left" ? 1 - u : u;
  const far = 0.7 * Math.min(leftLevel, rightLevel);
  const level = far + (own - far) * weight;
  const ripple = 6 * Math.min(1, own / 12) * 4 * u * (1 - u);
  const { length, phase } = WAVES[side];
  return ROUND_SCREEN - 2.4 * level - ripple * Math.sin((2 * Math.PI * x) / length + phase);
}

/** The y of a level with no wave: the line an off light comes back at. */
export function levelY(level: number): number {
  return ROUND_SCREEN - 2.4 * level;
}

/** An SVG path, in a 240 x 240 box, of the water under one light's wave. */
export function wavePath(side: WaveSide, leftLevel: number, rightLevel: number): string {
  const points: string[] = [];
  for (let x = 0; x <= ROUND_SCREEN; x += 2) {
    points.push(`L${x} ${waveY(side, x, leftLevel, rightLevel).toFixed(1)}`);
  }
  return `M0 ${ROUND_SCREEN + 1}${points.join("")}L${ROUND_SCREEN} ${ROUND_SCREEN + 1}Z`;
}
