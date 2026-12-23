"use client";

import { useId, useState, type PointerEvent, type ReactNode } from "react";
import { apColor, apFirmwareText, stampText, windowText } from "@/app/switches/networks/[bridgeid]/over-time-layout";
import { AP_NONE, isApId, shareTexts } from "@/lib/wifi-ap";
import type { HomeSwitch } from "@/lib/wifi-api";
import {
  HISTORY_HOURS,
  WINDOW_PRESETS,
  apLabel,
  chartStepHours,
  chartSteps,
  presetOf,
  presetWindow,
  switchTotals,
  type ApHistory,
  type ApSlot,
  type ChartStep,
  type HistoryWindow,
  type SwitchHistory as SwitchHours,
} from "@/lib/wifi-history";
import { keyAlert, productName, switchName } from "@/lib/wifi-home";
import { dbmText, reasonText, signalText, uptimeText, type WifiSignal } from "@/lib/wifi-signal";

/** The home's 30 days of history as the page has them: one load for the table's rows and the diagram. */
export type HistoryLoad =
  | { status: "loading" }
  | { status: "error"; text: string }
  | { status: "ready"; history: ApHistory; slots: Map<string, ApSlot> };

/** First Round firmware that reports its transmit power (docs/device-api.md, "Wi-Fi report"). */
const TX_FIRMWARE = "0.18.0";

const LINK_BUTTON =
  "inline-flex min-h-6 items-center text-xs text-muted underline underline-offset-2 hover:text-filament disabled:opacity-50";

/** "11 Wi-Fi drops in the 6 days since it started. The last: …"; null when the switch reports no count. */
export function dropsSentence(signal: WifiSignal | null): string | null {
  if (!signal || signal.drops === null) return null;
  const span = signal.uptimeMin !== null && signal.uptimeMin >= 1 ? `in the ${uptimeText(signal.uptimeMin)} since it started` : "since it started";
  if (signal.drops === 0) return `No Wi-Fi drops ${span}.`;
  const last = signal.reason !== null ? ` The last: ${reasonText(signal.reason)}.` : "";
  return `${signal.drops} Wi-Fi ${signal.drops === 1 ? "drop" : "drops"} ${span}.${last}`;
}

/** What the switch's key icon means for it, in a sentence. */
export function keyNote(item: HomeSwitch): string {
  switch (keyAlert(item)) {
    case "blocked":
      return "Blocked. Its buttons still work, but it does not sync with the console until it is set up again over USB.";
    case "unusual":
      return "It came back with a different Wi-Fi key. It gets no Wi-Fi changes until you block it or confirm it with Setup.";
    case "firmware":
      return "It checked in with older firmware than before. It gets no Wi-Fi changes until this clears.";
    case "unconfirmed":
      return "It reported a Wi-Fi key the console hasn't confirmed. It gets no Wi-Fi changes until you block it or confirm it with Setup.";
    default:
      break;
  }
  if (item.key === "confirmed") return "Its Wi-Fi key was confirmed over USB.";
  if (item.key === "trusted") {
    return "Its Wi-Fi key was trusted on first use. It gets networks and passwords like the others; Setup over USB can confirm it.";
  }
  return "It has not reported a Wi-Fi key yet.";
}

/**
 * What a switch's row opens to in the Switches table: its share of time on each access point in
 * the page's window, its access point and signal over that window, its transmit power when it has
 * that history, then its drops and what its key means.
 */
