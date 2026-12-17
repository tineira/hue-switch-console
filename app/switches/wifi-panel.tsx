"use client";

import { setupHref } from "@/lib/mac";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { DANGER_BUTTON, SECONDARY_BUTTON } from "@/app/switches/wifi-network-form";
import { SYNC_REFRESH_MS } from "@/lib/config-sync";
import { blockSwitch, dismissKeyAlert, getHomeNetworks, wifiErrorText, type HomeNetworks, type HomeSwitch } from "@/lib/wifi-api";
import {
  ROLE_LABEL,
  firmwareLine,
  keyAlert,
  networkText,
  onBackup,
  sinceText,
  switchName,
  visibleSsid,
} from "@/lib/wifi-home";
import { wifiKeyFingerprint } from "@/lib/wifi-seal";

export function wifiNetworksHref(bridgeid: string): string {
  return `/switches/networks/${encodeURIComponent(bridgeid)}`;
}

/**
 * The notice for Wi-Fi data that is older than the last refresh: the panel and the Switches
 * table. `loaded: false`: a Bridge's Wi-Fi state never loaded at all, so nothing older is shown;
 * the note says so and offers to try again (TIN-1552 #2).
 */
export function StaleNote({ loaded = true, onRetry }: { loaded?: boolean; onRetry?: () => void }) {
  if (!loaded) {
    return (
      <p role="status" className="text-xs text-warn">
        Couldn&apos;t load the Wi-Fi state.{" "}
        {onRetry ? (
          <button type="button" className="font-medium underline underline-offset-2" onClick={onRetry}>
            Try again
          </button>
        ) : null}
      </p>
    );
  }
  return (
    <p role="status" className="text-xs text-warn">
      Couldn&apos;t refresh the Wi-Fi state: showing what loaded last.
    </p>
  );
}

/**
 * The Switches page's one note for every Bridge whose last Wi-Fi refresh failed (`useHomeWifi`).
 * Nothing when none failed. A Bridge that never loaded has nothing older on screen: the note says
 * it couldn't load, not "showing what loaded last".
 */
export function WifiStaleNote({
  homes,
  stale,
  onRetry,
}: {
  homes: Record<string, HomeNetworks>;
  stale: Record<string, boolean>;
  onRetry: () => void;
}) {
  const failed = Object.keys(stale).filter((id) => stale[id]);
  if (failed.length === 0) return null;
  return <StaleNote loaded={failed.every((id) => homes[id] !== undefined)} onRetry={onRetry} />;
}

/**
 * Each Bridge's Wi-Fi state for the Switches page (`GET …/networks`, which doesn't make the
 * switches poll fast: `/api/switches/sync` already does). When a refresh fails, the Bridge keeps
 * its last good data (key alerts must not vanish) and is listed in `stale`.
 */
