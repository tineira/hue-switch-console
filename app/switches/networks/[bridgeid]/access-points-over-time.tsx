"use client";

import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { RenameForm } from "@/app/switches/networks/[bridgeid]/access-points";
import {
  apCountText,
  dayText,
  flowData,
  flowLayout,
  inFocus,
  one,
  pinFocus,
  readoutText,
  silentTexts,
  stampText,
  timelinePaths,
  timelineStepText,
  windowText,
  type FlowAp,
  type FlowData,
  type FlowFocus,
  type FlowLabel,
} from "@/app/switches/networks/[bridgeid]/over-time-layout";
import {
  HISTORY_HOURS,
  MIN_WINDOW_HOURS,
  WINDOW_PRESETS,
  clampWindow,
  homeTotals,
  moveWindow,
  presetOf,
  presetWindow,
  resizeWindow,
  timeline,
  type ApHistory,
  type ApSlot,
  type HistoryWindow,
  type Timeline,
} from "@/lib/wifi-history";
import { dbmText, signalLevel } from "@/lib/wifi-signal";

const FOCUS_RING = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-filament";
const SEGMENTS = "inline-flex gap-0.5 rounded-[7px] border border-line p-0.5 text-xs";
const SEGMENT = `rounded-[5px] px-[11px] py-1 text-muted aria-pressed:bg-foreground aria-pressed:text-cream ${FOCUS_RING}`;
const STEP_BUTTON = `rounded-md border border-line px-[9px] py-[5px] text-xs text-muted hover:text-filament aria-disabled:cursor-default aria-disabled:opacity-40 aria-disabled:hover:text-muted ${FOCUS_RING}`;
const LABEL = `flex min-w-0 flex-col justify-center rounded-[5px] leading-tight transition-opacity duration-150 hover:text-filament motion-reduce:transition-none ${FOCUS_RING}`;

type View = "diagram" | "table";

/**
 * How the home's switches spread over its access points: the 30 days as a timeline to pick a
 * window on, and that window as a flow from switches to access points, or as a table with the
 * same numbers. The parent owns the history, the window and the pin (lib/wifi-history.ts).
 */
