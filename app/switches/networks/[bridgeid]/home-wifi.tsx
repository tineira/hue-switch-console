"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { AccessPoints } from "@/app/switches/networks/[bridgeid]/access-points";
import { ChangeProgress } from "@/app/switches/networks/[bridgeid]/change-progress";
import { BackupBanner } from "@/app/switches/wifi-panel";
import { wifiSignalCompact, type SignalLevel, type WifiSignalCompact } from "@/lib/wifi-signal";
import { PRIMARY_BUTTON, SECONDARY_BUTTON, DANGER_BUTTON, WifiNetworkForm } from "@/app/switches/wifi-network-form";
import { SYNC_REFRESH_MS } from "@/lib/config-sync";
import { submitNetwork, submitReenter, type NetworkForm, type SubmitOutcome } from "@/lib/wifi-actions";
import {
  cancelChange,
  finishChange,
  getHomeNetworks,
  removeNetwork,
  syncHomeNetworks,
  wifiErrorText,
  type HomeNetworks,
  type HomeSwitch,
  type RoleNext,
  type WifiResult,
  type WifiRole,
} from "@/lib/wifi-api";
import {
  ROLE_LABEL,
  SKIP_TEXT,
  WIFI_FIRMWARE,
  changeStateOf,
  firmwareLine,
  firmwareNeed,
  heldRoles,
  keyAlert,
  keyText,
  firmwareFact,
  freezeTargets,
  lateEligible,
  missingTargets,
  narrowTargets,
  newTargets,
  currentSsids,
  heldSsids,
  roleDivergence,
  type FrozenTarget,
  missingText,
  productName,
  reenterGroups,
  receivedCell,
  roleCounts,
  roleItem,
  sealTargets,
  switchName,
  visibleSsid,
} from "@/lib/wifi-home";

/** What a button asks to open; `open` turns it into a `Panel`, freezing a send form's targets. */
type PanelRequest =
  /** `ssid`: for a change, the network the owner picked on the card (S). */
  | { kind: "form"; form: NetworkForm; ssid?: string }
  | { kind: "reenter"; id: string; role: WifiRole; ssid: string; macs: string[]; late?: boolean }
  | { kind: "missing"; id: string; role: WifiRole; ssid: string }
  | { kind: "progress"; role: WifiRole }
  | { kind: "remove"; role: WifiRole }
  /** A switch's access points (Details in the Switches table). */
  | { kind: "details"; mac: string }
  | null;

/**
 * Every send form holds `frozen`: its targets, with their keys and role SSIDs, as they were when
 * it opened (NEW-A). The form shows them; a later load only shrinks what is sent, never adds.
 * `replaces`: a change's SSID (S, picked on the card); `keeps`: switches on another network of
 * the role, named.
 */
type Panel =
  | {
      kind: "form";
      form: NetworkForm;
      frozen: FrozenTarget[];
      /** A change's SSID (S), the owner's pick; null when no target is on any network of the role. */
      replaces: string | null;
      /** The SSID the change form shows and sends unless renamed, fixed on open (never read live). */
      ssid: string;
      keeps: { mac: string; name: string; ssid: string }[];
    }
  | { kind: "reenter"; id: string; role: WifiRole; ssid: string; macs: string[]; frozen: FrozenTarget[]; late: boolean }
  | { kind: "missing"; id: string; role: WifiRole; ssid: string; frozen: FrozenTarget[] }
  | { kind: "progress"; role: WifiRole }
  | { kind: "remove"; role: WifiRole }
  /** A switch's access points (Details in the Switches table). */
  | { kind: "details"; mac: string }
  | null;

/** A send form's panel. */
type SendPanel = Extract<NonNullable<Panel>, { frozen: FrozenTarget[] }>;

const ROLES: WifiRole[] = ["primary", "secondary", "backup"];

const ROLE_TAG: Record<WifiRole, string> = {
  primary: "Required",
  secondary: "Optional",
  backup: "Your phone’s hotspot",
};

const ROLE_HELP: Record<WifiRole, string> = {
  primary: "Your main home network. Every switch tries it first.",
  secondary: "A second network for rooms the primary doesn’t reach.",
  backup:
    "Turn the hotspot on when the home network fails: the switches come back to the console, and you can fix their Wi-Fi from here.",
};

