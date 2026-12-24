"use client";

import Link from "next/link";
import { useId, useState, type PointerEvent, type ReactNode } from "react";
import { apColor, apFirmwareText, lengthText, momentText, stampText } from "@/app/switches/networks/[bridgeid]/over-time-layout";
import type { ReportsLoad } from "@/app/switches/networks/[bridgeid]/use-switch-reports";
import { BATTERY_EMPTY, BATTERY_LOW, batteryLow, batteryText, batteryTone } from "@/lib/battery";
import { chartData, stopAt, type ChartData, type ChartMark, type ChartStop } from "@/lib/switch-reports";
import { AP_NONE, isApId, shareTexts } from "@/lib/wifi-ap";
import type { HomeSwitch } from "@/lib/wifi-api";
import {
  HISTORY_HOURS,
  WINDOW_PRESETS,
  apLabel,
  chartStepHours,
  presetOf,
  presetWindow,
  switchTotals,
  type ApHistory,
  type ApSlot,
  type HistoryWindow,
} from "@/lib/wifi-history";
import { keyAlert, productName, switchName } from "@/lib/wifi-home";
import { dbmText, reasonText, signalText, uptimeText, type WifiSignal } from "@/lib/wifi-signal";

/** The home's 30 days of hourly history as the page has them: one load for the table's rows and the diagram. */
export type HistoryLoad =
  | { status: "loading" }
  | { status: "error"; text: string }
  | { status: "ready"; history: ApHistory; slots: Map<string, ApSlot> };

/** First Round firmware that reports its transmit power (docs/device-api.md, "Wi-Fi report"). */
const TX_FIRMWARE = "0.18.0";

/** "11 Wi-Fi drops in the 6 days since it started. The last: …"; null when there were none, or it reports no count. */
export function dropsSentence(signal: WifiSignal | null): string | null {
  if (!signal || !signal.drops) return null;
  const span = signal.uptimeMin !== null && signal.uptimeMin >= 1 ? `in the ${uptimeText(signal.uptimeMin)} since it started` : "since it started";
  const last = signal.reason !== null ? ` The last: ${reasonText(signal.reason)}.` : "";
  return `${signal.drops} Wi-Fi ${signal.drops === 1 ? "drop" : "drops"} ${span}.${last}`;
}

/** What the switch's key icon means for it, in a sentence; null for a confirmed key, which needs nothing. */
export function keyNote(item: HomeSwitch): string | null {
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
  if (item.key === "confirmed") return null;
  if (item.key === "trusted") {
    return "Its Wi-Fi key was trusted on first use. It gets networks and passwords like the others; Setup over USB can confirm it.";
  }
  return "It has not reported a Wi-Fi key yet.";
}

/**
 * What a switch's row opens to in the Switches table: its share of time on each access point in
 * the page's window, then on one time scale its signal, its transmit power and its battery, with
 * its Wi-Fi drops and restarts marked on them, and what needs saying about its drops and its key.
 */