export function SwitchHistory({
  item,
  load,
  onRetry,
  win,
  onWindow,
  onShow,
}: {
  item: HomeSwitch;
  load: HistoryLoad;
  /** "Try again" after a load that failed. */
  onRetry: () => void;
  /** The page's window, shared with the diagram. */
  win: HistoryWindow;
  onWindow: (win: HistoryWindow) => void;
  /** "Show in the diagram". */
  onShow: () => void;
}) {
  const name = switchName(item);
  const facts = (
    <>
      {dropsSentence(item.wifi_signal) ? <p className="text-xs text-muted">{dropsSentence(item.wifi_signal)}</p> : null}
      <p className="text-xs text-muted">{keyNote(item)}</p>
    </>
  );

  if (load.status !== "ready") {
    return (
      <div className="flex flex-col gap-2">
        {load.status === "loading" ? (
          <p role="status" className="text-sm text-muted">
            Loading the history…
          </p>
        ) : (
          // Not an alert: every open row says this, and the diagram's place under the table is the one that announces it.
          <p className="text-sm text-danger">
            {load.text}{" "}
            <button type="button" className="font-medium underline underline-offset-2" onClick={onRetry}>
              Try again
            </button>
          </p>
        )}
        {facts}
      </div>
    );
  }

  const { history, slots } = load;
  const hours = history.switches.find((sw) => sw.mac === item.mac);
  const hasAp = hours?.ap_hours.some(([, , seconds]) => seconds > 0) ?? false;
  const hasTx = (hours?.tx_hours.length ?? 0) > 0;
  const noAp = item.reports_access_points
    ? "Nothing in its history yet. It fills in as the switch checks in."
    : `${name} doesn't report its access points: it needs ${apFirmwareText(productName(item.product))}.`;
  // A Round keeps this history only from the console release that added it; a Simple has none.
  const noTx =
    item.product === "round" && !hasTx
      ? item.wifi_signal?.txPower != null
        ? "No transmit power history yet: the console keeps it from the switch's next reports on."
        : `No transmit power history: a Round reports it from firmware ${TX_FIRMWARE}.`
      : null;

  if (!hours || (!hasAp && !hasTx)) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-sm text-muted">{noAp}</p>
        {noTx ? <p className="text-xs text-muted">{noTx}</p> : null}
        {facts}
      </div>
    );
  }

  const totals = switchTotals(hours, win);
  // The window starts before this switch's first data: say since when, so the empty start of
  // the charts doesn't read as silence.
  const first = Math.min(...hours.ap_hours.filter(([, , seconds]) => seconds > 0).map(([hour]) => hour), ...hours.tx_hours.map(([hour]) => hour));
  const since = first >= win.from + 2 && first < win.to ? `Data since ${stampText(history, first)}` : null;
  const shares = shareTexts(totals.aps.map((total) => total.seconds));
  const picked = presetOf(win);
  const onlyNone = totals.aps.length === 1 && totals.aps[0].ap === AP_NONE;

  let left: ReactNode;
  if (!hasAp) left = <p className="text-sm text-muted">{noAp}</p>;
  else if (totals.seconds === 0) left = <p className="text-sm text-muted">No reports in this time. Pick a longer one.</p>;
  else {
    left = (
      <>
        <ul aria-label={`Time of ${name} on each access point`} className="flex flex-col gap-2.5">
          {totals.aps.map((total, i) => {
            const label = apLabel(total.ap, history.names);
            const color = apColor(slots, total.ap);
            return (
              <li key={total.ap} className="flex flex-col gap-[5px]">
                <div className="flex items-center gap-2">
                  <span aria-hidden="true" className="size-2.5 flex-none rounded-[3px]" style={{ background: color }} />
                  <span title={label} className={`min-w-0 truncate font-medium ${isApId(total.ap) && label === total.ap ? "font-mono" : ""}`}>
                    {label}
                  </span>
                  {total.signal !== null ? (
                    <span className="ml-auto whitespace-nowrap text-xs text-muted">
                      {signalText(total.signal)} avg
                    </span>
                  ) : null}
                  <span className={`min-w-10 text-right font-medium ${total.signal === null ? "ml-auto" : ""}`}>{shares[i]}</span>
                </div>
                <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-[3px] bg-line">
                  <div className="h-full min-w-0.5 rounded-[3px]" style={{ width: `${total.share * 100}%`, background: color }} />
                </div>
              </li>
            );
          })}
        </ul>
        {onlyNone ? <p className="text-xs text-muted">It had no Wi-Fi in all the time it reported here.</p> : null}
      </>
    );
  }

  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="font-medium">{hasAp ? "Time on each access point" : "Transmit power over time"}</span>
        <span role="group" aria-label="Time shown" className="inline-flex gap-0.5 rounded-[7px] border border-line p-0.5 text-xs">
          {WINDOW_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              aria-pressed={picked === preset.id}
              className={`rounded-[5px] px-[11px] py-1 ${picked === preset.id ? "bg-foreground text-cream" : "text-muted hover:text-filament"}`}
              onClick={() => onWindow(presetWindow(preset.id))}
            >
              {preset.label}
            </button>
          ))}
        </span>
        <span className="text-xs text-muted">
          {windowText(history, win)}
          {since ? ` · ${since}` : null}
        </span>
        {hasAp ? (
          <button type="button" className={`${LINK_BUTTON} ml-auto`} aria-label={`Show ${name} in the diagram`} onClick={onShow}>
            Show in the diagram
          </button>
        ) : null}
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-x-10 gap-y-4">
        <div className="flex min-w-0 flex-col gap-2.5">{left}</div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <Charts
            name={name}
            hours={hours}
            history={history}
            slots={slots}
            win={win}
            signal={hasAp}
            power={hasTx}
          />
          {noTx ? <p className="mt-1.5 text-xs text-muted">{noTx}</p> : null}
          <div className="mt-1.5 flex flex-col gap-1.5">{facts}</div>
        </div>
      </div>
    </div>
  );
}

