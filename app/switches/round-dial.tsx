import { roundThemeById, type RoundTheme } from "@/lib/round-themes";
import { ROUND_SCREEN, levelY, wavePath } from "@/lib/round-waves";
import type { PageFace } from "@/lib/types";

/**
 * Sample light level the Fill preview rises to: low enough that the name and scene
 * line sit clearly over the background, with the dots over the fill.
 */
const FILL_SAMPLE_LEVEL = 40;

/** Sample levels of a Fill page with left and right: two different ones, so each side reads as its own light. */
const LEFT_SAMPLE_LEVEL = 38;
const RIGHT_SAMPLE_LEVEL = 54;
const LEFT_WAVE = wavePath("left", LEFT_SAMPLE_LEVEL, RIGHT_SAMPLE_LEVEL);
const RIGHT_WAVE = wavePath("right", LEFT_SAMPLE_LEVEL, RIGHT_SAMPLE_LEVEL);

export function RoundDial({
  theme,
  name,
  scene,
  pageCount,
  activeIndex,
  on,
  face = "classic",
  split = false,
  size = 104,
}: {
  theme: string | RoundTheme;
  name: string;
  scene?: string | null;
  pageCount: number;
  activeIndex: number;
  on: boolean;
  face?: PageFace;
  /**
   * The page controls two lights, left and right. Classic: the disc is split in halves. Fill: two
   * waves, the left light's in front and the right light's behind in the theme's `bright`.
   */
  split?: boolean;
  size?: number;
}) {
  const palette = typeof theme === "string" ? roundThemeById(theme) : theme;
  const fill = on ? palette.fillOn : palette.fillOff;
  const ink = on ? palette.ink : palette.mute;
  const accent = on ? palette.accent : palette.track;
  const showScene = Boolean(on && scene);
  const dots = pageCount > 1 ? pageCount : 0;
  if (face === "fill") {
    // The whole glass is the switch: the light fills it from the bottom to its level.
    return (
      <div
        className="round-dial round-dial-fillface"
        style={{
          width: size,
          height: size,
          ["--t-bg" as string]: palette.bg,
          ["--t-ink" as string]: ink,
          ["--t-fill" as string]: palette.bg,
          ["--t-level-fill" as string]: palette.fillOn,
          // Over the two waves the scene name is in ink: mute is under 3:1 on `bright`.
          ["--t-scene" as string]: split ? ink : palette.mute,
          ["--level" as string]: `${on ? FILL_SAMPLE_LEVEL : 0}%`,
          ["--k" as string]: size / 104,
        }}
        aria-hidden="true"
      >
        <div className="round-dial-bg" />
        {split ? (
          <svg
            className="round-dial-waves"
            viewBox={`0 0 ${ROUND_SCREEN} ${ROUND_SCREEN}`}
            preserveAspectRatio="none"
          >
            {on ? (
              <>
                <path d={RIGHT_WAVE} fill={palette.bright} />
                <path d={LEFT_WAVE} fill={palette.fillOn} />
              </>
            ) : (
              // Off: no water, only the line each light comes back at.
              <>
                <rect x={14} y={Math.round(levelY(LEFT_SAMPLE_LEVEL))} width={56} height={3} fill={palette.mute} />
                <rect x={170} y={Math.round(levelY(RIGHT_SAMPLE_LEVEL))} width={56} height={3} fill={palette.mute} />
              </>
            )}
          </svg>
        ) : (
          <div className="round-dial-rise" />
        )}
        <div className="round-dial-copy">
          <div className="round-dial-name">{name || "Page"}</div>
          {showScene ? <div className="round-dial-scene">{scene}</div> : null}
        </div>
        {dots > 0 ? (
          <div className="round-dial-dots">
            {Array.from({ length: dots }, (_, index) => (
              <i key={index} className={index === activeIndex ? "on" : ""} />
            ))}
          </div>
        ) : null}
      </div>
    );
  }
  return (
    <div
      className={split ? "round-dial round-dial-split" : "round-dial"}
      style={{
        width: size,
        height: size,
        ["--t-bg" as string]: palette.bg,
        ["--t-ink" as string]: ink,
        ["--t-fill" as string]: fill,
        ["--t-accent" as string]: accent,
        ["--t-track" as string]: palette.track,
        ["--t-ring" as string]: accent,
        ["--k" as string]: size / 104,
      }}
      aria-hidden="true"
    >
      <div className="round-dial-bg" />
      <div className="round-dial-track" />
      <div className="round-dial-level" style={{ opacity: on ? 1 : 0.35 }} />
      <div className="round-dial-fill" />
      <div className="round-dial-copy">
        <div className="round-dial-name">{name || "Page"}</div>
        {showScene ? <div className="round-dial-scene">{scene}</div> : null}
      </div>
      {dots > 0 ? (
        <div className="round-dial-dots">
          {Array.from({ length: dots }, (_, index) => (
            <i key={index} className={index === activeIndex ? "on" : ""} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