export function HomeWifi({
  bridgeid,
  label,
  latest,
}: {
  bridgeid: string;
  /** The Bridge's console-only display name, if it has one. */
  label: string | null;
  latest: { round: string; simple: string };
}) {
  const [home, setHome] = useState<HomeNetworks | null>(null);
  /** The browser clock for "reported 3 h ago" in the table, set by an effect (never during render). */
  const [nowMs, setNowMs] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [routerChanged, setRouterChanged] = useState<Partial<Record<WifiRole, string>>>({});
  const [lastNext, setLastNext] = useState<Partial<Record<WifiRole, RoleNext>>>({});
  // Each load gets a number; a reply that comes back after a newer load started is dropped,
  // so a slow poll never paints over the result of a change.
  const loadSeq = useRef(0);
  const alive = useRef(true);
  const tableRef = useRef<HTMLElement>(null);
  // Fast polling (`sync`, a write) only once a switch on this Bridge can use home networks:
  // for a home of old firmware, opening the page only reads.
  const fastPoll = useRef(false);

  async function load(): Promise<void> {
    const seq = ++loadSeq.current;
    const result = fastPoll.current ? await syncHomeNetworks(bridgeid) : await getHomeNetworks(bridgeid);
    if (!alive.current || seq !== loadSeq.current) return;
    if (!result.ok) {
      setLoadError(wifiErrorText(result, "Couldn't load this home's Wi-Fi networks"));
      return;
    }
    applyLoaded(result.data);
  }

  /** Shows a load's data: the 30 s poll's, and the GET a send makes right before sealing. */
  function applyLoaded(data: HomeNetworks) {
    setLoadError(null);
    setHome(data);
    const capable = data.switches.some((item) => item.wifi_capable);
    const startFast = capable && !fastPoll.current;
    fastPoll.current = capable;
    if (startFast) void load();
    setLastNext((known) => {
      const merged = { ...known };
      for (const role of ROLES) {
        const next = data.roles[role]?.next;
        if (next) merged[role] = next;
      }
      return merged;
    });
  }

  /**
   * Right before sealing (NEW-A, TIN-1551 #1): reads the networks again (GET only), shows them if
   * no newer load started meanwhile, and returns them. The load number is taken before the
   * request, so a poll in flight that answers later is dropped instead of painting over it.
   */
  async function reread(isCurrent: () => boolean): Promise<{ data: HomeNetworks } | { problem: string } | null> {
    const seq = ++loadSeq.current;
    const fresh = await getHomeNetworks(bridgeid);
    if (!alive.current || !isCurrent()) return null;
    if (!fresh.ok) return { problem: "Couldn't check the switches' latest state. Nothing was sent." };
    if (seq === loadSeq.current) applyLoaded(fresh.data);
    return { data: fresh.data };
  }

  // The clock for how old a switch's Wi-Fi report is; a minute is fine for "reported 3 h ago".
  useEffect(() => {
    function tick() {
      setNowMs(Date.now());
    }
    tick();
    const timer = window.setInterval(tick, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // While the page is visible: every switch on the Bridge polls fast, and the page follows.
  useEffect(() => {
    alive.current = true;
    const seq = loadSeq;
    async function refresh() {
      if (document.visibilityState !== "visible") return;
      await load();
    }
    void refresh();
    const timer = window.setInterval(refresh, SYNC_REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      alive.current = false;
      seq.current++; // a reply still in flight is dropped

      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one loop per Bridge; load reads only bridgeid
  }, [bridgeid]);

  function open(request: PanelRequest) {
    setError(null);
    setNotice(null);
    setPanel(request && home ? freeze(request, home) : (request as Panel));
  }

  /** Closes a switch's Details and goes back to the button that opened them. */
  function closeDetails(mac: string) {
    open(null);
    tableRef.current?.querySelector<HTMLButtonElement>(`[data-details="${mac}"]`)?.focus();
  }

  /** A send form's targets as they are now, fixed for as long as it stays open. */
  function freeze(request: NonNullable<PanelRequest>, data: HomeNetworks): Panel {
    switch (request.kind) {
      case "form": {
        const { form } = request;
        const usable = data.switches.filter((sw) => sealTargets([sw]).targets.length > 0);
        if (form.kind !== "change") return { kind: "form", form, frozen: freezeTargets(usable, form.role), replaces: null, ssid: "", keeps: [] };
        // Tomas, 2026-12-17: send only to the switches on the SSID the owner chose on the card (S)
        // and to those without a network of the role; name the others. With one SSID among the
        // targets the card offers just that one.
        const held = heldSsids(usable, form.role);
        const chosen = request.ssid !== undefined && held.includes(request.ssid) ? request.ssid : (held[0] ?? null);
        const split = roleDivergence(usable, form.role, chosen);
        const frozen = freezeTargets([...split.on, ...split.none], form.role, (sw) => (split.on.includes(sw) ? split.ssid : null));
        return {
          kind: "form",
          form,
          frozen,
          replaces: split.ssid,
          // No target on the role: the card's name, frozen here so a later load can't change what is sent.
          ssid: split.ssid ?? data.roles[form.role].current[0]?.ssid ?? "",
          keeps: split.keeps.map(({ item, ssid }) => ({ mac: item.mac, name: switchName(item), ssid })),
        };
      }
      case "reenter":
        return {
          kind: "reenter",
          id: request.id,
          role: request.role,
          ssid: request.ssid,
          macs: request.macs,
          frozen: freezeTargets(data.switches.filter((sw) => request.macs.includes(sw.mac)), request.role),
          late: request.late ?? false,
        };
      case "missing": {
        const { targets } = missingTargets(data, request.id);
        return {
          kind: "missing",
          id: request.id,
          role: request.role,
          ssid: request.ssid,
          frozen: freezeTargets(data.switches.filter((sw) => targets.some((target) => target.mac === sw.mac)), request.role),
        };
      }
      default:
        return request;
    }
  }

  /** Each path's own rule, read against a load: the frozen target must still pass it. */
  function keepFor(target: SendPanel, data: HomeNetworks): (item: HomeSwitch) => boolean {
    if (target.kind === "form" && target.form.kind === "add" && roleTaken(data, target.form.role)) {
      // The create route would turn this add into a prepared change: send nothing.
      return () => false;
    }
    if (target.kind === "reenter" && !target.late) {
      // Only while the switch still has to re-enter this item: if a newer item replaced it on
      // another tab, a late copy of the old one would swap that switch's newer row back.
      return (item) => item.reenter.some((entry) => entry.id === target.id);
    }
    if (target.kind === "missing") {
      const { targets } = missingTargets(data, target.id);
      return (item) => targets.some((t) => t.mac === item.mac);
    }
    if (target.kind === "reenter" && target.late) {
      const next = data.roles[target.role].next;
      if (!next || next.id !== target.id) return () => false;
      const eligible = lateEligible(data, target.role, next);
      return (item) => eligible.some((sw) => sw.mac === item.mac);
    }
    return () => true;
  }

  /** A switch already has a current network of `role`: an "add" of it is no longer an add. */
  function roleTaken(data: HomeNetworks, role: WifiRole): boolean {
    return data.switches.some((sw) => currentSsids(sw, role).length > 0);
  }

  function roleOf(target: SendPanel): WifiRole {
    return target.kind === "form" ? target.form.role : target.role;
  }

  /**
   * The GET before a send, then the frozen targets that still pass (`narrowTargets`). A problem
   * line when nothing can be sent; null when the form changed or closed meanwhile.
   */
  async function sendTargets(
    target: SendPanel,
    isCurrent: () => boolean,
  ): Promise<{ data: HomeNetworks; send: ReturnType<typeof narrowTargets>["send"]; dropped: FrozenTarget[] } | { problem: string } | null> {
    const fresh = await reread(isCurrent);
    if (!fresh || "problem" in fresh) return fresh;
    if (target.kind === "form" && target.form.kind === "add" && roleTaken(fresh.data, target.form.role)) {
      return {
        problem: `This home has a ${ROLE_LABEL[target.form.role].toLowerCase()} network now: a switch got one while this form was open. Nothing was sent. Close the form and open it again.`,
      };
    }
    const { send, dropped } = narrowTargets(target.frozen, fresh.data, roleOf(target), keepFor(target, fresh.data));
    if (send.length === 0) {
      return {
        problem: `Nothing was sent: ${dropped.length > 0 ? `${names(dropped.map((t) => t.name))} changed since you opened this form` : "no switch can receive it now"}. Close the form and open it again.`,
      };
    }
    return { data: fresh.data, send, dropped };
  }

  async function simple<T>(action: () => Promise<WifiResult<T>>, failed: string, done: string, after?: (data: T) => void) {
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await action();
    if (!alive.current) return;
    setBusy(false);
    if (!result.ok) {
      if (result.error === "network_in_use" && Array.isArray(result.body.switches) && home) {
        const names = (result.body.switches as string[]).map((mac) => {
          const item = home.switches.find((sw) => sw.mac === mac);
          return item ? switchName(item) : mac;
        });
        setError(`${names.join(", ")} ${names.length === 1 ? "is" : "are"} on this network right now, so it can't be removed or replaced yet.`);
      } else {
        setError(wifiErrorText(result, failed));
      }
      await load();
      return;
    }
    setNotice(done);
    after?.(result.data);
    await load();
  }

  function outcomeError(outcome: SubmitOutcome, role: WifiRole, data: HomeNetworks): string | null {
    if (outcome.ok) return null;
    if ("stale" in outcome) return null;
    if ("problem" in outcome) return outcome.problem;
    const { failed } = outcome;
    if (failed.error === "network_in_use" || failed.error === "key_changed" || failed.error === "invalid_origin") void load();
    if (failed.error === "network_in_use") {
      const macs = Array.isArray(failed.body.switches) ? (failed.body.switches as unknown[]).filter((mac): mac is string => typeof mac === "string") : [];
      return inUseProblem(macs, role, data);
    }
    return wifiErrorText(failed, "Couldn't send it");
  }

  async function sendForm(target: Extract<SendPanel, { kind: "form" }>, ssid: string, password: string, isCurrent: () => boolean) {
    const { form } = target;
    const picked = await sendTargets(target, isCurrent);
    if (!picked) return null;
    if ("problem" in picked) return picked.problem;
    const outcome = await submitNetwork(bridgeid, form, ssid, password, picked.data, isCurrent, undefined, picked.send);
    const problem = outcomeError(outcome, form.role, picked.data);
    if (problem || !outcome.ok || !alive.current) return problem;
    const shown = visibleSsid(ssid);
    const what =
      form.kind === "change" ? `The new password for ${shown}` : form.kind === "replace" ? `The backup network ${shown}` : `${shown}`;
    setNotice(
      `${what} was sealed for ${plural(outcome.sealedFor, "switch", "switches")} and is on its way.${unusableNote(outcome.unusable)}${droppedNote(picked.dropped)}${keepsNote(target.keeps)}`,
    );
    if (form.kind === "change") {
      setRouterChanged((known) => ({ ...known, [form.role]: undefined }));
      // A form closed (or replaced) meanwhile keeps whatever the owner opened since.
      if (isCurrent()) setPanel({ kind: "progress", role: form.role });
    } else if (isCurrent()) {
      setPanel(null);
    }
    void load();
    return null;
  }

  async function sendReenter(target: Extract<SendPanel, { kind: "reenter" }>, password: string, isCurrent: () => boolean) {
    const item = { id: target.id, role: target.role, ssid: target.ssid };
    const picked = await sendTargets(target, isCurrent);
    if (!picked) return null;
    if ("problem" in picked) return picked.problem;
    const outcome = await submitReenter(bridgeid, item, password, picked.data, picked.send, isCurrent);
    const problem = outcomeError(outcome, item.role, picked.data);
    if (problem || !outcome.ok || !alive.current) return problem;
    const stored = outcome.sealedFor - outcome.inUse.length;
    setNotice(
      `${stored > 0 ? `The password for ${visibleSsid(item.ssid)} was sealed again for ${plural(stored, "switch", "switches")}.` : `The password for ${visibleSsid(item.ssid)} reached no switch.`}${unusableNote(outcome.unusable)}${inUseNote(outcome.inUse, item.role, picked.data)}${droppedNote(picked.dropped)}`,
    );
    if (isCurrent()) setPanel(target.late ? { kind: "progress", role: target.role } : null);
    void load();
    return null;
  }

  async function sendMissing(target: Extract<SendPanel, { kind: "missing" }>, password: string, isCurrent: () => boolean) {
    const picked = await sendTargets(target, isCurrent);
    if (!picked) return null;
    if ("problem" in picked) return picked.problem;
    // The item must still be the role's current one (missingTargets checks it on the fresh load).
    const { item } = missingTargets(picked.data, target.id);
    if (!item) return "It changed while this form was open: it is no longer this home's current network, or a change of it is prepared. Nothing was sent.";
    const outcome = await submitReenter(bridgeid, item, password, picked.data, picked.send, isCurrent);
    const problem = outcomeError(outcome, item.role, picked.data);
    if (problem || !outcome.ok || !alive.current) return problem;
    const stored = outcome.sealedFor - outcome.inUse.length;
    setNotice(
      `${stored > 0 ? `${visibleSsid(item.ssid)} was sealed for ${plural(stored, "more switch", "more switches")} and is on its way.` : `${visibleSsid(item.ssid)} reached no switch.`}${unusableNote(outcome.unusable)}${inUseNote(outcome.inUse, item.role, picked.data)}${droppedNote(picked.dropped)}`,
    );
    if (isCurrent()) setPanel(null);
    void load();
    return null;
  }

  const header = (
    <div className="flex flex-col gap-1.5">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link href="/switches" className="hover:text-filament">
          Switches
        </Link>{" "}
        / {label ? label : <>Bridge <span className="font-mono">{bridgeid}</span></>} /{" "}
        {panel ? (
          <button type="button" className="hover:text-filament" onClick={() => open(null)}>
            Wi-Fi networks
          </button>
        ) : (
          <span className="text-foreground">Wi-Fi networks</span>
        )}
      </nav>
      <h1 className="text-2xl font-semibold tracking-tight">Wi-Fi networks</h1>
      <p className="max-w-3xl text-sm text-muted">
        The networks {home ? `the ${plural(home.switches.length, "switch", "switches")}` : "the switches"} on this Bridge can
        join. A switch that can&apos;t join one tries the next. Passwords are sealed in this browser for each switch: the
        console stores none and can&apos;t read them.
      </p>
    </div>
  );

  const messages = (
    <>
      {error ? (
        <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="rounded-lg border border-ok/40 bg-ok-soft px-3 py-2 text-sm">
          {notice}
        </p>
      ) : null}
    </>
  );

  if (!home) {
    return (
      <div className="flex flex-col gap-5">
        {header}
        {loadError ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {loadError}{" "}
            <button type="button" className="font-medium underline underline-offset-2" onClick={() => void load()}>
              Try again
            </button>
          </p>
        ) : (
          <p className="text-sm text-muted">Loading…</p>
        )}
      </div>
    );
  }

  const total = home.switches.length;
  const { left } = sealTargets(home.switches);

  /**
   * A send form against the data on screen now (NEW-A): `send`, the frozen targets that are still
   * the same (only these are counted and sealed for); `dropped`, the frozen ones that changed;
   * `added`, switches that could take it now but weren't there when the form opened.
   */
  function liveTargets(target: SendPanel) {
    const data = home!;
    const role = roleOf(target);
    const { send, dropped } = narrowTargets(target.frozen, data, role, keepFor(target, data));
    let candidates: HomeSwitch[] = [];
    if (target.kind === "form") {
      candidates =
        target.form.kind === "change"
          ? data.switches.filter((sw) => {
              const held = currentSsids(sw, role);
              return held.length === 0 || (target.replaces !== null && held.includes(target.replaces));
            })
          : data.switches;
    } else if (target.kind === "missing") {
      const { targets: now } = missingTargets(data, target.id);
      candidates = data.switches.filter((sw) => now.some((t) => t.mac === sw.mac));
    } else if (target.late) {
      const next = data.roles[role].next;
      candidates = next && next.id === target.id ? lateEligible(data, role, next) : [];
    }
    return { send: switchesOf(data, send), dropped, added: newTargets(target.frozen, candidates) };
  }

  /** "The switches changed since you opened this form", when they did. */
  function changedNote(dropped: FrozenTarget[], added: HomeSwitch[]): ReactNode {
    if (dropped.length === 0 && added.length === 0) return null;
    return (
      <div role="status" className="rounded-lg border border-warn/40 bg-warn-soft px-3 py-2 text-sm">
        <p className="font-medium">The switches changed since you opened this form.</p>
        <ul className="mt-1 flex flex-col gap-0.5">
          {dropped.map((target) => (
            <li key={target.mac}>{target.name}: changed (its key, its network or what it can take), so it won&apos;t get it.</li>
          ))}
          {added.map((sw) => (
            <li key={sw.mac}>{switchName(sw)} can take it now: close the form and open it again to include it.</li>
          ))}
        </ul>
      </div>
    );
  }

  // A form for one network: who gets it, who doesn't and why.
  function whoGetsIt(target: Extract<SendPanel, { kind: "form" }>, live: ReturnType<typeof liveTargets>): ReactNode {
    const role = target.form.role;
    const change = target.form.kind === "change";
    const frozenMacs = new Set(target.frozen.map((t) => t.mac));
    // Switches that can't take it; a frozen one that changed is in the changed note instead.
    const skipped = left.filter(({ item }) => !frozenMacs.has(item.mac));
    const first = new Set(target.frozen.filter((t) => t.ssid === null).map((t) => t.mac));
    return (
      <div className="flex flex-col gap-1.5 text-sm">
        <p>
          {live.send.length === 0
            ? "No switch on this Bridge can receive it now."
            : `It goes to ${plural(live.send.length, "switch", "switches")}, each with its own sealed copy:`}
        </p>
        <TargetList
          switches={live.send}
          note={(sw) => (change && first.has(sw.mac) ? `gets it as its first ${ROLE_LABEL[role].toLowerCase()} network` : null)}
        />
        {target.keeps.length > 0 ? (
          <div className="rounded-lg border border-warn/40 bg-warn-soft px-3 py-2">
            <p className="font-medium">
              {target.keeps.length === 1
                ? `This switch is on another ${ROLE_LABEL[role].toLowerCase()} network and keeps it:`
                : `These ${target.keeps.length} switches are on another ${ROLE_LABEL[role].toLowerCase()} network and keep it:`}
            </p>
            <ul className="mt-1 flex flex-col gap-0.5">
              {target.keeps.map(({ mac, name, ssid }) => (
                <li key={mac}>
                  {name} keeps {visibleSsid(ssid)}
                </li>
              ))}
            </ul>
            <p className="mt-1 text-muted">To move them too, give them this network over USB in Setup.</p>
          </div>
        ) : null}
        {changedNote(live.dropped, live.added)}
        {skipped.length > 0 ? (
          <div className="rounded-lg border border-warn/40 bg-warn-soft px-3 py-2">
            <p className="font-medium">
              {skipped.length === 1 ? "This switch won't get it:" : `These ${skipped.length} switches won't get it:`}
            </p>
            <ul className="mt-1 flex flex-col gap-0.5">
              {skipped.map(({ item, reason }) => (
                <li key={item.mac}>
                  {switchName(item)}: {SKIP_TEXT[reason]}
                  {reason === "firmware" ? ` (${firmwareLine(item, latest)})` : ""}
                </li>
              ))}
            </ul>
            {change || role !== "backup" ? (
              <p className="mt-1 text-muted">
                {change
                  ? "They go offline when the router changes, until they get it over USB or join the backup hotspot."
                  : "They can still be given it over USB in Setup."}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  const detailsOf = panel?.kind === "details" ? home.switches.find((sw) => sw.mac === panel.mac) : undefined;

  let body: ReactNode;
  if (detailsOf) {
    body = <AccessPoints key={detailsOf.mac} item={detailsOf} nowMs={nowMs} opened={panel} onBack={() => closeDetails(detailsOf.mac)} />;
  } else if (panel?.kind === "form") {
    const target = panel;
    const { form } = target;
    const live = liveTargets(target);
    const current = target.ssid;
    body = (
      <section className="max-w-2xl rounded-xl border border-line bg-cream p-5">
        <WifiNetworkForm
          heading={
            form.kind === "change"
              ? `Change the password of ${visibleSsid(current)}`
              : form.kind === "replace"
                ? "Replace the backup network"
                : `Add a ${ROLE_LABEL[form.role].toLowerCase()} network`
          }
          intro={
            form.kind === "change" ? (
              <p>
                Type the new password <strong className="font-semibold">before</strong> you change it on the router.
                Each switch keeps using the current one and switches to the new one by itself once the current one
                stops working.
              </p>
            ) : form.role === "backup" ? (
              <p>
                Your phone&apos;s hotspot. On iPhone, turn on <strong className="font-semibold">Maximize Compatibility</strong>.
                Switches join it only after every home network has failed for a few minutes.
              </p>
            ) : (
              <p>{ROLE_HELP[form.role]}</p>
            )
          }
          ssid={current}
          ssidEditable={form.kind !== "change"}
          newSsidOption={form.kind === "change"}
          submitLabel={`Send to ${plural(live.send.length, "switch", "switches")}`}
          canSubmit={live.send.length > 0 && !busy}
          onSubmit={(ssid, password, isCurrent) => sendForm(target, ssid, password, isCurrent)}
          onCancel={() => open(null)}
        >
          {whoGetsIt(target, live)}
        </WifiNetworkForm>
      </section>
    );
  } else if (panel?.kind === "reenter") {
    const target = panel;
    const live = liveTargets(target);
    const frozenMacs = new Set(target.frozen.map((t) => t.mac));
    // The group's switches that couldn't take it when the form opened.
    const unusable = sealTargets(home.switches.filter((sw) => target.macs.includes(sw.mac))).left.filter(({ item }) => !frozenMacs.has(item.mac));
    body = (
      <section className="max-w-2xl rounded-xl border border-line bg-cream p-5">
        <WifiNetworkForm
          heading={`Re-enter the password of ${visibleSsid(target.ssid)}`}
          intro={
            <>
              <p>
                {ROLE_LABEL[target.role]} network.{" "}
                {live.send.length > 0 ? "It goes to these switches, sealed again for each:" : "None of these switches can receive it now."}
              </p>
              <TargetList switches={live.send} />
            </>
          }
          ssid={target.ssid}
          ssidEditable={false}
          newSsidOption={false}
          confirmPassword
          submitLabel={`Send to ${plural(live.send.length, "switch", "switches")}`}
          canSubmit={live.send.length > 0 && !busy}
          onSubmit={(_ssid, password, isCurrent) => sendReenter(target, password, isCurrent)}
          onCancel={() => open(null)}
        >
          {changedNote(live.dropped, live.added)}
          {unusable.length > 0 ? <NotSentList left={unusable} role={target.role} sending /> : null}
        </WifiNetworkForm>
      </section>
    );
  } else if (panel?.kind === "missing") {
    const target = panel;
    const live = liveTargets(target);
    const { item, left: notSent, replaces } = missingTargets(home, target.id);
    const ssid = item?.ssid ?? target.ssid;
    const sending = new Set(live.send.map((sw) => sw.mac));
    const replaced = replaces.filter(({ item: sw }) => sending.has(sw.mac));
    body = (
      <section className="max-w-2xl rounded-xl border border-line bg-cream p-5">
        <WifiNetworkForm
          heading={`Send ${visibleSsid(ssid)} to the switches that don't have it`}
          intro={
            <>
              <p>
                {ROLE_LABEL[target.role]} network.{" "}
                {live.send.length > 0
                  ? "It goes to these switches, sealed for each. The switches that have it already are not touched."
                  : item
                    ? "No switch is waiting for it now."
                    : "It changed while this form was open: it is no longer this home's current network, or a change of it is prepared."}
              </p>
              <TargetList switches={live.send} />
              {replaced.length > 0 ? (
                <p className="mt-1">
                  Replaces the current {ROLE_LABEL[target.role].toLowerCase()} network on{" "}
                  {replaced.map(({ item: sw, ssid: other }) => `${switchName(sw)} (${visibleSsid(other)})`).join(", ")}.
                </p>
              ) : null}
              <p className="mt-1">Type the same password the other switches use. The console can&apos;t check it.</p>
            </>
          }
          ssid={ssid}
          ssidEditable={false}
          newSsidOption={false}
          confirmPassword
          submitLabel={`Send to ${plural(live.send.length, "switch", "switches")}`}
          canSubmit={item !== null && live.send.length > 0 && !busy}
          onSubmit={(_ssid, password, isCurrent) => sendMissing(target, password, isCurrent)}
          onCancel={() => open(null)}
        >
          {changedNote(live.dropped, live.added)}
          {notSent.length > 0 ? <NotSentList left={notSent} role={target.role} sending /> : null}
        </WifiNetworkForm>
      </section>
    );
  } else if (panel?.kind === "progress") {
    const role = panel.role;
    const next = home.roles[role].next;
    body = (
      <ChangeProgress
        home={home}
        role={role}
        next={next}
        lastKnown={lastNext[role] ?? null}
        routerChanged={next !== null && routerChanged[role] === next.id}
        busy={busy}
        onRouterChanged={() => next && setRouterChanged((known) => ({ ...known, [role]: next.id }))}
        onCancel={() => simple(() => cancelChange(bridgeid, role), "Couldn't cancel the change", "The change was cancelled: every switch keeps the current password.", () => {
          setLastNext((known) => ({ ...known, [role]: undefined }));
          setPanel(null);
        })}
        onFinish={() =>
          simple(() => finishChange(bridgeid, role), "Couldn't finish the change", "Finished: the new password is now the current one.", (data) => {
            const stragglers = (data.not_moved ?? []).map((mac) => {
              const item = home.switches.find((sw) => sw.mac === mac);
              return item ? switchName(item) : mac;
            });
            if (stragglers.length > 0) {
              setNotice(
                `Finished: the new password is now the current one. ${stragglers.join(", ")} ${stragglers.length === 1 ? "hasn't" : "haven't"} moved yet: ${stragglers.length === 1 ? "it keeps" : "they keep"} the old password until ${stragglers.length === 1 ? "it joins" : "they join"} the new one.`,
              );
            }
          })
        }
        onReenter={(group) => open({ kind: "reenter", id: group.id, role: group.role, ssid: group.ssid, macs: group.switches.map((sw) => sw.mac) })}
        onSendLate={() => {
          if (!next) return;
          open({ kind: "reenter", id: next.id, role, ssid: next.ssid, macs: lateEligible(home, role, next).map((sw) => sw.mac), late: true });
        }}
        onBack={() => open(null)}
      />
    );
  } else {
    body = (
      <Overview
        home={home}
        latest={latest}
        busy={busy}
        removing={panel?.kind === "remove" ? panel.role : null}
        routerChanged={routerChanged}
        onOpen={open}
        onRemove={(role) =>
          simple(() => removeNetwork(bridgeid, role), `Couldn't remove the ${role} network`, `The ${role} network was removed from every switch.`, () => setPanel(null))
        }
        onCancelChange={(role) =>
          simple(() => cancelChange(bridgeid, role), "Couldn't cancel the change", "The change was cancelled: every switch keeps the current password.", () =>
            setLastNext((known) => ({ ...known, [role]: undefined })),
          )
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {header}
      {messages}
      {loadError ? (
        <p role="status" className="text-sm text-warn">
          {loadError.replace(/\.$/, "")}. Showing what loaded last.
        </p>
      ) : null}
      {body}
      {total === 0 ? null : (
        <SwitchesTable
          ref={tableRef}
          home={home}
          latest={latest}
          nowMs={nowMs}
          // Leaving a send form clears the password typed in it, so Details waits until it closes.
          locked={panel !== null && "frozen" in panel}
          onDetails={(mac) => open({ kind: "details", mac })}
        />
      )}
    </div>
  );
}

function Overview({
  home,
  latest,
  busy,
  removing,
  routerChanged,
  onOpen,
  onRemove,
  onCancelChange,
}: {
  home: HomeNetworks;
  latest: { round: string; simple: string };
  busy: boolean;
  removing: WifiRole | null;
  routerChanged: Partial<Record<WifiRole, string>>;
  onOpen: (panel: PanelRequest) => void;
  onRemove: (role: WifiRole) => void;
  onCancelChange: (role: WifiRole) => void;
}) {
  const total = home.switches.length;
  const { targets } = sealTargets(home.switches);
  const capable = home.switches.filter((item) => item.wifi_capable).length;
  const alerts = home.switches.filter((item) => keyAlert(item) !== null);
  const reenter = reenterGroups(home);

  return (
    <div className="flex flex-col gap-5">
      <BackupBanner home={home} />

      {total > 0 && capable === 0 ? (
        <div role="status" className="rounded-lg border border-warn/40 bg-warn-soft px-3.5 py-3 text-sm">
          <strong className="font-semibold">None of the switches on this Bridge can use home Wi-Fi networks yet.</strong>{" "}
          {releaseLine(home.switches, latest)} Until then, each keeps the one network it was set up with over USB.
        </div>
      ) : null}

      {ROLES.map((role) => {
        const next = home.roles[role].next;
        if (!next) return null;
        const current = home.roles[role].current[0]?.ssid;
        const ready = next.sealed_for > 0 && next.received >= next.sealed_for;
        return (
          <div key={role} role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-filament/40 bg-filament-soft px-3.5 py-3 text-sm">
            <div className="min-w-0 flex-[1_1_320px]">
              <strong className="font-semibold">
                {next.ssid !== current ? `Change to ${visibleSsid(next.ssid)}` : `Password change for ${visibleSsid(next.ssid)}`}:{" "}
                {next.moved > 0
                  ? `moved ${next.moved} of ${next.sealed_for} switches.`
                  : `received by ${next.received} of ${next.sealed_for} switches.`}
              </strong>{" "}
              {next.moved > 0
                ? ""
                : ready
                  ? "Every switch has it: you can change the router."
                  : `Wait until all ${next.sealed_for} have it before you change the router.`}
            </div>
            <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpen({ kind: "progress", role })}>
              View progress
            </button>
          </div>
        );
      })}

      {reenter.map((group) => (
        <div key={group.id} role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-warn/40 bg-warn-soft px-3.5 py-3 text-sm">
          <div className="min-w-0 flex-[1_1_320px]">
            <strong className="font-semibold">Re-enter the password of {visibleSsid(group.ssid)}.</strong>{" "}
            {group.switches.map(switchName).join(", ")} couldn&apos;t open it ({ROLE_LABEL[group.role].toLowerCase()} network).
          </div>
          <button
            type="button"
            className={SECONDARY_BUTTON}
            onClick={() => onOpen({ kind: "reenter", id: group.id, role: group.role, ssid: group.ssid, macs: group.switches.map((sw) => sw.mac) })}
          >
            Re-enter the password
          </button>
        </div>
      ))}

      {alerts.map((item) => (
        <p key={item.mac} role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3.5 py-3 text-sm">
          <strong className="font-semibold">{switchName(item)}:</strong> {alertLine(item)}{" "}
          <Link href={`/switches/${item.mac}`} className="font-medium underline underline-offset-2">
            Review it
          </Link>
        </p>
      ))}

      <section aria-label="Networks" className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {ROLES.map((role) => (
          <NetworkCard
            key={role}
            role={role}
            home={home}
            canSend={targets.length > 0}
            busy={busy}
            removing={removing === role}
            routerChanged={routerChanged[role]}
            onOpen={onOpen}
            onRemove={() => onRemove(role)}
            onCancelChange={() => onCancelChange(role)}
          />
        ))}
      </section>
      <p className="-mt-2 text-xs text-muted">
        Switches use 2.4 GHz only. Same name and password on every access point of a mesh? That is one network: you
        don&apos;t need a secondary.
      </p>
    </div>
  );
}

function NetworkCard({
  role,
  home,
  canSend,
  busy,
  removing,
  routerChanged,
  onOpen,
  onRemove,
  onCancelChange,
}: {
  role: WifiRole;
  home: HomeNetworks;
  canSend: boolean;
  busy: boolean;
  removing: boolean;
  /** The prepared change's id once the owner said they changed the router: no Cancel then. */
  routerChanged: string | undefined;
  onOpen: (panel: PanelRequest) => void;
  onRemove: () => void;
  onCancelChange: () => void;
}) {
  const state = home.roles[role];
  const total = home.switches.length;
  const current = state.current;
  const ssid = current[0]?.ssid ?? null;
  // The networks of this role the switches that can take a change are on: one "Prepare a
  // password change" each when there are several, the card's own (console) network first.
  const usableSwitches = home.switches.filter((sw) => sealTargets([sw]).targets.length > 0);
  const held = heldSsids(usableSwitches, role);
  const own = roleItem(home, role)?.ssid ?? ssid;
  const choices = own !== null && held.includes(own) ? [own, ...held.filter((name) => name !== own)] : held;
  const { delivered, waiting } = roleCounts(home, role);
  const inUse = home.switches.filter((item) => item.net_in_use?.role === role).length;
  const next = state.next;
  const noRelease = canSend ? null : "No switch on this Bridge can receive it yet.";
  // "Send to {n} more switches": the role's current console item, to the switches without it.
  // Not while a change of the role is prepared (the change's own progress sends it late).
  const item = next ? null : roleItem(home, role);
  const missing = item ? missingTargets(home, item.id) : null;
  const sendMore = item && missing && missing.targets.length > 0 ? { ...missing, item } : null;
  // Switches without it that can't get it from here, also when none can (so the count is explained).
  const notSent = missing?.left ?? [];

  return (
    <article className="flex flex-col gap-3 rounded-xl border border-line bg-cream p-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <RoleChip role={role} />
        <span className={`min-w-0 break-all text-sm ${ssid ? "font-medium" : "text-muted"}`}>
          {ssid ? visibleSsid(ssid) : role === "primary" ? "Not known yet" : "None"}
        </span>
        <span className="ml-auto text-xs text-muted">{ROLE_TAG[role]}</span>
      </div>
      {ssid && roleItem(home, role) === null ? (
        // Only boards reported this name (set over USB); the console never set it (TIN-1533 #5, F2).
        <p className="text-xs text-muted">Reported by your switches: set over USB, not from this page.</p>
      ) : null}
      {current.length > 1 ? (
        <p className="text-xs text-warn">
          Switches disagree: {current.map((group) => `${visibleSsid(group.ssid)} (${group.switches})`).join(", ")}.
        </p>
      ) : null}
      <p className="min-h-10 text-sm text-muted">
        {role === "primary" && !ssid
          ? "Switches report it once they run firmware with home Wi-Fi networks. It is set over USB in Setup."
          : ROLE_HELP[role]}
      </p>
      <dl className="flex flex-wrap gap-x-4 gap-y-0.5 text-sm">
        <div className="flex gap-1.5">
          <dt className="text-muted">Received by</dt>
          <dd>
            {delivered} of {total}
          </dd>
        </div>
        <div className="flex gap-1.5">
          <dt className="text-muted">In use by</dt>
          <dd>{inUse === 0 ? "none" : inUse}</dd>
        </div>
      </dl>
      {waiting > 0 ? <p className="-mt-2 text-sm text-warn">{waiting} waiting for their next check-in</p> : null}
      {next ? (
        <div className="rounded-lg border border-filament/40 bg-filament-soft px-3 py-2.5 text-sm">
          <div className="font-semibold">{next.ssid !== ssid ? `New network prepared: ${visibleSsid(next.ssid)}` : "New password prepared"}</div>
          <div>
            {next.moved > 0
              ? `Moved: ${next.moved} of ${next.sealed_for} switches`
              : `Received by ${next.received} of ${next.sealed_for} switches`}
          </div>
          <div className="mt-2 h-1.5 rounded-full bg-background" aria-hidden="true">
            <div
              className="h-1.5 rounded-full bg-filament"
              style={{ width: `${next.sealed_for > 0 ? Math.round(((next.moved > 0 ? next.moved : next.received) / next.sealed_for) * 100) : 0}%` }}
            />
          </div>
        </div>
      ) : null}
      {removing ? (
        <div role="alertdialog" aria-label={`Remove the ${role} network`} className="flex flex-col gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2.5 text-sm">
          <p>
            Remove {ssid ? visibleSsid(ssid) : "it"} from every switch on this Bridge? Switches on it now must move first.
          </p>
          <div className="flex gap-2">
            <button type="button" disabled={busy} className={DANGER_BUTTON} onClick={onRemove}>
              {busy ? "Removing…" : "Remove"}
            </button>
            <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpen(null)}>
              Keep it
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-auto flex flex-wrap gap-2">
          {next ? (
            <>
              <button type="button" className={PRIMARY_BUTTON} onClick={() => onOpen({ kind: "progress", role })}>
                View progress
              </button>
              {next.can_cancel && routerChanged !== next.id ? (
                <button type="button" disabled={busy} className={SECONDARY_BUTTON} onClick={onCancelChange}>
                  Cancel the change
                </button>
              ) : null}
            </>
          ) : ssid ? (
            <>
              {role === "backup" ? (
                <button
                  type="button"
                  disabled={!canSend}
                  title={noRelease ?? undefined}
                  className={PRIMARY_BUTTON}
                  onClick={() => onOpen({ kind: "form", form: { kind: "replace", role } })}
                >
                  Replace
                </button>
              ) : choices.length > 1 ? (
                // The switches are on different networks of this role: the owner picks the one to
                // change before the form opens (Tomas, 2026-12-17). The card's own network first.
                choices.map((choice, i) => (
                  <button
                    key={choice}
                    type="button"
                    disabled={!canSend}
                    title={noRelease ?? undefined}
                    className={i === 0 ? PRIMARY_BUTTON : SECONDARY_BUTTON}
                    onClick={() => onOpen({ kind: "form", form: { kind: "change", role }, ssid: choice })}
                  >
                    Prepare a password change for {visibleSsid(choice)}
                  </button>
                ))
              ) : (
                <button
                  type="button"
                  disabled={!canSend}
                  title={noRelease ?? undefined}
                  className={PRIMARY_BUTTON}
                  onClick={() => onOpen({ kind: "form", form: { kind: "change", role }, ssid: choices[0] })}
                >
                  Prepare a password change
                </button>
              )}
              {sendMore ? (
                <button
                  type="button"
                  className={SECONDARY_BUTTON}
                  onClick={() => onOpen({ kind: "missing", id: sendMore.item.id, role, ssid: sendMore.item.ssid })}
                >
                  Send to {plural(sendMore.targets.length, "more switch", "more switches")}
                </button>
              ) : null}
              {role !== "primary" ? (
                <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpen({ kind: "remove", role })}>
                  Remove
                </button>
              ) : null}
              {notSent.length > 0 ? <NotSentList left={notSent} role={role} sending={sendMore !== null} /> : null}
            </>
          ) : role !== "primary" ? (
            <button
              type="button"
              disabled={!canSend}
              title={noRelease ?? undefined}
              className={PRIMARY_BUTTON}
              onClick={() => onOpen({ kind: "form", form: { kind: "add", role } })}
            >
              {role === "backup" ? "Add a backup network" : "Add a secondary network"}
            </button>
          ) : (
            <Link href="/setup" className={SECONDARY_BUTTON}>
              Set up over USB
            </Link>
          )}
        </div>
      )}
    </article>
  );
}

/** The switches of `targets`, in the page's order. */
function switchesOf(home: HomeNetworks, targets: { mac: string }[]): HomeSwitch[] {
  return home.switches.filter((sw) => targets.some((target) => target.mac === sw.mac));
}

/**
 * Who gets a sealed copy, each with its key state (TIN-1551 #3): a key trusted on first use was
 * never confirmed over USB, and the owner sees that before sending.
 */
function TargetList({ switches, note }: { switches: HomeSwitch[]; note?: (sw: HomeSwitch) => string | null }) {
  if (switches.length === 0) return null;
  return (
    <ul aria-label="Switches that get it" className="mt-1 flex flex-col gap-0.5 text-sm">
      {switches.map((sw) => {
        const extra = note?.(sw);
        return (
          <li key={sw.mac}>
            {switchName(sw)} <span className="text-muted">— {keyText(sw)}{extra ? ` · ${extra}` : ""}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** The switches without the network that "Send to … more switches" leaves out, and why. */
function NotSentList({
  left,
  role,
  sending,
}: {
  left: ReturnType<typeof missingTargets>["left"];
  role: WifiRole;
  /** With a send: "won't get it". Without one: these are all the switches that don't have it. */
  sending: boolean;
}) {
  const heading = sending
    ? left.length === 1
      ? "This switch won't get it:"
      : `These ${left.length} switches won't get it:`
    : left.length === 1
      ? "This switch doesn't have it and can't get it from here:"
      : `These ${left.length} switches don't have it and can't get it from here:`;
  return (
    <div className="w-full rounded-lg border border-warn/40 bg-warn-soft px-3 py-2 text-sm">
      <p className="font-medium">{heading}</p>
      <ul className="mt-1 flex flex-col gap-0.5">
        {left.map(({ item, reason }) => (
          <li key={item.mac}>
            {switchName(item)}: {reason === "firmware" ? firmwareFact(item) : missingText(reason, role)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function SwitchesTable({
  ref,
  home,
  latest,
  nowMs,
  locked,
  onDetails,
}: {
  ref: Ref<HTMLElement>;
  home: HomeNetworks;
  latest: { round: string; simple: string };
  nowMs: number;
  /** A send form is open. */
  locked: boolean;
  onDetails: (mac: string) => void;
}) {
  const nexts = ROLES.map((role) => home.roles[role].next).filter((next): next is RoleNext => next !== null);
  // Signal and drops come from firmware that reports them; the columns show once one switch does.
  const reports = new Map(home.switches.map((item) => [item.mac, wifiSignalCompact(item.wifi_signal, nowMs)]));
  const showReport = [...reports.values()].some((rows) => rows !== null);
  return (
    <section ref={ref} aria-label="Switches on this Bridge" className="overflow-hidden rounded-xl border border-line bg-cream">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line px-4 py-3">
        <h2 className="text-base font-medium">Switches</h2>
        <span className="text-sm text-muted">What each switch has and which network it is on now</span>
      </div>
      <div className="relative overflow-x-auto">
        <table className={`w-full ${showReport ? "min-w-[820px]" : "min-w-[640px]"} border-collapse text-sm`}>
          <thead>
            <tr className="text-left text-muted">
              <th className="px-4 py-2.5 font-medium">Switch</th>
              <th className="px-3 py-2.5 font-medium">On now</th>
              <th className="px-3 py-2.5 font-medium">Networks</th>
              {showReport ? (
                <>
                  <th className="px-3 py-2.5 font-medium">Signal</th>
                  <th className="px-3 py-2.5 font-medium">Drops</th>
                </>
              ) : null}
              <th className="px-4 py-2.5 font-medium">Key</th>
            </tr>
          </thead>
          <tbody>
            {home.switches.map((item) => (
              <tr key={item.mac} className="border-t border-line">
                <td className="px-4 py-2">
                  <Link href={`/switches/${item.mac}`} className="font-medium hover:text-filament">
                    {switchName(item)}
                  </Link>{" "}
                  <span className="text-xs text-muted">{productName(item.product)}</span>
                  {item.reports_access_points ? (
                    <button
                      type="button"
                      data-details={item.mac}
                      disabled={locked}
                      title={locked ? "Close the form above first" : undefined}
                      aria-label={`Details of ${switchName(item)}: its access points`}
                      className="ml-2 min-h-6 rounded-md border border-line px-2 py-0.5 text-xs text-muted hover:border-filament/50 hover:text-filament disabled:opacity-50"
                      onClick={() => onDetails(item.mac)}
                    >
                      Details
                    </button>
                  ) : null}
                </td>
                <td className="whitespace-nowrap px-3 py-2">
                  <OnNowChip item={item} />
                </td>
                <td className={`px-3 py-2 ${item.wifi_capable ? "" : "text-warn"}`}>{networksCell(home, item, nexts, latest)}</td>
                {showReport ? <ReportCells report={reports.get(item.mac) ?? null} /> : null}
                <td className="px-4 py-2">
                  <KeyCell item={item} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Legend showReport={showReport} />
    </section>
  );
}

/** The Signal and Drops cells of a switch: icons and numbers; the words of its ⓘ details on Switches in a tooltip. */
function ReportCells({ report }: { report: WifiSignalCompact | null }) {
  if (!report) {
    return (
      <>
        <td className="px-3 py-2 text-xs text-muted">Not reported</td>
        <td className="px-3 py-2 text-xs text-muted">Not reported</td>
      </>
    );
  }
  return (
    <>
      <td className="whitespace-nowrap px-3 py-2" title={report.signalTitle ?? undefined}>
        {report.level ? <SignalIcon level={report.level} label={report.signalTitle ?? report.level} /> : null}
        {/* The icon's label says it all; the numbers are for the eye. */}
        <span aria-hidden={report.level ? true : undefined} className="ml-1.5 text-xs text-muted">
          {[report.rx, report.tx].filter(Boolean).join(" ")}
        </span>
        {report.limit ? (
          <span aria-hidden={report.level ? true : undefined} className="ml-1.5 text-xs text-warn">
            {report.limit}
          </span>
        ) : null}
        {!report.level && !report.rx && !report.tx ? <span className="text-xs text-muted">Not reported</span> : null}
        {report.stale ? (
          <span aria-hidden={report.level ? true : undefined} className="ml-1.5 text-xs text-muted">{`· ${report.stale}`}</span>
        ) : null}
      </td>
      <td className={`whitespace-nowrap px-3 py-2 ${report.drops ? "text-warn" : ""}`} title={report.dropsTitle ?? undefined}>
        {report.drops === null ? (
          <span className="text-xs text-muted">Not reported</span>
        ) : (
          <>
            <span aria-hidden="true">
              {report.drops}
              {report.span ? <span className="text-xs text-muted">{` · ${report.span}`}</span> : null}
            </span>
            <span className="sr-only">{report.dropsTitle ?? String(report.drops)}</span>
          </>
        )}
      </td>
    </>
  );
}

/** Wi-Fi arcs, as many dark as the signal is strong (the rest faint). */
function SignalIcon({ level, label }: { level: SignalLevel; label?: string }) {
  const lit = level === "strong" ? 3 : level === "fair" ? 2 : 1;
  const arc = (n: number) => (n <= lit ? 1 : 0.25);
  return (
    <svg
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      className={`inline-block align-[-4px] ${level === "weak" ? "text-warn" : ""}`}
    >
      <path d="M12 19h.01" />
      <path d="M8.5 15.5a5 5 0 0 1 7 0" opacity={arc(1)} />
      <path d="M5.3 12.3a9.5 9.5 0 0 1 13.4 0" opacity={arc(2)} />
      <path d="M2 9a14 14 0 0 1 20 0" opacity={arc(3)} />
    </svg>
  );
}

/** The switch's Wi-Fi key as an icon; its words in a tooltip and for screen readers. */
function KeyCell({ item }: { item: HomeSwitch }) {
  const alert = keyAlert(item);
  const text = keyText(item);
  if (alert && alert !== "blocked") {
    return (
      <Link href={`/switches/${item.mac}`} title={text} aria-label={text} className="inline-block text-danger hover:opacity-80">
        <KeyIcon kind="alert" />
      </Link>
    );
  }
  const kind = alert === "blocked" ? "blocked" : item.key === "confirmed" ? "confirmed" : item.key === "trusted" ? "trusted" : null;
  if (!kind) return <span className="text-xs text-muted">{text}</span>;
  const tone = kind === "confirmed" ? "text-ok" : kind === "blocked" ? "text-danger" : "text-muted";
  return (
    <span title={text} className={`inline-block ${tone}`}>
      <KeyIcon kind={kind} label={text} />
    </span>
  );
}

function KeyIcon({ kind, label }: { kind: "confirmed" | "trusted" | "blocked" | "alert"; label?: string }) {
  return (
    <svg
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="inline-block align-[-4px]"
    >
      {kind === "alert" ? (
        <>
          <path d="M12 4l9 16H3z" />
          <path d="M12 10v4M12 17h.01" />
        </>
      ) : (
        <>
          <path d="M12 3l7 3v5c0 4.5-3 8-7 10c-4-2-7-5.5-7-10V6z" />
          {kind === "confirmed" ? <path d="M9 12l2 2l4-4" /> : null}
          {kind === "blocked" ? <path d="M9.5 9.5l5 5M14.5 9.5l-5 5" /> : null}
        </>
      )}
    </svg>
  );
}

/** What the icons and numbers in the table mean. */
function Legend({ showReport }: { showReport: boolean }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line px-4 py-2.5 text-xs text-muted">
      {showReport ? (
        <>
          <span className="whitespace-nowrap">
            <SignalIcon level="strong" /> strong
          </span>
          <span className="whitespace-nowrap">
            <SignalIcon level="fair" /> fair
          </span>
          <span className="whitespace-nowrap">
            <SignalIcon level="weak" /> weak
          </span>
          <span>↓ received · ↑ transmit power, dBm · max: the limit on battery</span>
          <span className="whitespace-nowrap">Drops · time since the switch started</span>
        </>
      ) : null}
      <span className="whitespace-nowrap">
        <span className="text-ok">
          <KeyIcon kind="confirmed" />
        </span>{" "}
        confirmed over USB
      </span>
      <span className="whitespace-nowrap">
        <KeyIcon kind="trusted" /> trusted on first use
      </span>
      <span className="whitespace-nowrap">
        <span className="text-danger">
          <KeyIcon kind="alert" />
        </span>{" "}
        needs a look
      </span>
      <span className="whitespace-nowrap">
        <span className="text-danger">
          <KeyIcon kind="blocked" />
        </span>{" "}
        blocked
      </span>
    </div>
  );
}

export function OnNowChip({ item }: { item: HomeSwitch }) {
  const network = item.net_in_use;
  if (!item.wifi_capable && !network) return <span className="text-xs text-muted">Not reported</span>;
  if (!network) return <span className="text-xs text-muted">Not known yet</span>;
  return (
    <>
      <RoleChip role={network.role} /> <span className="text-xs text-muted">{visibleSsid(network.ssid)}</span>
    </>
  );
}

const ROLE_CHIP_TONE: Record<WifiRole, string> = {
  primary: "bg-ok-soft text-ok",
  secondary: "bg-ok-soft text-ok",
  backup: "bg-warn-soft text-warn",
};

function RoleChip({ role }: { role: WifiRole }) {
  return <span className={`inline-block rounded-full px-2 py-0.5 text-xs ${ROLE_CHIP_TONE[role]}`}>{ROLE_LABEL[role]}</span>;
}

function networksCell(home: HomeNetworks, item: HomeSwitch, nexts: RoleNext[], latest: { round: string; simple: string }): string {
  if (!item.wifi_capable) return `Only knows one network · ${firmwareLine(item, latest)}`;
  const { received, of } = heldRoles(home, item);
  const parts = [of > 0 ? receivedCell(received, of) : "None yet"];
  for (const next of nexts) {
    const state = changeStateOf(item, next);
    if (state === "moved") parts.push("on the new password");
    else if (state === "received") parts.push("new password received");
    else if (state === "waiting") parts.push("new password not yet");
  }
  if (item.reenter.length > 0) parts.push("re-enter the password");
  return parts.join(" · ");
}

function releaseLine(switches: HomeSwitch[], latest: { round: string; simple: string }): string {
  const products = [...new Set(switches.map((item) => item.product))].filter(
    (product): product is "round" | "simple" => product === "round" || product === "simple",
  );
  const parts = products.map((product) => {
    const need = firmwareNeed({ product, firmware: null }, latest);
    return need?.latest
      ? `${productName(product)} switches need ${WIFI_FIRMWARE[product]} or later: update them to ${need.latest} on Switches.`
      : `${productName(product)} switches need ${WIFI_FIRMWARE[product]} or later, which is not released yet.`;
  });
  return parts.join(" ");
}

function alertLine(item: HomeSwitch): string {
  switch (keyAlert(item)) {
    case "unusual":
      return "it came back with a different Wi-Fi key. It gets no Wi-Fi changes until you choose.";
    case "firmware":
      return "it checked in with older firmware than before. It gets no Wi-Fi changes until this clears.";
    case "unconfirmed":
      return "it reported a Wi-Fi key the console hasn't confirmed. It gets no Wi-Fi changes until you choose.";
    case "blocked":
      return "blocked. It gets no Wi-Fi changes until it is set up again over USB.";
    default:
      return "";
  }
}

function unusableNote(names: string[]): string {
  if (names.length === 0) return "";
  return ` ${names.join(", ")} got nothing: ${names.length === 1 ? "its Wi-Fi key can't" : "their Wi-Fi keys can't"} be used. Confirm ${names.length === 1 ? "it" : "them"} with Setup over USB.`;
}

function names(list: string[]): string {
  return list.length <= 1 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

function nameOf(data: HomeNetworks, mac: string): string {
  const item = data.switches.find((sw) => sw.mac === mac);
  return item ? switchName(item) : mac;
}

/** `409 network_in_use` (NEW-C): who is on which network now, and nothing was sent. */
function inUseProblem(macs: string[], role: WifiRole, data: HomeNetworks): string {
  const on = macs.map((mac) => {
    const network = data.switches.find((sw) => sw.mac === mac)?.net_in_use;
    return network && network.role === role
      ? `${nameOf(data, mac)} is on ${visibleSsid(network.ssid)}`
      : `${nameOf(data, mac)} is on its current ${role} network`;
  });
  const who = macs.length === 1 ? "it" : "they";
  // Only a primary or secondary has a prepared change (F3): the backup is replaced or removed.
  const instead = role === "backup" ? "" : " Prepare a change instead.";
  return `${names(on)} right now, so ${who} can't be given this network yet. Nothing was sent.${instead}`;
}

/** The seals route's per-switch `in_use` (lane 1): those switches got nothing. */
function inUseNote(macs: string[], role: WifiRole, data: HomeNetworks): string {
  if (macs.length === 0) return "";
  const parts = macs.map((mac) => {
    const network = data.switches.find((sw) => sw.mac === mac)?.net_in_use;
    return network && network.role === role ? `${nameOf(data, mac)} (on ${visibleSsid(network.ssid)})` : nameOf(data, mac);
  });
  return ` ${names(parts)} got nothing: ${macs.length === 1 ? "it is" : "they are"} on a ${role} network right now that this would take away.`;
}

/** Frozen targets the send left out because they changed after the form opened. */
function droppedNote(dropped: FrozenTarget[]): string {
  if (dropped.length === 0) return "";
  return ` ${names(dropped.map((t) => t.name))} changed since the form opened and got nothing.`;
}

/** A change's switches on another network of the role: "Office keeps Casa2". */
function keepsNote(keeps: { name: string; ssid: string }[]): string {
  if (keeps.length === 0) return "";
  return ` ${names(keeps.map(({ name, ssid }) => `${name} keeps ${visibleSsid(ssid)}`))}.`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}