export function AccessPointsOverTime({
  history,
  switches,
  slots,
  win,
  onWindow,
  pinned,
  onPin,
  onNamed,
  onDrag,
  show = 0,
}: {
  history: ApHistory;
  /** The names to show, and why a switch may have nothing; a switch that is not here shows its MAC. */
  switches: FlowLabel[];
  slots: Map<string, ApSlot>;
  win: HistoryWindow;
  onWindow: (win: HistoryWindow) => void;
  /** "mac:<mac>" or "ap:<id>". */
  pinned: string | null;
  onPin: (id: string | null) => void;
  onNamed: (ap: string, name: string | null) => void;
  /** A pointer starts or stops dragging the window: the parent holds a newer history until it stops. */
  onDrag?: (active: boolean) => void;
  /** Changes each time the page asks to see the pinned item here ("Show in the diagram"). */
  show?: number;
}) {
  const ids = useId();
  const section = useRef<HTMLElement>(null);
  const [view, setView] = useState<View>("diagram");
  const { from, to } = win;
  const tl = useMemo(() => timeline(history), [history]);
  const data = useMemo(
    () => flowData(history, homeTotals(history, { from, to }), switches, slots),
    [history, from, to, switches, slots],
  );

  // A pin set outside (a switch's row in the table above) is shown where it can be seen.
  const [seenPin, setSeenPin] = useState(pinned);
  if (pinned !== seenPin) {
    setSeenPin(pinned);
    if (pinned) setView("diagram");
  }

  // Each "Show in the diagram" is a request, also for the switch that is pinned already.
  const [seenShow, setSeenShow] = useState(show);
  if (show !== seenShow) {
    setSeenShow(show);
    setView("diagram");
  }

  // Escape lets go of the pin from anywhere on the page, except where Escape already means
  // something: a field or a form that closes on it.
  useEffect(() => {
    if (!pinned) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest("form, input, textarea, select, [role=dialog]")) return;
      onPin(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [pinned, onPin]);

  // That request brings the keyboard here: to the pinned item, or to the heading when this
  // window doesn't show it.
  const asked = useRef(show);
  useEffect(() => {
    if (show === asked.current) return;
    asked.current = show;
    const root = section.current;
    if (!root) return;
    const item = pinned ? [...root.querySelectorAll<HTMLElement>("[data-pin]")].find((element) => element.dataset.pin === pinned) : undefined;
    // The page scrolls here by itself, smoothly: the focus must not jump ahead of it.
    (item ?? root.querySelector<HTMLElement>("h2"))?.focus({ preventScroll: true });
  }, [show, pinned]);

  const heading = (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <h2 id={`${ids}-title`} tabIndex={-1} className={`rounded-sm text-base font-medium ${FOCUS_RING}`}>
        Access points over time
      </h2>
      <span className="text-muted">How the switches spread over them</span>
      {tl.switches > 0 ? (
        <span role="group" aria-label="Show as" className={`${SEGMENTS} ml-auto`}>
          {(["diagram", "table"] as const).map((id) => (
            <button key={id} type="button" aria-pressed={view === id} className={SEGMENT} onClick={() => setView(id)}>
              {id === "diagram" ? "Diagram" : "Table"}
            </button>
          ))}
        </span>
      ) : null}
    </div>
  );

  if (tl.switches === 0) {
    return (
      <section ref={section} id="access-points-over-time" aria-labelledby={`${ids}-title`} className="flex flex-col gap-4 rounded-xl border border-line bg-cream p-4 text-sm">
        {heading}
        <p className="text-muted">
          Nothing to show yet. A switch reports its access point each time it checks in; the first hours appear here once one does.
        </p>
      </section>
    );
  }

  const silent = silentTexts(data.silent);
  return (
    <section
      ref={section}
      id="access-points-over-time"
      aria-labelledby={`${ids}-title`}
      className="flex flex-col gap-4 rounded-xl border border-line bg-cream p-4 text-sm"
    >
      {heading}
      <WindowPicker history={history} tl={tl} slots={slots} win={win} onWindow={onWindow} onDrag={onDrag} />
      {data.switches.length === 0 ? (
        <p className="rounded-lg bg-background px-3 py-[9px]">No switch reported in this time. Choose another time on the chart.</p>
      ) : view === "diagram" ? (
        <Flow history={history} data={data} pinned={pinned} onPin={onPin} onNamed={onNamed} />
      ) : (
        <ShareTable data={data} />
      )}
      <p className="max-w-[900px] text-xs text-muted">
        {view === "diagram" && data.switches.length > 0
          ? "Every switch has the same height; a band is the share of its reported time on that access point. "
          : null}
        Time without power is not counted, and a long outage can be missing.
        {silent.map((text) => ` ${text}`)}
      </p>
    </section>
  );
}

// ---------------------------------------------------------------- the timeline and its window

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const sameWindow = (a: HistoryWindow, b: HistoryWindow) => a.from === b.from && a.to === b.to;

type Drag = {
  /** An edge, the whole window, or a new one drawn from `hour`. */
  mode: "from" | "to" | "pan" | "new";
  hour: number;
  /** The window when the drag started: a drag moves from it, not from wherever it got to. */
  win: HistoryWindow;
};

const KEY_STEPS: Record<string, number> = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -24, PageUp: 24 };

