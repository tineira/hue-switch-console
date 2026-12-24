// "Access points over time" on the Wi-Fi networks page: its texts and the geometry of its two
// charts. The numbers come from lib/wifi-history.ts; nothing is counted here. Pure, no React.

import { AP_NONE, AP_OTHER, isApId, shareTexts } from "@/lib/wifi-ap";
import {
  HISTORY_HOURS,
  apLabel,
  hourTime,
  slotOf,
  type ApHistory,
  type ApSlot,
  type HistoryWindow,
  type HomeTotals,
  type Timeline,
} from "@/lib/wifi-history";
import { signalText } from "@/lib/wifi-signal";

// ---------------------------------------------------------------- texts

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n: number) => String(n).padStart(2, "0");

const dateText = (date: Date) => `${MONTHS[date.getMonth()]} ${date.getDate()}`;

/** "Dec 16", in the reader's time zone. */
export function dayText(history: Pick<ApHistory, "start">, hour: number): string {
  return dateText(new Date(hourTime(history, hour)));
}

/** "Dec 16, 14:05" of a time in ms. */
export function momentText(ms: number): string {
  const date = new Date(ms);
  return `${dateText(date)}, ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** "Dec 16, 14:00". */
export function stampText(history: Pick<ApHistory, "start">, hour: number): string {
  return momentText(hourTime(history, hour));
}

/** "36 hours", "7 days", "2.5 days". */
export function lengthText(win: HistoryWindow): string {
  const hours = win.to - win.from;
  if (hours < 48) return `${hours} hours`;
  const days = hours / 24;
  return `${Number.isInteger(days) ? days : days.toFixed(1)} days`;
}

/** "Dec 16, 14:00 – now · 7 days". */
export function windowText(history: Pick<ApHistory, "start">, win: HistoryWindow): string {
  const end = win.to === HISTORY_HOURS ? "now" : stampText(history, win.to);
  return `${stampText(history, win.from)} – ${end} · ${lengthText(win)}`;
}

/** One decimal: "3.7". */
export const one = (n: number) => n.toFixed(1);

/** "A", "A and B", "A, B and C". */
export function listText(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** The CSS color of an access point's marks (app/globals.css). Never for text. */
export function apColor(slots: Map<string, ApSlot>, ap: string): string {
  if (ap === AP_NONE) return "var(--ap-none)";
  const slot = slotOf(slots, ap);
  return slot === "neutral" ? "var(--ap-neutral)" : `var(--ap-${slot})`;
}

// ---------------------------------------------------------------- the 30-day timeline

/** One path per access point, in a box 720 wide and `timeline.switches` tall. */
export function timelinePaths(tl: Timeline, slots: Map<string, ApSlot>): { ap: string; color: string; d: string }[] {
  const paths = new Map<string, string>();
  for (const step of tl.steps) {
    let y = tl.switches;
    for (const { ap, switches } of step.parts) {
      if (switches <= 0) continue;
      const top = y - switches;
      // A hairline between steps, as wide as in a 6-hour step whatever the step is.
      paths.set(ap, `${paths.get(ap) ?? ""}M${step.from} ${y.toFixed(3)}V${top.toFixed(3)}h${(step.to - step.from - 0.8).toFixed(1)}V${y.toFixed(3)}z`);
      y = top;
    }
  }
  return [...paths].map(([ap, d]) => ({ ap, color: apColor(slots, ap), d }));
}

/** What the timeline holds at an hour: "Dec 3, 08:00 · Living room 3.7 · Upstairs 3.3"; null when nothing was reported there. */
export function timelineStepText(history: Pick<ApHistory, "start" | "names">, tl: Timeline, hour: number): string | null {
  const step = tl.steps.find(({ from, to }) => hour >= from && hour < to) ?? tl.steps[tl.steps.length - 1];
  if (!step) return null;
  const parts = step.parts.filter(({ switches }) => switches >= 0.05).map(({ ap, switches }) => `${apLabel(ap, history.names)} ${one(switches)}`);
  return `${stampText(history, step.from)} · ${parts.length ? parts.join(" · ") : "no report"}`;
}

// ---------------------------------------------------------------- the flow's data

export type FlowPart = {
  ap: string;
  /** Of the switch's reported time, 0 to 1. */
  share: number;
  /** "97%", "<1%". */
  pct: string;
  /** Average dBm; null for time without Wi-Fi. */
  signal: number | null;
};

/** The first firmware that reports access points (contract #124). */
const AP_FIRMWARE: Record<string, string> = { Simple: "0.11.0", Round: "0.19.0" };

/** "Simple 0.11.0 or later", for a product's name; "newer firmware" for one not known here. */
export function apFirmwareText(product: string): string {
  return Object.hasOwn(AP_FIRMWARE, product) ? `${product} ${AP_FIRMWARE[product]} or later` : "newer firmware";
}

/** A switch as the page knows it: its name, and what to say when it has no history. */
export type FlowLabel = {
  mac: string;
  label: string;
  /** "Simple" or "Round": named when the switch needs newer firmware. */
  product?: string;
  /** It reports its access points; false for older firmware. Not given counts as yes. */
  reports?: boolean;
};

export type FlowSwitch = { mac: string; name: string; parts: FlowPart[] };

export type FlowAp = {
  ap: string;
  name: string;
  /** It is an access point with an id, so it can be named. */
  nameable: boolean;
  /** It shows its bare id: it could have a name and has none. */
  bare: boolean;
  color: string;
  /** Average number of switches on it: the number to show. */
  switches: number;
  /** Seen only in the hour that is still running: it has no average yet. */
  fresh: boolean;
  /** Its node's height, in switches. */
  shares: number;
};

export type FlowData = {
  /** Those that reported in the window, in the history's order. */
  switches: FlowSwitch[];
  /** Most used first, then other access points, then no Wi-Fi. */
  aps: FlowAp[];
  /**
   * Switches that reported nothing in the window. `ever`: they did at some point in the 30 days.
   * `firmware`: the product whose newer firmware it needs to report at all, else null.
   */
  silent: { mac: string; name: string; ever: boolean; firmware: string | null }[];
};

export function flowData(
  history: ApHistory,
  totals: HomeTotals,
  labels: FlowLabel[],
  slots: Map<string, ApSlot>,
): FlowData {
  const known = new Map(labels.map((item) => [item.mac, item]));
  const switches: FlowSwitch[] = [];
  const silent: FlowData["silent"] = [];
  totals.switches.forEach((sw, i) => {
    const label = known.get(sw.mac);
    const name = label?.label.trim() || sw.mac;
    if (sw.seconds <= 0) {
      const ever = history.switches[i].ap_hours.some(([, , seconds]) => seconds > 0);
      silent.push({ mac: sw.mac, name, ever, firmware: !ever && label?.reports === false ? (label.product ?? "") : null });
      return;
    }
    const pcts = shareTexts(sw.aps.map((total) => total.seconds));
    switches.push({ mac: sw.mac, name, parts: sw.aps.map(({ ap, share, signal }, k) => ({ ap, share, pct: pcts[k], signal })) });
  });
  return {
    switches,
    aps: totals.aps.map(({ ap, switches: average, fresh, shares }) => ({
      ap,
      name: apLabel(ap, history.names),
      nameable: isApId(ap),
      bare: isApId(ap) && !Object.hasOwn(history.names, ap),
      color: apColor(slots, ap),
      switches: average,
      fresh,
      shares,
    })),
    silent,
  };
}

/** "3.7 switches on average"; `short` drops the last words. `fresh`: no average yet. */
export function apCountText(switches: number, short = false, fresh = false): string {
  if (fresh) return "since this hour";
  if (switches < 0.05) return "under 0.1 switches";
  return `${one(switches)} switches${short ? "" : " on average"}`;
}

// ---------------------------------------------------------------- hover, focus and pin

/** What the diagram singles out: a switch, an access point, or one band (both). */
export type FlowFocus = { sw?: string; ap?: string };

/** The parent's pin: "mac:<mac>" or "ap:<id>". */
export function pinFocus(pinned: string | null): FlowFocus | null {
  if (pinned?.startsWith("mac:")) return { sw: pinned.slice(4) };
  if (pinned?.startsWith("ap:")) return { ap: pinned.slice(3) };
  return null;
}

/** Whether a band belongs to what is singled out. */
export function inFocus(focus: FlowFocus | null, sw: string, ap: string): boolean {
  return !focus || ((focus.sw === undefined || focus.sw === sw) && (focus.ap === undefined || focus.ap === ap));
}

function partText(part: FlowPart, names: Record<string, string>): string {
  if (part.ap === AP_NONE) return `${part.pct} without Wi-Fi`;
  const where = part.ap === AP_OTHER ? "other access points" : apLabel(part.ap, names);
  const signal = part.signal === null ? "" : ` (${signalText(part.signal)})`;
  return `${part.pct} on ${where}${signal}`;
}

const countText = (n: number) => `${n} ${n === 1 ? "switch" : "switches"}`;

/** The line above the diagram: the focused item's numbers, or the window in a sentence. */
export function readoutText(data: FlowData, focus: FlowFocus | null, names: Record<string, string>): string {
  const n = data.switches.length;
  if (focus?.sw !== undefined) {
    const sw = data.switches.find(({ mac }) => mac === focus.sw);
    if (!sw) return `${data.silent.find(({ mac }) => mac === focus.sw)?.name ?? "This switch"}: no report in this time.`;
    const parts = focus.ap === undefined ? sw.parts : sw.parts.filter(({ ap }) => ap === focus.ap);
    return `${sw.name}: ${parts.map((part) => partText(part, names)).join(" · ")}`;
  }
  if (focus?.ap !== undefined) {
    const ap = data.aps.find((item) => item.ap === focus.ap);
    if (!ap) return `${apLabel(focus.ap, names)}: no switch was on it in this time.`;
    const users = data.switches
      .map((sw) => ({ name: sw.name, part: sw.parts.find((part) => part.ap === ap.ap) }))
      .filter((user): user is { name: string; part: FlowPart } => !!user.part && user.part.share > 0.01)
      .sort((a, b) => b.part.share - a.part.share);
    const head = ap.fresh ? `${ap.name}: since this hour, no average yet` : `${ap.name}: ${one(ap.switches)} of ${countText(n)} on average`;
    return users.length ? `${head}. ${users.map(({ name, part }) => `${name} ${part.pct}`).join(" · ")}` : `${head}.`;
  }
  const top = [...data.aps].filter(({ nameable }) => nameable).sort((a, b) => b.switches - a.switches)[0];
  if (!top) return "No switch reported an access point of its own in this time.";
  // Of its time with Wi-Fi: time without it is not an access point to split with.
  const split = data.switches
    .filter((sw) => {
      const on = sw.parts.filter(({ ap }) => ap !== AP_NONE).map(({ share }) => share);
      return on.length > 1 && Math.max(...on) < 0.75 * on.reduce((sum, share) => sum + share, 0);
    })
    .map(({ name }) => name);
  const rest = split.length
    ? `${listText(split)} ${split.length > 1 ? "split their" : "splits its"} time between access points.`
    : n === 1
      ? `${data.switches[0].name} stays mostly on one access point.`
      : "Every switch stays mostly on one access point.";
  return `${top.name} carries the most: ${one(top.switches)} of ${countText(n)} on average. ${rest}`;
}

/** The footnote's sentences on switches that are not in the diagram; empty when all are. */
export function silentTexts(silent: FlowData["silent"]): string[] {
  const texts: string[] = [];
  const empty = silent.filter(({ ever, firmware }) => !ever && firmware === null).map(({ name }) => name);
  const quiet = silent.filter(({ ever }) => ever).map(({ name }) => name);
  if (quiet.length) {
    texts.push(`${listText(quiet)} ${quiet.length > 1 ? "are" : "is"} not shown: ${quiet.length > 1 ? "they" : "it"} reported nothing in this time.`);
  }
  if (empty.length) {
    texts.push(`${listText(empty)} ${empty.length > 1 ? "are" : "is"} not shown: nothing in ${empty.length > 1 ? "their" : "its"} history yet.`);
  }
  // The words of the switch's open row in the table above, one sentence per product.
  const products = [...new Set(silent.flatMap(({ ever, firmware }) => (!ever && firmware !== null ? [firmware] : [])))];
  for (const product of products) {
    const names = silent.filter(({ ever, firmware }) => !ever && firmware === product).map(({ name }) => name);
    const what = names.length > 1 ? "don't report their access points: they need" : "doesn't report its access points: it needs";
    texts.push(`${listText(names)} ${what} ${apFirmwareText(product)}.`);
  }
  return texts;
}

// ---------------------------------------------------------------- the flow's geometry

const ROW = 28;
const ROW_GAP = 12;
const NODE = 8;
/** Room for an access point's two lines of text. */
const AP_LABEL = 36;
const MAX_AP_GAP = 44;
const MIN_AP_GAP = 4;

export type FlowLayout = {
  width: number;
  height: number;
  /** Narrow: shorter labels. */
  small: boolean;
  nodeWidth: number;
  ribbons: { sw: string; ap: string; d: string; color: string }[];
  switches: { mac: string; top: number; height: number; nodeX: number; labelWidth: number }[];
  aps: { ap: string; nodeX: number; nodeY: number; nodeHeight: number; labelLeft: number; labelTop: number; labelWidth: number; labelHeight: number }[];
};

/**
 * Switches on the left, one row each, all the same height. Access points on the right, each as
 * tall as the switches' shares on it added up, in a slot that also fits its text: with many
 * access points and few switches the right side sets the height, and the rows are centered.
 */
export function flowLayout(data: FlowData, width: number): FlowLayout {
  const small = width < 620;
  const labelLeft = small ? 96 : 150;
  const labelRight = small ? 112 : 190;
  const x0 = labelLeft + 10;
  const x1 = Math.max(x0 + NODE + 24, width - labelRight - 18);
  const n = data.switches.length;
  const rows = n * ROW + Math.max(0, n - 1) * ROW_GAP;
  const heights = data.aps.map((ap) => ap.shares * ROW);
  const slots = heights.map((h) => Math.max(h, AP_LABEL));
  const taken = slots.reduce((sum, slot) => sum + slot, 0);
  const gaps = Math.max(0, data.aps.length - 1);
  const height = Math.max(rows, taken + gaps * MIN_AP_GAP);
  const apGap = gaps ? Math.min(MAX_AP_GAP, (height - taken) / gaps) : 0;
  const rowsTop = (height - rows) / 2;

  const aps: FlowLayout["aps"] = [];
  const fill = new Map<string, number>();
  let y = (height - taken - apGap * gaps) / 2;
  data.aps.forEach((ap, i) => {
    const nodeY = y + (slots[i] - heights[i]) / 2;
    aps.push({
      ap: ap.ap,
      nodeX: x1,
      nodeY,
      nodeHeight: Math.max(heights[i], 1.5),
      labelLeft: x1 + 18,
      labelTop: y,
      labelWidth: Math.max(0, width - x1 - 18),
      labelHeight: slots[i],
    });
    fill.set(ap.ap, nodeY);
    y += slots[i] + apGap;
  });

  const order = new Map(data.aps.map((ap, i) => [ap.ap, i]));
  const color = new Map(data.aps.map((ap) => [ap.ap, ap.color]));
  const mid = (x0 + NODE + x1) / 2;
  const ribbons: FlowLayout["ribbons"] = [];
  const switches: FlowLayout["switches"] = data.switches.map((sw, k) => {
    const top = rowsTop + k * (ROW + ROW_GAP);
    let from = top;
    // Bands leave a switch in the access points' order, so they cross as little as they can.
    for (const part of [...sw.parts].sort((a, b) => (order.get(a.ap) ?? 0) - (order.get(b.ap) ?? 0))) {
      const to = fill.get(part.ap);
      if (to === undefined || part.share <= 0) continue;
      const h = part.share * ROW;
      const t = Math.max(h, 0.6);
      const f = (v: number) => Number(v.toFixed(2));
      ribbons.push({
        sw: sw.mac,
        ap: part.ap,
        color: color.get(part.ap) ?? "var(--ap-neutral)",
        d: `M${x0 + NODE} ${f(from)}C${f(mid)} ${f(from)} ${f(mid)} ${f(to)} ${f(x1)} ${f(to)}V${f(to + t)}C${f(mid)} ${f(to + t)} ${f(mid)} ${f(from + t)} ${x0 + NODE} ${f(from + t)}z`,
      });
      from += h;
      fill.set(part.ap, to + h);
    }
    return { mac: sw.mac, top, height: ROW, nodeX: x0, labelWidth: labelLeft };
  });

  return { width, height, small, nodeWidth: NODE, ribbons, switches, aps };
}