/** What a step of the signal chart says. */
function stepText(step: ChartStep, history: ApHistory): string {
  const when = stampText(history, step.from);
  if (step.ap === null) return `${when} · no report`;
  if (step.ap === AP_NONE || step.signal === null) return `${when} · No Wi-Fi`;
  return `${when} · ${apLabel(step.ap, history.names)} · ${signalText(step.signal)}`;
}

function powerText(step: ChartStep): string {
  if (step.power === null) return "Transmit power: no report";
  return `Transmit power: ${dbmText(step.power)}${step.limit !== null ? ` · limited to ${dbmText(step.limit)} on battery` : ""}`;
}

/** The charts' words for someone who can't see them: what the window holds, in counts. */
function signalSummary(steps: ChartStep[], history: ApHistory): string {
  const counts = new Map<string, number>();
  let low: number | null = null;
  let high: number | null = null;
  for (const step of steps) {
    if (step.ap === null) continue;
    counts.set(step.ap, (counts.get(step.ap) ?? 0) + 1);
    if (step.signal !== null) {
      low = Math.min(low ?? step.signal, step.signal);
      high = Math.max(high ?? step.signal, step.signal);
    }
  }
  if (counts.size === 0) return "No reports in this time.";
  const parts = [...counts].sort((a, b) => b[1] - a[1]).map(([ap, n]) => `${apLabel(ap, history.names)} in ${n}`);
  const silent = steps.length - [...counts.values()].reduce((sum, n) => sum + n, 0);
  const range = low === null || high === null ? "" : low === high ? ` Signal ${dbmText(low)}.` : ` Signal from ${dbmText(low)} to ${dbmText(high)}.`;
  return `Of ${steps.length} steps, mostly on ${parts.join(", ")}${silent > 0 ? `, no report in ${silent}` : ""}.${range}`;
}

function powerSummary(steps: ChartStep[]): string {
  const powers = steps.flatMap((step) => (step.power === null ? [] : [step.power]));
  if (powers.length === 0) return "No reports in this time.";
  const low = Math.min(...powers);
  const high = Math.max(...powers);
  const limits = steps.flatMap((step) => (step.limit === null ? [] : [step.limit]));
  const limited = limits.length > 0 ? ` Limited on battery to ${dbmText(Math.min(...limits))} in ${limits.length} of ${steps.length} steps.` : "";
  return `${low === high ? dbmText(low) : `From ${dbmText(low)} to ${dbmText(high)}`}.${limited}`;
}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** Signal chart: 50 units tall, −40 dBm at the top and −90 at the bottom. */
const SIGNAL_H = 50;
/** Power chart: 0 to 22 dBm. */
const POWER_H = 22;