function WindowPicker({
  history,
  tl,
  slots,
  win,
  onWindow,
  onDrag,
}: {
  history: ApHistory;
  tl: Timeline;
  slots: Map<string, ApSlot>;
  win: HistoryWindow;
  onWindow: (win: HistoryWindow) => void;
  onDrag?: (active: boolean) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const told = useRef(onDrag);
  useEffect(() => {
    told.current = onDrag;
  }, [onDrag]);
  // Gone in the middle of a drag: the parent is not left waiting for its end.
  useEffect(
    () => () => {
      if (drag.current) told.current?.(false);
    },
    [],
  );
  const [hover, setHover] = useState<number | null>(null);
  const paths = useMemo(() => timelinePaths(tl, slots), [tl, slots]);
  const preset = presetOf(win);
  const length = win.to - win.from;
  const atStart = win.from <= 0;
  const atEnd = win.to >= HISTORY_HOURS;
  const left = `${(win.from / HISTORY_HOURS) * 100}%`;
  const end = `${(win.to / HISTORY_HOURS) * 100}%`;
  const right = `${((HISTORY_HOURS - win.to) / HISTORY_HOURS) * 100}%`;

  function change(next: HistoryWindow) {
    if (!sameWindow(next, win)) onWindow(next);
  }

  function hourAt(event: ReactPointerEvent): number {
    const box = track.current?.getBoundingClientRect();
    if (!box || box.width <= 0) return 0;
    return clamp(Math.round(((event.clientX - box.left) / box.width) * HISTORY_HOURS), 0, HISTORY_HOURS);
  }

  function start(event: ReactPointerEvent<HTMLElement>, mode?: "from" | "to") {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // The pointer is gone already. Without the capture its release can be missed: `move` checks.
    }
    const hour = hourAt(event);
    if (!drag.current) onDrag?.(true);
    drag.current = { mode: mode ?? (hour >= win.from && hour <= win.to ? "pan" : "new"), hour, win };
  }

  function move(event: ReactPointerEvent) {
    const hour = hourAt(event);
    // A mouse button released outside the chart, where no event told this.
    if (drag.current && event.pointerType === "mouse" && event.buttons === 0) stop();
    const dragging = drag.current;
    if (!dragging) {
      if (event.pointerType === "mouse") setHover(Math.min(hour, HISTORY_HOURS - 1));
      return;
    }
    if (dragging.mode === "pan") change(moveWindow(dragging.win, hour - dragging.hour));
    else if (dragging.mode === "new") {
      if (Math.abs(hour - dragging.hour) >= MIN_WINDOW_HOURS) change(clampWindow({ from: dragging.hour, to: hour }));
    } else change(resizeWindow(dragging.win, dragging.mode, hour));
  }

  function stop() {
    if (!drag.current) return;
    drag.current = null;
    onDrag?.(false);
  }

  function key(event: ReactKeyboardEvent, edge: "from" | "to") {
    const step = KEY_STEPS[event.key];
    const hour = step ? win[edge] + step : event.key === "Home" ? 0 : event.key === "End" ? HISTORY_HOURS : null;
    if (hour === null) return;
    event.preventDefault();
    change(resizeWindow(win, edge, hour));
  }

  const handle = (edge: "from" | "to") => (
    <div
      role="slider"
      tabIndex={0}
      aria-label={edge === "from" ? "Start of the time window" : "End of the time window"}
      aria-valuemin={edge === "from" ? 0 : win.from + MIN_WINDOW_HOURS}
      aria-valuemax={edge === "from" ? win.to - MIN_WINDOW_HOURS : HISTORY_HOURS}
      aria-valuenow={win[edge]}
      aria-valuetext={edge === "to" && atEnd ? "Now" : stampText(history, win[edge])}
      // 24 px to grab, reaching outward from its edge, so the two never cover each other.
      className={`absolute -top-[3px] -bottom-[3px] w-6 cursor-ew-resize touch-none rounded-sm ${FOCUS_RING}`}
      style={{ left: edge === "from" ? `calc(${left} - 18px)` : `calc(${end} - 6px)` }}
      onPointerDown={(event) => start(event, edge)}
      onPointerMove={move}
      onPointerUp={stop}
      onPointerCancel={stop}
      onKeyDown={(event) => key(event, edge)}
    >
      <i className={`absolute top-0 bottom-0 w-1.5 rounded-[3px] border border-cream bg-foreground ${edge === "from" ? "left-[15px]" : "left-[3px]"}`} />
    </div>
  );

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span role="group" aria-label="Time window" className={SEGMENTS}>
          {WINDOW_PRESETS.map(({ id, label }) => (
            <button key={id} type="button" aria-pressed={preset === id} className={SEGMENT} onClick={() => change(presetWindow(id))}>
              {label}
            </button>
          ))}
        </span>
        <span className="inline-flex gap-1.5">
          <button
            type="button"
            aria-label="Earlier"
            aria-disabled={atStart}
            className={STEP_BUTTON}
            onClick={() => change(moveWindow(win, -length))}
          >
            ←
          </button>
          <button
            type="button"
            aria-label="Later"
            aria-disabled={atEnd}
            className={STEP_BUTTON}
            onClick={() => change(moveWindow(win, length))}
          >
            →
          </button>
        </span>
        <span className="font-medium">{windowText(history, win)}</span>
        <span className="ml-auto text-xs text-muted">
          {hover === null ? "Drag on the chart to choose the time" : timelineStepText(history, tl, hover)}
        </span>
      </div>
      <div className="relative mx-[7px] h-16">
        <div
          ref={track}
          data-timeline=""
          className="absolute inset-0 cursor-grab touch-pan-y"
          onPointerDown={(event) => start(event)}
          onPointerMove={move}
          onPointerUp={stop}
          onPointerCancel={stop}
          onPointerLeave={() => {
            if (!drag.current) setHover(null);
          }}
        >
          <svg
            role="img"
            aria-label="Number of switches on each access point over the last 30 days"
            viewBox={`0 0 ${HISTORY_HOURS} ${tl.switches}`}
            preserveAspectRatio="none"
            className="block h-full w-full"
          >
            {paths.map(({ ap, color, d }) => (
              <path key={ap} d={d} fill={color} />
            ))}
          </svg>
          <div className="absolute top-0 bottom-0 left-0 bg-cream opacity-[.72]" style={{ width: left }} />
          <div className="absolute top-0 right-0 bottom-0 bg-cream opacity-[.72]" style={{ width: right }} />
          <div className="absolute -top-[3px] -bottom-[3px] rounded border-[1.5px] border-foreground" style={{ left, right }} />
        </div>
        {handle("from")}
        {handle("to")}
      </div>
      <div aria-hidden="true" className="mx-[7px] flex justify-between text-xs text-muted">
        {[0, 180, 360, 540].map((hour) => (
          <span key={hour}>{dayText(history, hour)}</span>
        ))}
        <span>Now</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- the flow

/** The width to draw in: measured, and until then the page's full width. */
function useWidth(initial: number) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(initial);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const fit = () => {
      const measured = Math.floor(element.clientWidth);
      if (measured > 0) setWidth(measured);
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [box, width] as const;
}

function Flow({
  history,
  data,
  pinned,
  onPin,
  onNamed,
}: {
  history: ApHistory;
  data: FlowData;
  pinned: string | null;
  onPin: (id: string | null) => void;
  onNamed: (ap: string, name: string | null) => void;
}) {
  const [box, width] = useWidth(1206);
  const [hot, setHot] = useState<FlowFocus | null>(null);
  const layout = useMemo(() => flowLayout(data, width), [data, width]);
  const shown = (item: FlowFocus) =>
    (item.sw === undefined || data.switches.some(({ mac }) => mac === item.sw)) && (item.ap === undefined || data.aps.some(({ ap }) => ap === item.ap));
  // A label that a newer answer took away while it was hovered never says it was left.
  const focus = hot && shown(hot) ? hot : pinFocus(pinned);
  // A pin on something this window doesn't have dims nothing; the line above says so.
  const lit = focus && shown(focus) ? focus : null;
  const toggle = (id: string) => onPin(pinned === id ? null : id);
  const leave = () => setHot(null);

  return (
    <>
      {/* On a phone it runs to three lines: the room is kept, so the diagram doesn't jump under a finger. */}
      <p aria-live="polite" className="min-h-10 rounded-lg bg-background px-3 py-[9px] max-sm:min-h-[78px]">
        {readoutText(data, focus, history.names)}
      </p>
      <div ref={box} className="relative">
        <div role="group" aria-label="Switches and the access points they were on" className="relative" style={{ height: layout.height }}>
          <svg aria-hidden="true" width={layout.width} height={layout.height} className="block">
            {layout.ribbons.map((ribbon) => (
              <path
                key={`${ribbon.sw} ${ribbon.ap}`}
                d={ribbon.d}
                fill={ribbon.color}
                fillOpacity={!lit ? 0.5 : inFocus(lit, ribbon.sw, ribbon.ap) ? 0.85 : 0.08}
                className="transition-[fill-opacity] duration-150 motion-reduce:transition-none"
                onMouseEnter={() => setHot({ sw: ribbon.sw, ap: ribbon.ap })}
                onMouseLeave={leave}
              />
            ))}
            {layout.switches.map((sw) => (
              <rect key={sw.mac} x={sw.nodeX} y={sw.top} width={layout.nodeWidth} height={sw.height} rx={2} fill="var(--muted)" />
            ))}
            {layout.aps.map((ap, i) => (
              <rect key={ap.ap} x={ap.nodeX} y={ap.nodeY} width={layout.nodeWidth} height={ap.nodeHeight} rx={Math.min(2, ap.nodeHeight / 2)} fill={data.aps[i].color} />
            ))}
          </svg>
          {layout.switches.map((place, i) => {
            const sw = data.switches[i];
            const dim = lit && (lit.sw === undefined ? !sw.parts.some((part) => part.ap === lit.ap && part.share > 0.01) : lit.sw !== sw.mac);
            return (
              <button
                key={sw.mac}
                type="button"
                title={sw.name}
                data-pin={`mac:${sw.mac}`}
                aria-pressed={pinned === `mac:${sw.mac}`}
                className={`${LABEL} absolute left-0 text-right ${dim ? "opacity-35" : ""}`}
                style={{ top: place.top, height: place.height, width: place.labelWidth }}
                onClick={() => toggle(`mac:${sw.mac}`)}
                onMouseEnter={() => setHot({ sw: sw.mac })}
                onMouseLeave={leave}
                onFocus={() => setHot({ sw: sw.mac })}
                onBlur={leave}
              >
                <span className="truncate font-medium">{sw.name}</span>
              </button>
            );
          })}
          {layout.aps.map((place, i) => {
            const ap = data.aps[i];
            const dim = lit && (lit.ap === undefined ? !data.switches.some((sw) => sw.mac === lit.sw && sw.parts.some((part) => part.ap === ap.ap)) : lit.ap !== ap.ap);
            return (
              <ApLabel
                key={ap.ap}
                bridgeid={history.bridgeid}
                ap={ap}
                stored={Object.hasOwn(history.names, ap.ap) ? history.names[ap.ap] : null}
                sub={apCountText(ap.switches, layout.small, ap.fresh)}
                pressed={pinned === `ap:${ap.ap}`}
                dim={!!dim}
                style={{ left: place.labelLeft, top: place.labelTop, width: place.labelWidth, height: place.labelHeight }}
                formWidth={Math.min(288, layout.width)}
                onPick={() => toggle(`ap:${ap.ap}`)}
                onEnter={() => setHot({ ap: ap.ap })}
                onLeave={leave}
                onNamed={onNamed}
              />
            );
          })}
        </div>
      </div>
    </>
  );
}

/** An access point's name and number beside its node, and the pencil that names it. */
function ApLabel({
  bridgeid,
  ap,
  stored,
  sub,
  pressed,
  dim,
  style,
  formWidth,
  onPick,
  onEnter,
  onLeave,
  onNamed,
}: {
  bridgeid: string;
  ap: FlowAp;
  /** The name its owner gave it; null without one. */
  stored: string | null;
  sub: string;
  pressed: boolean;
  dim: boolean;
  style: { left: number; top: number; width: number; height: number };
  formWidth: number;
  onPick: () => void;
  onEnter: () => void;
  onLeave: () => void;
  onNamed: (ap: string, name: string | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const pencil = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);

  // Back to the pencil the field was opened from.
  useEffect(() => {
    if (wasEditing.current && !editing) pencil.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  if (editing) {
    return (
      <div className="absolute z-20" style={style}>
        <div
          className="absolute top-0 right-0 rounded-xl border border-line bg-cream p-2.5 shadow-[0_6px_20px_rgb(0_0_0/0.16)]"
          style={{ width: formWidth }}
        >
          <RenameForm
            bridgeid={bridgeid}
            ap={ap.ap}
            name={stored}
            onDone={(saved) => {
              if (saved) onNamed(ap.ap, saved.name);
              setEditing(false);
            }}
          />
        </div>
      </div>
    );
  }
  return (
    <div
      className={`group absolute z-10 flex items-center gap-1 transition-opacity duration-150 motion-reduce:transition-none ${dim ? "opacity-35" : ""}`}
      style={style}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <button type="button" title={ap.name} data-pin={`ap:${ap.ap}`} aria-pressed={pressed} className={`${LABEL} text-left`} onClick={onPick} onFocus={onEnter} onBlur={onLeave}>
        <span className={`max-w-full truncate font-medium ${ap.bare ? "font-mono" : ""}`}>{ap.name}</span>
        <span className="text-xs text-muted">{sub}</span>
      </button>
      {ap.nameable ? (
        <button
          ref={pencil}
          type="button"
          title={stored ? "Rename" : "Name"}
          aria-label={stored ? `Rename ${stored}` : `Name access point ${ap.ap}`}
          className={`grid size-7 flex-none place-items-center rounded-md text-muted opacity-0 hover:bg-background hover:text-filament focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100 ${FOCUS_RING}`}
          onClick={() => {
            onLeave();
            setEditing(true);
          }}
        >
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 20h4L19 9l-4-4L4 16z" />
            <path d="M13 7l4 4" />
          </svg>
        </button>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- the table

function ShareTable({ data }: { data: FlowData }) {
  const cell = "border-t border-line px-3 py-2 whitespace-nowrap";
  return (
    // `relative`: the cells' hidden texts are absolute, and would otherwise widen the page, not this box.
    <div role="region" aria-label="Share of time on each access point, by switch" tabIndex={0} className={`relative overflow-x-auto ${FOCUS_RING}`}>
      <table className="w-full min-w-[640px] border-separate border-spacing-0">
        <thead>
          <tr>
            <th scope="col" className="px-3 py-2.5 text-left font-medium text-muted">
              Switch
            </th>
            {data.aps.map((ap) => (
              <th key={ap.ap} scope="col" className="px-3 py-2.5 text-left font-medium whitespace-nowrap text-muted">
                <span aria-hidden="true" className="mr-[7px] inline-block size-2.5 rounded-[3px]" style={{ background: ap.color }} />
                <span className={ap.bare ? "font-mono" : ""}>{ap.name}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.switches.map((sw) => (
            <tr key={sw.mac}>
              <th scope="row" className={`${cell} text-left font-medium`}>
                {sw.name}
              </th>
              {data.aps.map((ap) => {
                const part = sw.parts.find((item) => item.ap === ap.ap);
                if (!part) {
                  return (
                    <td key={ap.ap} className={cell}>
                      <span aria-hidden="true">–</span>
                      <span className="sr-only">No time</span>
                    </td>
                  );
                }
                const weak = part.signal !== null && signalLevel(part.signal) === "weak";
                return (
                  <td key={ap.ap} className={cell}>
                    <span className={part.share >= 0.5 ? "font-semibold" : ""}>{part.pct}</span>
                    {part.signal !== null ? (
                      <>
                        {" "}
                        <span className={`text-xs ${weak ? "text-warn" : "text-muted"}`}>
                          {dbmText(part.signal)}
                          {weak ? <span className="sr-only">, weak</span> : null}
                        </span>
                      </>
                    ) : null}
                  </td>
                );
              })}
            </tr>
          ))}
          <tr>
            <th scope="row" className={`${cell} text-left font-medium`}>
              Switches on average
            </th>
            {data.aps.map((ap) => (
              <td key={ap.ap} className={`${cell} font-semibold`}>
                {ap.fresh ? "since this hour" : ap.switches < 0.05 ? "under 0.1" : one(ap.switches)}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}