export function useHomeWifi(bridgeids: string[]): {
  homes: Record<string, HomeNetworks>;
  stale: Record<string, boolean>;
  reload: () => void;
} {
  const [homes, setHomes] = useState<Record<string, HomeNetworks>>({});
  const [stale, setStale] = useState<Record<string, boolean>>({});
  const [tick, setTick] = useState(0);
  const key = bridgeids.join(",");
  const seq = useRef(0);

  useEffect(() => {
    let alive = true;
    const ids = key ? key.split(",") : [];
    async function refresh() {
      if (document.visibilityState !== "visible") return;
      const mine = ++seq.current;
      const results = await Promise.all(ids.map((id) => getHomeNetworks(id)));
      // A newer refresh (or a Bridge list change) won: drop this one.
      if (!alive || mine !== seq.current) return;
      const failed: Record<string, boolean> = {};
      setHomes((previous) => {
        const next: Record<string, HomeNetworks> = {};
        results.forEach((result, i) => {
          const id = ids[i];
          if (result.ok && result.data && Array.isArray(result.data.switches)) next[id] = result.data;
          else if (previous[id]) next[id] = previous[id];
        });
        return next;
      });
      results.forEach((result, i) => {
        if (!(result.ok && result.data && Array.isArray(result.data.switches))) failed[ids[i]] = true;
      });
      setStale(failed);
    }
    void refresh();
    const timer = window.setInterval(refresh, SYNC_REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [key, tick]);

  return { homes, stale, reload: () => setTick((value) => value + 1) };
}

export function WifiIcon({ size = 18 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12.6a10 10 0 0 1 14 0M8.5 16.1a5 5 0 0 1 7 0M2 9a15 15 0 0 1 20 0M12 20h.01" />
    </svg>
  );
}

/** "Wi-Fi networks" next to each Bridge on Switches. */
export function WifiBridgeLink({ bridgeid }: { bridgeid: string }) {
  return (
    <Link
      href={wifiNetworksHref(bridgeid)}
      className="inline-flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1 text-xs font-medium hover:border-filament/50 hover:text-filament"
    >
      <WifiIcon size={14} />
      Wi-Fi networks
    </Link>
  );
}

/** Switches on the backup network: they reach the console but not the Bridge. */
export function BackupBanner({ home, link = false }: { home: HomeNetworks; link?: boolean }) {
  const backup = onBackup(home);
  if (backup.length === 0) return null;
  // Written out with visibleSsid: these names can come from the switches (F2).
  const ssids = [...new Set(backup.map((item) => item.net_in_use?.ssid).filter((ssid): ssid is string => Boolean(ssid)))].map(visibleSsid);
  const homeNames = [...new Set([...home.roles.primary.current, ...home.roles.secondary.current].map((group) => visibleSsid(group.ssid)))];
  const count = backup.length === 1 ? "1 switch is" : `${backup.length} switches are`;
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-warn/40 bg-warn-soft px-3.5 py-3 text-sm">
      <WarnIcon />
      <div className="min-w-0 flex-[1_1_320px]">
        <strong className="font-semibold">
          {count} on the backup network{ssids.length > 0 ? ` (${ssids.join(", ")})` : ""}
          {link ? "" : `: ${backup.map(switchName).join(", ")}`}.
        </strong>{" "}
        They can reach the console but not the Bridge, so their buttons don&apos;t work.{" "}
        {homeNames.length > 0
          ? `They go back to ${homeNames.join(" or ")} by themselves when it shows up again.`
          : "They go back to the home network by themselves when it shows up again."}
      </div>
      {link ? (
        <Link
          href={wifiNetworksHref(home.bridgeid)}
          className="rounded-md border border-warn px-3 py-1.5 text-xs font-medium text-warn hover:bg-warn-soft"
        >
          Wi-Fi networks
        </Link>
      ) : null}
    </div>
  );
}

/** A short Wi-Fi badge for a switch's tab, or null. */
export function wifiBadge(item: HomeSwitch | undefined): { text: string; tone: string } | null {
  if (!item) return null;
  const alert = keyAlert(item);
  if (alert === "blocked") return { text: "Blocked", tone: "bg-danger-soft text-danger" };
  if (alert === "unusual" || alert === "firmware" || alert === "unconfirmed") return { text: "New key", tone: "bg-danger-soft text-danger" };
  if (item.net_in_use?.role === "backup") return { text: "Backup", tone: "bg-warn-soft text-warn" };
  if (item.reenter.length > 0) return { text: "Wi-Fi", tone: "bg-warn-soft text-warn" };
  return null;
}

function useFingerprint(wifiPk: string | null | undefined): string | null {
  const [print, setPrint] = useState<{ key: string; print: string | null } | null>(null);
  useEffect(() => {
    if (!wifiPk) return;
    let alive = true;
    void wifiKeyFingerprint(wifiPk).then((value) => {
      if (alive) setPrint({ key: wifiPk, print: value });
    });
    return () => {
      alive = false;
    };
  }, [wifiPk]);
  return wifiPk && print?.key === wifiPk ? print.print : null;
}

/**
 * What needs action about the selected switch's Wi-Fi, on the switch page above the editor: its
 * alert (unusual key, blocked, old firmware), the one-network notice, a stale-data note and the
 * results of Block and Dismiss. Nothing when none applies; the normal state (the network it is on,
 * the networks it knows, how it was set up) is `SwitchWifiRows`, in the ⓘ details (TIN-1790).
 */
export function SwitchWifiPanel({
  item,
  name,
  latest,
  stale = false,
  onChanged,
}: {
  item: HomeSwitch;
  name: string;
  latest: { round: string; simple: string };
  /** The last refresh failed: this is the last good data. */
  stale?: boolean;
  onChanged: () => void;
}) {
  const alert = keyAlert(item);
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  // The switch this panel's confirm and messages belong to; reset when another is shown.
  const [shownMac, setShownMac] = useState(item.mac);
  if (shownMac !== item.mac) {
    setShownMac(item.mac);
    setAsk(false);
    setBusy(false);
    setError(null);
    setBlocked(null);
  }
  const mac = useRef(item.mac);
  useEffect(() => {
    mac.current = item.mac;
  }, [item.mac]);

  async function block() {
    const target = item.mac;
    setBusy(true);
    setError(null);
    const result = await blockSwitch(target);
    if (mac.current !== target) return; // another switch is on screen now
    setBusy(false);
    setAsk(false);
    if (!result.ok) {
      setError(wifiErrorText(result, "Couldn't block this switch"));
      onChanged();
      return;
    }
    const others = (result.data.switches ?? []).filter((sw) => sw.mac !== target).map((sw) => sw.label?.trim() || sw.mac);
    setBlocked(
      others.length > 0
        ? `Blocked. Its device key was revoked; ${others.join(", ")} used the same key and ${others.length === 1 ? "is" : "are"} blocked too.`
        : "Blocked. Its device key was revoked.",
    );
    onChanged();
  }

  async function dismiss() {
    const target = item.mac;
    setBusy(true);
    setError(null);
    const result = await dismissKeyAlert(target);
    if (mac.current !== target) return;
    setBusy(false);
    if (!result.ok) setError(wifiErrorText(result, "Couldn't dismiss the alert"));
    onChanged();
  }

  const setupLink = setupHref(item.mac);
  const blockConfirm = ask ? (
    <div role="alertdialog" aria-label={`Block ${name}`} className="flex flex-col gap-2 rounded-md border border-danger/30 bg-background px-3 py-2.5">
      <p>
        <strong className="font-semibold">Block {name}?</strong> Its device key is revoked. Any other switch that uses
        the same device key is blocked too; the console names them afterwards.
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} className={DANGER_BUTTON} onClick={block}>
          {busy ? "Blocking…" : "Block this switch"}
        </button>
        <button type="button" className={SECONDARY_BUTTON} onClick={() => setAsk(false)}>
          Not now
        </button>
      </div>
    </div>
  ) : null;

  if (!stale && !blocked && !error && alert === null && item.wifi_capable) return null;

  return (
    <div className="flex flex-col gap-3">
      {stale ? <StaleNote /> : null}
      {blocked ? (
        <p role="status" className="rounded-lg border border-ok/40 bg-ok-soft px-3 py-2 text-sm">
          {blocked}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
          {error}
        </p>
      ) : null}

      {alert === "unusual" ? (
        <div role="alert" className="flex flex-col gap-2.5 rounded-lg border border-danger/40 bg-danger-soft px-4 py-3.5 text-sm">
          <strong className="font-semibold">Unusual: this switch came back with a different Wi-Fi key</strong>
          <p>
            This shouldn&apos;t happen in normal use: updates, power cuts and Wi-Fi changes keep the key, and a switch set
            up again with Setup confirms its new key by itself. Unless you flashed or erased it with other tools, treat it
            as someone using this switch&apos;s device key, and block it. Until you choose, this switch gets no Wi-Fi
            changes.
          </p>
          <KeyPrints current={item.fingerprint} pending={item.pending_fingerprint} />
          {blockConfirm ?? (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={DANGER_BUTTON} onClick={() => setAsk(true)}>
                Block this switch
              </button>
              <Link href={setupLink} className={SECONDARY_BUTTON}>
                It was me: confirm with Setup
              </Link>
            </div>
          )}
          <p className="text-xs text-muted">
            Block revokes its device key: the switch keeps working with its buttons and the Bridge, but stops syncing
            with the console until you set it up again over USB. Its settings stay. Confirm with Setup: plug it into
            USB; Setup reads the key from the board and accepts it only if it matches.
          </p>
        </div>
      ) : alert === "firmware" ? (
        <div role="alert" className="flex flex-col gap-2.5 rounded-lg border border-danger/40 bg-danger-soft px-4 py-3.5 text-sm">
          <strong className="font-semibold">Unusual: this switch checked in with older firmware</strong>
          <p>
            Its Wi-Fi key is known, but a check-in for it reported firmware without home Wi-Fi networks. That happens
            when an update is rolled back, and it is also what someone using this switch&apos;s device key from another
            board would send. Until this clears, this switch gets no Wi-Fi changes.{" "}
            {item.key === "confirmed"
              ? "It clears by itself once the switch checks in again on its current firmware."
              : "It clears by itself 2 hours after the switch checks in again on its current firmware."}
          </p>
          {blockConfirm ?? (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={DANGER_BUTTON} onClick={() => setAsk(true)}>
                Block this switch
              </button>
              {item.key === "confirmed" ? (
                <button type="button" disabled={busy} className={SECONDARY_BUTTON} onClick={dismiss}>
                  {busy ? "Dismissing…" : "It was me: dismiss"}
                </button>
              ) : null}
              <Link href={setupLink} className={SECONDARY_BUTTON}>
                Confirm with Setup
              </Link>
            </div>
          )}
        </div>
      ) : alert === "unconfirmed" ? (
        <div role="alert" className="flex flex-col gap-2.5 rounded-lg border border-danger/40 bg-danger-soft px-4 py-3.5 text-sm">
          <strong className="font-semibold">Unusual: this switch reported a Wi-Fi key the console hasn&apos;t confirmed</strong>
          <p>
            A switch set up with Setup confirms its key by itself. Unless you set this one up some other way, treat it
            as someone using this switch&apos;s device key, and block it. Until you choose, this switch gets no Wi-Fi
            changes.
          </p>
          <KeyPrints current={item.pending_fingerprint ? item.fingerprint : null} pending={item.pending_fingerprint ?? item.fingerprint} />
          {blockConfirm ?? (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={DANGER_BUTTON} onClick={() => setAsk(true)}>
                Block this switch
              </button>
              <Link href={setupLink} className={SECONDARY_BUTTON}>
                It was me: confirm with Setup
              </Link>
            </div>
          )}
          <p className="text-xs text-muted">
            Block revokes its device key: the switch keeps working with its buttons and the Bridge, but stops syncing
            with the console until you set it up again over USB. Its settings stay. Confirm with Setup: plug it into
            USB; Setup reads the key from the board and accepts it only if it matches.
          </p>
        </div>
      ) : alert === "blocked" ? (
        <div role="status" className="flex flex-col gap-2 rounded-lg border border-danger/40 bg-danger-soft px-4 py-3.5 text-sm">
          <strong className="font-semibold">Blocked</strong>
          <p>
            Its device key is revoked: it keeps working with its buttons and the Bridge, but doesn&apos;t sync with the
            console. Its settings stay. Set it up again over USB to bring it back.
          </p>
          <div>
            <Link href={setupLink} className={SECONDARY_BUTTON}>
              Set up over USB
            </Link>
          </div>
        </div>
      ) : null}

      {!item.wifi_capable ? (
        <div className="flex flex-col gap-1.5 rounded-lg border border-warn/40 bg-warn-soft px-4 py-3 text-sm">
          <strong className="font-semibold">Only knows one network</strong>
          <p>
            Firmware {item.firmware ?? "on this switch"} can&apos;t use the home&apos;s secondary and backup networks or a
            prepared password change. It {firmwareLine(item, latest)}.
          </p>
        </div>
      ) : null}

    </div>
  );
}

