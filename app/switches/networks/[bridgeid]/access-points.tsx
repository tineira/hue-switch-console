"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/app/button-styles";
import { agoText, minutesSince } from "@/lib/ago";
import { AP_NAME_MAX, AP_OTHER, isApId, shareTexts, type ApDetails, type ApPeriodId } from "@/lib/wifi-ap";
import { getAccessPoints, nameAccessPoint, wifiErrorText, type HomeSwitch } from "@/lib/wifi-api";
import { switchName } from "@/lib/wifi-home";
import { signalText } from "@/lib/wifi-signal";

const LINK_BUTTON = "inline-flex min-h-6 min-w-6 items-center justify-center text-xs font-medium text-muted underline underline-offset-2 hover:text-filament disabled:opacity-50";

/**
 * A switch's access points: the one it is on now, and its time on each per period. It loads when
 * this opens, and again when the page's own refresh brings a newer report of the switch.
 */
export function AccessPoints({
  item,
  nowMs,
  opened,
  onBack,
}: {
  item: HomeSwitch;
  nowMs: number;
  /** A new value each time Details is pressed, also when this switch's are open already. */
  opened: unknown;
  onBack: () => void;
}) {
  const { mac } = item;
  const reportedAt = item.wifi_signal?.seenAt;
  const [details, setDetails] = useState<ApDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<ApPeriodId | null>(null);
  const [attempt, setAttempt] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const section = useRef<HTMLElement>(null);
  const loaded = useRef(false);
  /** Names saved here: a load that started before the last one would show the old name. */
  const names = useRef(0);
  const periodName = useId();

  // It opens above the table its button is in: bring the reader and the screen to it.
  useEffect(() => {
    heading.current?.focus();
  }, [opened]);

  useEffect(() => {
    let current = true;
    const named = names.current;
    void getAccessPoints(mac).then((result) => {
      if (!current) return;
      // A refresh is quiet: it leaves an open name field alone, and its failure shows nothing. The
      // next report brings another.
      if (loaded.current && (!result.ok || named !== names.current || section.current?.querySelector("form"))) return;
      if (result.ok) {
        loaded.current = true;
        setError(null);
        setDetails(result.data);
      } else setError(wifiErrorText(result, "Couldn't load this switch's access points"));
    });
    return () => {
      current = false;
    };
  }, [mac, attempt, reportedAt]);

  function renamed(ap: string, name: string | null) {
    names.current++;
    setDetails((known) =>
      known && {
        ...known,
        now: known.now?.ap === ap ? { ...known.now, name } : known.now,
        periods: known.periods.map((period) => ({
          ...period,
          access_points: period.access_points.map((share) => (share.ap === ap ? { ...share, name } : share)),
        })),
      },
    );
  }

  let body: ReactNode;
  if (error) {
    body = (
      <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
        {error}{" "}
        <button
          type="button"
          className="font-medium underline underline-offset-2"
          onClick={() => {
            setError(null);
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </button>
      </p>
    );
  } else if (!details) {
    body = (
      <p role="status" className="text-sm text-muted">
        Loading…
      </p>
    );
  } else {
    const { now, periods } = details;
    const period = periods.find(({ id }) => id === picked) ?? periods[0];
    const age = now ? minutesSince(now.seen_at, nowMs) : null;
    // An idle switch reports every 30 min: older than that, "now" would be a guess.
    const stale = age !== null && age > 45;
    const shares = period ? shareTexts([...period.access_points.map((share) => share.seconds), period.no_wifi_seconds]) : [];
    const unnamed = (now && !now.name) || period?.access_points.some((share) => isApId(share.ap) && !share.name);
    body = (
      <>
        {now ? (
          <div className="flex flex-col gap-1">
            <h3 className="text-sm font-medium">{stale ? "Last connected to" : "Connected now"}</h3>
            <AccessPointLine
              bridgeid={details.bridgeid}
              ap={now.ap}
              name={now.name}
              onRenamed={renamed}
            >
              {[now.signal !== null ? signalText(now.signal) : null, stale && age !== null ? `reported ${agoText(age)}` : null]
                .filter(Boolean)
                .join(" · ")}
            </AccessPointLine>
          </div>
        ) : null}

        {period ? (
          <div className="flex flex-col gap-3">
            <fieldset className="flex flex-wrap items-center gap-2">
              <legend className="mb-1.5 text-sm font-medium">Share of time in the last</legend>
              {periods.map(({ id }) => (
                <label
                  key={id}
                  className="cursor-pointer rounded-md border border-line px-3 py-1.5 text-sm text-muted has-checked:border-filament has-checked:text-foreground has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-filament"
                >
                  <input
                    type="radio"
                    name={periodName}
                    className="sr-only"
                    checked={id === period.id}
                    onChange={() => setPicked(id)}
                  />
                  {PERIOD_LABEL[id]}
                </label>
              ))}
            </fieldset>
            {period.since ? (
              <p className="text-sm text-muted">Data since {new Date(period.since).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}.</p>
            ) : null}
            <ul aria-label="Time on each access point" className="flex flex-col divide-y divide-line">
              {period.access_points.map((share, i) => (
                <li key={share.ap} className="flex flex-col gap-1.5 py-2.5">
                  <AccessPointLine
                    bridgeid={details.bridgeid}
                    ap={share.ap}
                    name={share.name}
                    share={shares[i]}
                    onRenamed={share.ap === AP_OTHER ? undefined : renamed}
                  >
                    {signalText(share.signal)} on average
                  </AccessPointLine>
                  <ShareBar part={share.seconds} whole={period.seconds} tone="bg-filament" />
                </li>
              ))}
              {period.no_wifi_seconds > 0 ? (
                <li className="flex flex-col gap-1.5 py-2.5 text-sm">
                  <p className="flex items-baseline justify-between gap-3 font-medium">
                    No Wi-Fi <span>{shares[period.access_points.length]}</span>
                  </p>
                  <ShareBar part={period.no_wifi_seconds} whole={period.seconds} tone="bg-warn" />
                </li>
              ) : null}
            </ul>
          </div>
        ) : null}

        {!now && !period ? <p className="text-sm text-muted">Nothing to show until the switch checks in again.</p> : null}

        <div className="flex flex-col gap-1 text-xs text-muted">
          {period ? (
            <p>
              Shares are of the time the switch reported. Time without power is not counted. A switch restarts after an
              hour without Wi-Fi and can&apos;t report that time, so a long outage can be missing here.
            </p>
          ) : null}
          {unnamed ? (
            <p>
              An access point without a name shows the end of its hardware (MAC) address, as routers list it. A name you
              give it shows for every switch in this home.
            </p>
          ) : null}
        </div>
      </>
    );
  }

  return (
    <section ref={section} aria-labelledby={`${periodName}-title`} className="flex max-w-2xl flex-col gap-5 rounded-xl border border-line bg-cream p-5">
      <h2 id={`${periodName}-title`} ref={heading} tabIndex={-1} className="text-lg font-medium focus:outline-none">
        Access points of {switchName(item)}
      </h2>
      {body}
      <div>
        <button type="button" className={SECONDARY_BUTTON} onClick={onBack}>
          Back to Wi-Fi networks
        </button>
      </div>
    </section>
  );
}

const PERIOD_LABEL: Record<ApPeriodId, string> = { "24h": "24 hours", "7d": "7 days", "30d": "30 days" };

function ShareBar({ part, whole, tone }: { part: number; whole: number; tone: string }) {
  return (
    <span aria-hidden="true" className="block h-1.5 overflow-hidden rounded-full bg-line">
      <span className={`block h-full min-w-0.5 rounded-full ${tone}`} style={{ width: `${(part / whole) * 100}%` }} />
    </span>
  );
}

/** An access point's name and id, its signal, and Rename, which opens a field in its place. */
function AccessPointLine({
  bridgeid,
  ap,
  name,
  share,
  onRenamed,
  children,
}: {
  bridgeid: string;
  ap: string;
  name: string | null;
  share?: string;
  /** Absent: this line has no Rename. */
  onRenamed?: (ap: string, name: string | null) => void;
  children?: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const other = ap === AP_OTHER;
  const id = <span className="font-mono">{ap}</span>;

  // Back to the button the field was opened from.
  useEffect(() => {
    if (wasEditing.current && !editing) button.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  if (editing && onRenamed) {
    return (
      <RenameForm
        bridgeid={bridgeid}
        ap={ap}
        name={name}
        onDone={(saved) => {
          if (saved) onRenamed(ap, saved.name);
          setEditing(false);
        }}
      />
    );
  }
  return (
    <div className="flex flex-col gap-0.5 text-sm">
      <p className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 break-words font-medium">
          {other ? "Other access points" : name ? <>{name} <span className="text-xs font-normal text-muted">{id}</span></> : id}
        </span>
        {share ? <span className="font-medium">{share}</span> : null}
      </p>
      <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs text-muted">
        <span>{children}</span>
        {onRenamed ? (
          <button
            ref={button}
            type="button"
            className={LINK_BUTTON}
            aria-label={name ? `Rename ${name}` : `Name access point ${ap}`}
            onClick={() => setEditing(true)}
          >
            {name ? "Rename" : "Name"}
          </button>
        ) : null}
      </p>
    </div>
  );
}

function RenameForm({
  bridgeid,
  ap,
  name,
  onDone,
}: {
  bridgeid: string;
  ap: string;
  name: string | null;
  /** The stored name, or null when nothing was saved. */
  onDone: (saved: { name: string | null } | null) => void;
}) {
  const ids = useId();
  const input = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  const [value, setValue] = useState(name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    alive.current = true;
    input.current?.focus();
    return () => {
      alive.current = false;
    };
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await nameAccessPoint(bridgeid, ap, value);
    if (!alive.current) return;
    setBusy(false);
    if (result.ok) {
      onDone({ name: result.data.name });
      return;
    }
    setError(
      result.error === "validation_error"
        ? `Use at most ${AP_NAME_MAX} characters.`
        : result.error === "not_found"
          ? "No switch in this home reports this access point anymore."
          : wifiErrorText(result, "Couldn't save the name"),
    );
  }

  return (
    <form
      onSubmit={save}
      className="flex flex-col gap-1.5 text-sm"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) onDone(null);
      }}
    >
      <label htmlFor={`${ids}-name`} className="font-medium">
        Name of access point <span className="font-mono">{ap}</span>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={input}
          id={`${ids}-name`}
          type="text"
          value={value}
          maxLength={AP_NAME_MAX}
          readOnly={busy}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          aria-describedby={`${ids}-help${error ? ` ${ids}-error` : ""}`}
          onChange={(event) => setValue(event.target.value)}
          className="min-w-0 flex-[1_1_180px] rounded-md border border-line bg-background px-3 py-1.5 text-sm focus:border-filament focus:outline-none"
        />
        <div className="flex gap-2">
          <button type="submit" disabled={busy} className={PRIMARY_BUTTON}>
            Save
          </button>
          <button type="button" disabled={busy} className={SECONDARY_BUTTON} onClick={() => onDone(null)}>
            Cancel
          </button>
        </div>
      </div>
      <p id={`${ids}-help`} className="text-xs text-muted">
        For every switch in this home.{name ? " Leave it empty to remove the name." : ""}
      </p>
      {error ? (
        <p id={`${ids}-error`} role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </form>
  );
}
