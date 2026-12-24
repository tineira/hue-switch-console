"use client";

import { useEffect, useRef, useState } from "react";
import type { ReportRange, SwitchReports } from "@/lib/switch-reports";
import { getSwitchReports } from "@/lib/wifi-api";

/** One switch's check-ins as its open row has them. `last`: another time's, to show meanwhile. */
export type ReportsLoad =
  | { status: "loading"; last: SwitchReports | null }
  | { status: "error"; retry: () => void }
  | { status: "ready"; reports: SwitchReports };

/** While the page is open the switch checks in every 30 s; the charts follow at half that pace, and those of days, where a minute is less than a pixel, slower. */
const REFRESH_MS = 60_000;
const REFRESH_DAYS_MS = 10 * 60_000;
/** How often to look whether a refresh is due. */
const TICK_MS = 15_000;
/** The window changes on every step of a drag in the diagram: ask once it rests. */
const SETTLE_MS = 250;

/** The answer has the shape the charts read: anything else counts as a failed load. */
function isReports(data: unknown): data is SwitchReports {
  const reports = data as Partial<SwitchReports> | null;
  return (
    !!reports &&
    typeof reports.from === "string" &&
    typeof reports.to === "string" &&
    Array.isArray(reports.points) &&
    Array.isArray(reports.drops) &&
    Array.isArray(reports.restarts)
  );
}

/** Loads a switch's check-ins for a range, and again from time to time while the range ends now and the page is visible. */
export function useSwitchReports(mac: string, { hours, end }: ReportRange): ReportsLoad {
  const key = `${mac} ${hours} ${end ?? "now"}`;
  /** The last answer (`reports`), and the range asked for that failed since. */
  const [loaded, setLoaded] = useState<{ key: string; mac: string; reports: SwitchReports } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [asked, setAsked] = useState(0);
  const first = useRef(true);

  useEffect(() => {
    let current = true;
    let at = 0;
    const every = hours <= 24 ? REFRESH_MS : REFRESH_DAYS_MS;
    async function refresh() {
      at = Date.now();
      const result = await getSwitchReports(mac, { hours, end });
      if (!current) return;
      if (result.ok && isReports(result.data)) {
        setLoaded({ key, mac, reports: result.data });
        setFailed(null);
      } else setFailed(key);
    }
    /** Also when the page comes back: what it missed while hidden is due at once. */
    function due() {
      if (end === null && at !== 0 && document.visibilityState === "visible" && Date.now() - at >= every - 1000) void refresh();
    }
    const start = window.setTimeout(() => void refresh(), first.current ? 0 : SETTLE_MS);
    first.current = false;
    const timer = window.setInterval(due, TICK_MS);
    document.addEventListener("visibilitychange", due);
    return () => {
      current = false;
      // Whatever failed is asked again when the page comes back to it.
      setFailed(null);
      window.clearTimeout(start);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", due);
    };
  }, [key, mac, hours, end, asked]);

  // A refresh that fails is quiet: the charts on screen stay.
  if (loaded?.key === key) return { status: "ready", reports: loaded.reports };
  if (failed === key) {
    return {
      status: "error",
      retry: () => setAsked((n) => n + 1),
    };
  }
  return { status: "loading", last: loaded?.mac === mac ? loaded.reports : null };
}