/** How the switch's Wi-Fi key was accepted, for the "Set up" row; null when it has no key yet. */
function setupText(item: HomeSwitch): string | null {
  if (item.blocked) return "Blocked";
  if (item.conflict) return "Wi-Fi key under review";
  if (item.key === "confirmed") return "Confirmed over USB";
  if (item.key === "trusted") return "Trusted on first use";
  if (item.key === "pending") return "Wi-Fi key not confirmed";
  return null;
}

/**
 * The selected switch's Wi-Fi in its normal state, as rows of the ⓘ details (a `<dl>` fragment,
 * like `CheckInRows`): the network it is on, the networks it knows with Manage, and how it was set
 * up, with its Wi-Fi key fingerprint as secondary text. What needs action stays in
 * `SwitchWifiPanel` (TIN-1790).
 */
export function SwitchWifiRows({ item, bridgeid, nowMs }: { item: HomeSwitch; bridgeid: string; nowMs: number }) {
  const computed = useFingerprint(item.fingerprint ? null : item.wifi_pk);
  const print = item.fingerprint ?? computed;
  const since = sinceText(item.net_in_use_since, nowMs);
  const setup = setupText(item);
  return (
    <>
      <dt className="text-muted">On now</dt>
      <dd>
        {item.net_in_use ? (
          <>
            <span
              className={`inline-block rounded-full px-2 py-0.5 ${
                item.net_in_use.role === "backup" ? "bg-warn-soft text-warn" : "bg-ok-soft text-ok"
              }`}
            >
              {networkText(item.net_in_use)}
            </span>
            {since ? ` ${since}` : ""}
          </>
        ) : (
          <span className="text-muted">{item.wifi_capable ? "Not known yet" : "Not reported by this firmware"}</span>
        )}
      </dd>
      <dt className="text-muted">Wi-Fi</dt>
      <dd>
        {item.wifi_capable && item.networks.length > 0
          ? item.networks
              .filter((network) => !network.next)
              .map((network) => `${ROLE_LABEL[network.role]} ${visibleSsid(network.ssid)}`)
              .join(" · ")
          : "One network, set up over USB"}
        {item.networks.some((network) => network.next) ? " · new password prepared" : ""}
        {" · "}
        <Link href={wifiNetworksHref(bridgeid)} className="text-filament underline underline-offset-2">
          Manage
        </Link>
      </dd>
      {setup ? (
        <>
          <dt className="text-muted">Set up</dt>
          <dd>
            {setup}
            {print ? (
              <span className="block text-muted">
                Wi-Fi key <span className="font-mono">{print}</span>
              </span>
            ) : null}
          </dd>
        </>
      ) : null}
    </>
  );
}

/** Key fingerprints as Setup shows them, so the person can compare them with Setup's. */
function KeyPrints({ current, pending }: { current: string | null | undefined; pending: string | null | undefined }) {
  if (!current && !pending) return null;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3.5 gap-y-0.5 text-xs">
      {current ? (
        <>
          <dt className="text-muted">Current key</dt>
          <dd className="font-mono">{current}</dd>
        </>
      ) : null}
      {pending ? (
        <>
          <dt className="text-muted">{current ? "New key" : "Reported key"}</dt>
          <dd className="font-mono">{pending}</dd>
        </>
      ) : null}
    </dl>
  );
}

function WarnIcon() {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-warn">
      <path d="M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
    </svg>
  );
}