export function SwitchHistory({
  item,
  load,
  reports,
  onRetry,
  win,
  onWindow,
}: {
  item: HomeSwitch;
  load: HistoryLoad;
  /** Its check-ins over the window. */
  reports: ReportsLoad;
  /** "Try again" after a load that failed. */
  onRetry: () => void;
  /** The page's window, shared with the diagram. */
  win: HistoryWindow;
  onWindow: (win: HistoryWindow) => void;
}) {
  const name = switchName(item);
  const drops = dropsSentence(item.wifi_signal);
  const key = keyNote(item);
  const facts =
    drops || key ? (
      <div className="flex flex-col gap-1.5 text-xs text-muted">
        {drops ? <p>{drops}</p> : null}
        {key ? <p>{key}</p> : null}
      </div>
    ) : null;
  const settings = (
    <Link
      href={`/switches/${item.mac}`}
      aria-label={`Settings of ${name}`}
      className="ml-auto inline-flex min-h-6 items-center text-xs text-muted underline underline-offset-2 hover:text-filament"
    >
      Switch settings
    </Link>
  );
  const only = (text: ReactNode) => (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        {text}
        {settings}
      </div>
      {facts}
    </div>
  );

  const loading = (
    <p role="status" className="text-sm text-muted">
      Loading the history…
    </p>
  );
  if (load.status === "loading") return only(loading);
  if (load.status === "error") {
    return only(
      // Not an alert: every open row says this, and the diagram's place under the table is the one that announces it.
      <p className="text-sm text-danger">
        {load.text}{" "}
        <button type="button" className="font-medium underline underline-offset-2" onClick={onRetry}>
          Try again
        </button>
      </p>,
    );
  }

  const { history, slots } = load;
  const hours = history.switches.find((sw) => sw.mac === item.mac) ?? { mac: item.mac, ap_hours: [], tx_hours: [] };
  const checkIns = reports.status === "ready" ? reports.reports : reports.status === "loading" ? reports.last : null;
  const data = chartData(history, hours, win, checkIns);
  const hasAp = hours.ap_hours.some(([, , seconds]) => seconds > 0);
  const hasTx = hours.tx_hours.length > 0 || data.stops.some((stop) => stop.power !== null);
  const hasBattery = checkIns?.has_battery ?? false;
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

  if (!hasAp && !hasTx && !hasBattery && !checkIns?.since) {
    if (reports.status === "loading") return only(loading);
    if (reports.status === "error") {
      return only(
        <p className="text-sm text-danger">
          Couldn&apos;t load its check-ins.{" "}
          <button type="button" className="font-medium underline underline-offset-2" onClick={reports.retry}>
            Try again
          </button>
        </p>,
      );
    }
    return only(
      <div className="flex min-w-0 flex-col gap-2">
        <p className="text-sm text-muted">{noAp}</p>
        {noTx ? <p className="text-xs text-muted">{noTx}</p> : null}
      </div>,
    );
  }

  const totals = switchTotals(hours, win);
  // The window starts before this switch's first data: say since when, so the empty start of
  // the charts doesn't read as silence.
  const first = Math.min(...hours.ap_hours.filter(([, , seconds]) => seconds > 0).map(([hour]) => hour), ...hours.tx_hours.map(([hour]) => hour));
  const since = first >= win.from + 2 && first < win.to ? `Data since ${stampText(history, first)}` : null;
  const span = `${momentText(data.from)} – ${win.to === HISTORY_HOURS ? "now" : momentText(data.to)} · ${lengthText(win)}`;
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
        <span className="font-medium">{hasAp ? "Time on each access point" : "Over time"}</span>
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
          {span}
          {since ? ` · ${since}` : null}
        </span>
        {settings}
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-x-10 gap-y-4">
        <div className="flex min-w-0 flex-col gap-2.5">{left}</div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <Charts
            name={name}
            data={data}
            names={history.names}
            slots={slots}
            span={span}
            live={win.to === HISTORY_HOURS}
            stepHours={chartStepHours(win)}
            battery={hasBattery ? { fullAt: checkIns?.battery_full_at ?? null } : null}
          />
          {reports.status === "error" ? (
            <p className="mt-1.5 text-xs text-warn">
              Couldn&apos;t load its check-ins. What shows here is the hourly history.{" "}
              <button type="button" className="font-medium underline underline-offset-2" onClick={reports.retry}>
                Try again
              </button>
            </p>
          ) : null}
          {noTx ? <p className="mt-1.5 text-xs text-muted">{noTx}</p> : null}
          {facts ? <div className="mt-1.5">{facts}</div> : null}
        </div>
      </div>
    </div>
  );
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** "2 Wi-Fi drops: lost the access point's beacon", "Restarted, now on 0.21.0". */
function markText(mark: ChartMark): string {
  if (mark.kind === "restart") {
    return `${mark.count === 1 ? "Restarted" : `Restarted ${mark.count} times`}${mark.firmware ? `, now on ${mark.firmware}` : ""}`;
  }
  return `${plural(mark.count, "Wi-Fi drop")}${mark.reason !== null ? `: ${reasonText(mark.reason)}` : ""}`;
}

