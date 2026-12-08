import { roundThemeById, type RoundTheme } from "@/lib/round-themes";
import type { PageFace } from "@/lib/types";

/**
 * Sample light level the Fill preview rises to: low enough that the name and scene
 * line sit clearly over the background, with the dots over the fill.
 */
const FILL_SAMPLE_LEVEL = 40;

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
  /** Classic face only: tap and double tap are two lights, so the disc is split in halves. */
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
          ["--t-scene" as string]: palette.mute,
          ["--level" as string]: `${on ? FILL_SAMPLE_LEVEL : 0}%`,
          ["--k" as string]: size / 104,
        }}
        aria-hidden="true"
      >
        <div className="round-dial-bg" />
        <div className="round-dial-rise" />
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