/**
 * The signal chart and, under it on the same time scale, the transmit power chart. One point in
 * time is read on both: by the pointer over either, or with the arrow keys on the slider that
 * covers them.
 */
function Charts({
  name,
  hours,
  history,
  slots,
  win,
  signal: hasSignal,
  power: hasPower,
}: {
  name: string;
  hours: SwitchHours;
  history: ApHistory;
  slots: Map<string, ApSlot>;
  win: HistoryWindow;
  /** The switch has access point history: draw the signal chart. */
  signal: boolean;
  /** It has transmit power history: draw that chart. */
  power: boolean;
}) {
  const ids = useId();
  const [at, setAt] = useState<number | null>(null);
  // Another window starts without a point picked. The charts stay mounted: a refresh that only
  // renumbers the hours must not take the keyboard away from them.
  const shown = `${win.from}-${win.to}`;
  const [seen, setSeen] = useState(shown);
  if (shown !== seen) {
    setSeen(shown);
    setAt(null);
  }
  const steps = chartSteps(hours, win);
  const count = steps.length;
  const step = at !== null && at < count ? steps[at] : null;
  const stepHours = chartStepHours(win);
  // A chart with nothing to draw in this time is left out; the text beside it says so.
  const signal = hasSignal && steps.some((s) => s.ap !== null);
  const power = hasPower && steps.some((s) => s.power !== null);
  const every = stepHours <= 1 ? "per hour" : `every ${stepHours} h`;

  // One path per color: the area under the signal, faint, and its top edge, solid.
  const areas = new Map<string, { area: string; edge: string; none: boolean }>();
  let limitLine = "";
  let powerArea = "";
  let powerEdge = "";
  steps.forEach((s, k) => {
    if (signal && s.ap !== null) {
      const none = s.ap === AP_NONE || s.signal === null;
      const color = apColor(slots, none ? AP_NONE : s.ap);
      const path = areas.get(color) ?? { area: "", edge: "", none };
      const y = none ? 0 : clamp(-40 - (s.signal as number), 1, SIGNAL_H - 3);
      path.area += `M${k} ${y}h1.02V${SIGNAL_H}h-1.02z`;
      if (!none) path.edge += `M${k} ${y}h1.02v2.6h-1.02z`;
      areas.set(color, path);
    }
    if (power && s.power !== null) {
      const y = POWER_H - clamp(s.power, 0, POWER_H - 1);
      powerArea += `M${k} ${y}h1.02V${POWER_H}h-1.02z`;
      powerEdge += `M${k} ${y}h1.02v1.3h-1.02z`;
      if (s.limit !== null) limitLine += `M${k} ${clamp(POWER_H - s.limit - 1.9, 0, POWER_H - 1.3)}h1.02v1.3h-1.02z`;
    }
  });

  function point(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0) return;
    setAt(clamp(Math.floor(((event.clientX - box.left) / box.width) * count), 0, count - 1));
  }
  function leave(event: PointerEvent<HTMLDivElement>) {
    // A finger lifting keeps what it picked; a mouse leaving clears it.
    if (event.pointerType === "mouse") setAt(null);
  }

  const marker = step ? <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-px bg-foreground" style={{ left: `${(((at as number) + 0.5) / count) * 100}%` }} /> : null;
  const box = "relative min-w-0 flex-1 touch-pan-y overflow-hidden rounded-[5px] border border-line bg-cream";
  const axis = "relative w-[38px] flex-none text-[11px] leading-3 text-muted";
  const readout = [signal && step ? stepText(step, history) : null, power && step ? powerText(step) : null].filter(Boolean).join(" · ");
  const from = stampText(history, win.from);
  const to = win.to === HISTORY_HOURS ? "Now" : stampText(history, win.to);

  if (!signal && !power) {
    // With access point history, the list beside this already says there are no reports.
    return hasSignal ? null : <p className="text-sm text-muted">No transmit power reports in this time. Pick a longer one.</p>;
  }
  return (
    <div className="relative flex flex-col gap-1.5 rounded-md has-focus-visible:outline-2 has-focus-visible:outline-offset-4 has-focus-visible:outline-filament">
      <input
        type="range"
        className="sr-only"
        min={0}
        max={count - 1}
        step={1}
        value={step ? (at as number) : count - 1}
        aria-label={`Point in time on the charts of ${name}`}
        aria-valuetext={step ? readout : `${to}. Use the arrow keys to read a point in time.`}
        aria-describedby={`${ids}-keys`}
        onChange={(event) => setAt(Number(event.target.value))}
        onFocus={() => setAt((known) => known ?? count - 1)}
        onBlur={() => setAt(null)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setAt(null);
        }}
      />
      <span id={`${ids}-keys`} className="sr-only">
        Arrow keys move one step, Home and End go to the ends.
      </span>
      {signal ? (
        <>
          <div className="flex gap-2">
            <div className={`${box} h-[88px]`} onPointerMove={point} onPointerDown={point} onPointerLeave={leave}>
              <svg
                role="img"
                aria-label={`Access point and signal of ${name}, ${windowText(history, win)}. ${signalSummary(steps, history)}`}
                viewBox={`0 0 ${count} ${SIGNAL_H}`}
                preserveAspectRatio="none"
                className="absolute inset-0 size-full"
              >
                {[...areas].map(([color, path]) => (
                  <g key={color} fill={color}>
                    <path d={path.area} fillOpacity={path.none ? 0.45 : 0.28} />
                    {path.edge ? <path d={path.edge} /> : null}
                  </g>
                ))}
              </svg>
              {/* −67 and −75 dBm: where strong ends and weak begins. */}
              <div aria-hidden="true" className="absolute inset-x-0 top-[54%] border-t border-dashed border-muted opacity-60" />
              <div aria-hidden="true" className="absolute inset-x-0 top-[70%] border-t border-dashed border-muted opacity-60" />
              {marker}
            </div>
            <div aria-hidden="true" className={axis}>
              <span className="absolute top-[20%]">Strong</span>
              <span className="absolute top-[55%]">Fair</span>
              <span className="absolute top-[78%]">Weak</span>
            </div>
          </div>
          <div className="mr-[46px] flex justify-between gap-2 text-xs text-muted">
            <span>{from}</span>
            <span className="text-center text-foreground">{step ? stepText(step, history) : `Signal, average ${every}`}</span>
            <span>{to}</span>
          </div>
        </>
      ) : null}
      {power ? (
        <div className={`flex flex-col gap-1.5 ${signal ? "mt-2" : ""}`}>
          <div className="text-xs font-medium">{step ? powerText(step) : `Transmit power, highest ${every}, dBm`}</div>
          <div className="flex gap-2">
            <div className={`${box} h-[46px]`} onPointerMove={point} onPointerDown={point} onPointerLeave={leave}>
              <svg
                role="img"
                aria-label={`Transmit power of ${name}, ${windowText(history, win)}. ${powerSummary(steps)}`}
                viewBox={`0 0 ${count} ${POWER_H}`}
                preserveAspectRatio="none"
                className="absolute inset-0 size-full"
              >
                <path d={powerArea} fill="var(--ap-none)" fillOpacity={0.28} />
                <path d={powerEdge} fill="var(--muted)" />
                <path d={limitLine} fill="var(--warn)" />
              </svg>
              {marker}
            </div>
            <div aria-hidden="true" className={axis}>
              <span className="absolute top-0.5">20</span>
              <span className="absolute top-3.5">14</span>
              <span className="absolute top-[25px]">8.5</span>
            </div>
          </div>
          {signal ? null : (
            <div className="mr-[46px] flex justify-between gap-2 text-xs text-muted">
              <span>{from}</span>
              <span>{to}</span>
            </div>
          )}
          {limitLine ? (
            <div className="flex items-center gap-1.5 text-xs text-muted">
              <span aria-hidden="true" className="h-[3px] w-3.5 flex-none bg-warn" />
              The most it transmits on battery, learned after drops
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