const silent = (stop: ChartStop) => stop.ap === null && stop.signal === null && stop.power === null && stop.battery === null;

/** What a stop of the charts says: when, the access point and the signal, and what happened. */
function stopText(stop: ChartStop, names: Record<string, string>): string {
  const reading = silent(stop)
    ? ["no report"]
    : stop.ap === AP_NONE
      ? ["No Wi-Fi"]
      : [stop.ap !== null ? apLabel(stop.ap, names) : null, stop.signal !== null ? signalText(stop.signal) : null];
  return [momentText(stop.from), ...reading, ...stop.marks.map(markText)].filter(Boolean).join(" · ");
}

function powerText(stop: ChartStop): string {
  if (stop.power === null) return "Transmit power: no report";
  return `Transmit power: ${dbmText(stop.power)}${stop.limit !== null ? ` · limited to ${dbmText(stop.limit)} on battery` : ""}`;
}

const levelText = (stop: ChartStop) => (stop.battery === null ? "Battery: no report" : `Battery: ${batteryText(stop.battery)}`);

/** "from -72 dBm to -47 dBm", or the one value; null without any. */
function rangeText(values: (number | null)[], text: (value: number) => string): string | null {
  let low = Infinity;
  let high = -Infinity;
  for (const value of values) {
    if (value === null) continue;
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  if (low > high) return null;
  return low === high ? text(low) : `from ${text(low)} to ${text(high)}`;
}

/** The charts' words for someone who can't see them. */
function signalSummary(data: ChartData, names: Record<string, string>): string {
  const time = new Map<string, number>();
  for (const stop of data.stops) {
    const label = silent(stop) ? "no report" : stop.ap === null ? "access point not reported" : apLabel(stop.ap, names);
    time.set(label, (time.get(label) ?? 0) + stop.to - stop.from);
  }
  const parts = [...time].sort((a, b) => b[1] - a[1]);
  const shares = shareTexts(parts.map(([, ms]) => ms));
  const signal = rangeText(data.stops.map((stop) => stop.signal), dbmText);
  return `${parts.map(([label], i) => `${label} ${shares[i]}`).join(", ")} of this time.${signal ? ` Signal ${signal}.` : ""}`;
}

function countMarks(marks: ChartMark[], kind: ChartMark["kind"]): number {
  return marks.reduce((sum, mark) => sum + (mark.kind === kind ? mark.count : 0), 0);
}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** Every chart is this wide in its own units, whatever time it shows. */
const WIDTH = 1000;
/** Signal chart: 50 units tall, −40 dBm at the top and −90 at the bottom. */
const SIGNAL_H = 50;
/** Power chart: 0 to 22 dBm. */
const POWER_H = 22;
/** Battery chart: 0 to 100%, and room for the line at 100. */
const BATTERY_H = 104;

type Paint = { area: string; edge: string };

/** One path per color: the area under a value, faint, and its top edge, solid. */
class Paths {
  readonly byColor = new Map<string, Paint>();

  add(color: string, x: number, width: number, y: number, height: number, edge: number | null) {
    const path = this.byColor.get(color) ?? { area: "", edge: "" };
    path.area += `M${x} ${y}h${width}V${height}h-${width}z`;
    if (edge !== null) path.edge += `M${x} ${y}h${width}v${edge}h-${width}z`;
    this.byColor.set(color, path);
  }
}

function Areas({ paths }: { paths: Paths }) {
  return [...paths.byColor].map(([color, path]) => (
    <g key={color} fill={color}>
      <path d={path.area} fillOpacity={path.edge ? 0.28 : 0.45} />
      {path.edge ? <path d={path.edge} /> : null}
    </g>
  ));
}

const AXIS = "relative w-[38px] flex-none text-[11px] leading-3 text-muted";

/**
 * The signal, the transmit power and the battery, one under the other on the same time scale. One
 * point in time is read on all of them: by the pointer over any, or with the arrow keys on the
 * slider that covers them.
 */
function Charts({
  name,
  data,
  names,
  slots,
  span,
  live,
  stepHours,
  battery,
}: {
  name: string;
  data: ChartData;
  /** The access points' names. */
  names: Record<string, string>;
  slots: Map<string, ApSlot>;
  /** The time they show, in words. */
  span: string;
  /** It ends now. */
  live: boolean;
  /** Hours per step where the hourly history fills in. */
  stepHours: number;
  /** null: the switch never reported a level, so there is no battery chart. */
  battery: { fullAt: string | null } | null;
}) {
  const ids = useId();
  const [picked, setAt] = useState<number | null>(null);
  const { from, to, stops, marks } = data;
  const last = stops.length - 1;
  // The moment being read, ms. A refresh moves the charts along under it; one that just left at the
  // start stays there. Another window drops it.
  const near = (to - from) / 100;
  const at = picked !== null && picked >= from - near && picked <= to + near ? clamp(picked, from, to) : null;
  if (at !== null && at !== picked) setAt(at);
  const index = at === null ? null : stopAt(stops, at);
  const stop = index === null ? null : stops[index];
  const middle = (i: number) => (stops[i].from + stops[i].to) / 2;

  // A chart with nothing to draw in this time is left out; the text beside it says so.
  const signal = stops.some((s) => s.signal !== null || s.ap !== null);
  const power = stops.some((s) => s.power !== null);
  const level = battery !== null && stops.some((s) => s.battery !== null);
  const x = (ms: number) => Math.round(((ms - from) / (to - from)) * WIDTH * 100) / 100;

  const signalPaths = new Paths();
  const powerPaths = new Paths();
  const batteryPaths = new Paths();
  let limitLine = "";
  for (const s of stops) {
    const left = x(s.from);
    // A hair wider, so that no seam shows between two.
    const width = Math.round((Math.max(x(s.to) - left, 0.6) + 0.15) * 100) / 100;
    if (s.ap === AP_NONE) signalPaths.add(apColor(slots, AP_NONE), left, width, 0, SIGNAL_H, null);
    else if (s.signal !== null) {
      const color = s.ap === null ? "var(--ap-neutral)" : apColor(slots, s.ap);
      signalPaths.add(color, left, width, clamp(-40 - s.signal, 1, SIGNAL_H - 3), SIGNAL_H, 2.6);
    }
    if (s.power !== null) powerPaths.add("var(--muted)", left, width, POWER_H - clamp(s.power, 0, POWER_H - 1), POWER_H, 1.3);
    if (s.limit !== null) limitLine += `M${left} ${clamp(POWER_H - s.limit - 1.9, 0, POWER_H - 1.3)}h${width}v1.3h-${width}z`;
    if (s.battery !== null) batteryPaths.add(levelColor(s.battery), left, width, Math.min(BATTERY_H - s.battery, BATTERY_H - 6), BATTERY_H, 6);
  }

  function point(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0) return;
    setAt(from + clamp((event.clientX - box.left) / box.width, 0, 1) * (to - from));
  }
  function leave(event: PointerEvent<HTMLDivElement>) {
    // A finger lifting keeps what it picked; a mouse leaving clears it.
    if (event.pointerType === "mouse") setAt(null);
  }

  if (!signal && !power && !level) {
    return <p className="text-sm text-muted">No check-ins in this time. Pick a longer one.</p>;
  }

  const lines = (kind: ChartMark["kind"]) => marks.filter((mark) => mark.kind === kind).map((mark) => `M${x(mark.at)} 0V100`).join("");
  const dropLines = lines("drop");
  const restartLines = lines("restart");
  const over = (
    <>
      {marks.length > 0 ? (
        <svg aria-hidden="true" viewBox={`0 0 ${WIDTH} 100`} preserveAspectRatio="none" className="pointer-events-none absolute inset-0 size-full" fill="none">
          <path d={restartLines} stroke="var(--foreground)" strokeWidth={1.5} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
          <path d={dropLines} stroke="var(--danger)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        </svg>
      ) : null}
      {stop ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 w-px bg-foreground"
          style={{ left: `${(((at as number) - from) / (to - from)) * 100}%` }}
        />
      ) : null}
    </>
  );
  const box = {
    className: "relative min-w-0 flex-1 touch-pan-y overflow-hidden rounded-[5px] border border-line bg-cream",
    onPointerMove: point,
    onPointerDown: point,
    onPointerLeave: leave,
  };
  const every = stepHours <= 1 ? "per hour" : `every ${stepHours} h`;
  // Where the console has only hours: all of it, or the part before the first check-in it kept.
  const hourly =
    data.hourlyUntil === null ? "" : data.hourlyUntil >= to ? `, average ${every}` : `, average ${every} until ${momentText(data.hourlyUntil)}`;
  const now = live ? "Now" : momentText(to);
  const readout = stop
    ? [stopText(stop, names), power ? powerText(stop) : null, level ? levelText(stop) : null].filter(Boolean).join(" · ")
    : "";
  const dropCount = countMarks(marks, "drop");
  const restartCount = countMarks(marks, "restart");
  const happened = [dropCount ? plural(dropCount, "Wi-Fi drop") : null, restartCount ? plural(restartCount, "restart") : null].filter(Boolean).join(", ");
  const limited = rangeText(stops.map((s) => s.limit), dbmText);
  const powers = rangeText(stops.map((s) => s.power), dbmText);
  const levels = rangeText(stops.map((s) => s.battery), (value) => `${value}%`);
  // Under the first chart, whichever it is.
  const times = (
    <div className="mr-[46px] flex justify-between gap-2 text-xs text-muted">
      <span>{momentText(from)}</span>
      <span className="text-center text-foreground">{stop ? stopText(stop, names) : signal ? `Signal${hourly}` : null}</span>
      <span>{now}</span>
    </div>
  );

  return (
    <div className="relative flex flex-col gap-1.5 rounded-md has-focus-visible:outline-2 has-focus-visible:outline-offset-4 has-focus-visible:outline-filament">
      <input
        type="range"
        className="sr-only"
        min={0}
        max={last}
        step={1}
        value={index ?? last}
        aria-label={`Point in time on the charts of ${name}`}
        aria-valuetext={stop ? readout : `${now}. Use the arrow keys to read a point in time.`}
        aria-describedby={`${ids}-keys`}
        onChange={(event) => setAt(middle(Number(event.target.value)))}
        onFocus={() => setAt((known) => known ?? middle(last))}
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
            <div {...box} className={`${box.className} h-[88px]`}>
              <svg
                role="img"
                aria-label={`Access point and signal of ${name}, ${span}. ${signalSummary(data, names)}${happened ? ` ${happened}.` : ""}`}
                viewBox={`0 0 ${WIDTH} ${SIGNAL_H}`}
                preserveAspectRatio="none"
                className="absolute inset-0 size-full"
              >
                <Areas paths={signalPaths} />
              </svg>
              {/* −67 and −75 dBm: where strong ends and weak begins. */}
              <div aria-hidden="true" className="absolute inset-x-0 top-[54%] border-t border-dashed border-muted opacity-60" />
              <div aria-hidden="true" className="absolute inset-x-0 top-[70%] border-t border-dashed border-muted opacity-60" />
              {over}
            </div>
            <div aria-hidden="true" className={AXIS}>
              <span className="absolute top-[20%]">Strong</span>
              <span className="absolute top-[55%]">Fair</span>
              <span className="absolute top-[78%]">Weak</span>
            </div>
          </div>
          {times}
        </>
      ) : null}
      {power ? (
        <div className={`flex flex-col gap-1.5 ${signal ? "mt-2" : ""}`}>
          <div className="text-xs font-medium">
            {stop ? powerText(stop) : `Transmit power${hourly.replace("average", "highest")}, dBm`}
          </div>
          <div className="flex gap-2">
            <div {...box} className={`${box.className} h-[46px]`}>
              <svg
                role="img"
                aria-label={`Transmit power of ${name}, ${span}: ${powers}.${limited ? ` Limited on battery to ${limited.replace(/^from /, "")} in part of it.` : ""}`}
                viewBox={`0 0 ${WIDTH} ${POWER_H}`}
                preserveAspectRatio="none"
                className="absolute inset-0 size-full"
              >
                <Areas paths={powerPaths} />
                <path d={limitLine} fill="var(--warn)" />
              </svg>
              {over}
            </div>
            <div aria-hidden="true" className={AXIS}>
              <span className="absolute top-0.5">20</span>
              <span className="absolute top-3.5">14</span>
              <span className="absolute top-[25px]">8.5</span>
            </div>
          </div>
          {signal ? null : times}
          {limitLine ? (
            <div className="flex items-center gap-1.5 text-xs text-muted">
              <span aria-hidden="true" className="h-[3px] w-3.5 flex-none bg-warn" />
              The most it transmits on battery, learned after drops
            </div>
          ) : null}
        </div>
      ) : null}
      {battery && level ? (
        <div className={`flex flex-col gap-1.5 ${signal || power ? "mt-2" : ""}`}>
          <div className="flex flex-wrap justify-between gap-x-3 text-xs">
            <span className={`font-medium ${stop && batteryLow(stop.battery) ? batteryTone(stop.battery) : ""}`}>{stop ? levelText(stop) : "Battery"}</span>
            {battery.fullAt ? <span className="mr-[46px] text-muted">Last at 100%: {momentText(Date.parse(battery.fullAt))}</span> : null}
          </div>
          <div className="flex gap-2">
            <div {...box} className={`${box.className} h-[56px]`}>
              <svg
                role="img"
                aria-label={`Battery of ${name}, ${span}: ${levels}.`}
                viewBox={`0 0 ${WIDTH} ${BATTERY_H}`}
                preserveAspectRatio="none"
                className="absolute inset-0 size-full"
              >
                <Areas paths={batteryPaths} />
              </svg>
              {/* Where it counts as low. */}
              <div
                aria-hidden="true"
                className="absolute inset-x-0 border-t border-dashed border-muted opacity-60"
                style={{ top: `${((BATTERY_H - BATTERY_LOW) / BATTERY_H) * 100}%` }}
              />
              {over}
            </div>
            <div aria-hidden="true" className={AXIS}>
              <span className="absolute top-0">100%</span>
              <span className="absolute top-[23px]">50</span>
              <span className="absolute top-[40px]">20</span>
            </div>
          </div>
          {signal || power ? null : times}
        </div>
      ) : battery ? (
        <p className="mt-1.5 text-xs text-muted">No battery level in this time. A Round connected to a computer reports none.</p>
      ) : null}
      {happened ? (
        <div className="mt-0.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          {dropCount ? (
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="h-3 flex-none border-l-2 border-danger" />
              {plural(dropCount, "Wi-Fi drop")}
            </span>
          ) : null}
          {restartCount ? (
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="h-3 flex-none border-l-2 border-dashed border-foreground" />
              {plural(restartCount, "restart")}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The battery's own color: green, then the colors its icon takes when it is low. */
function levelColor(level: number): string {
  return level <= BATTERY_EMPTY ? "var(--danger)" : level <= BATTERY_LOW ? "var(--warn)" : "var(--ok)";
}
