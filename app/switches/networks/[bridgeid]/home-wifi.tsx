"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChangeProgress } from "@/app/switches/networks/[bridgeid]/change-progress";
import { BackupBanner, WifiIcon } from "@/app/switches/wifi-panel";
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
  lateForChange,
  missingTargets,
  missingText,
  networkText,
  productName,
  reenterGroups,
  receivedCell,
  roleCounts,
  roleItem,
  sealTargets,
  switchName,
} from "@/lib/wifi-home";

type Panel =
  /** `ssids`: the role's current SSIDs when the form opened; the SSID stays fixed while it is open. */
  | { kind: "form"; form: NetworkForm; ssids: string[] }
  | { kind: "reenter"; id: string; role: WifiRole; ssid: string; macs: string[] }
  /** "Send to {n} more switches": the targets are worked out again from the latest data at send. */
  | { kind: "missing"; id: string; role: WifiRole; ssid: string }
  | { kind: "progress"; role: WifiRole }
  | { kind: "remove"; role: WifiRole }
  | null;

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
    setLoadError(null);
    setHome(result.data);
    const capable = result.data.switches.some((item) => item.wifi_capable);
    const startFast = capable && !fastPoll.current;
    fastPoll.current = capable;
    if (startFast) void load();
    setLastNext((known) => {
      const merged = { ...known };
      for (const role of ROLES) {
        const next = result.data.roles[role]?.next;
        if (next) merged[role] = next;
      }
      return merged;
    });
  }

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

  function open(next: Panel) {
    setError(null);
    setNotice(null);
    setPanel(next);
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

  function outcomeError(outcome: SubmitOutcome): string | null {
    if (outcome.ok) return null;
    if ("stale" in outcome) return null;
    if ("problem" in outcome) return outcome.problem;
    if (outcome.failed.error === "key_changed") void load();
    return wifiErrorText(outcome.failed, "Couldn't send it");
  }

  async function sendForm(form: NetworkForm, ssid: string, password: string, isCurrent: () => boolean) {
    if (!home) return "This page hasn't loaded yet.";
    const outcome = await submitNetwork(bridgeid, form, ssid, password, home, isCurrent);
    const problem = outcomeError(outcome);
    if (problem || !outcome.ok || !alive.current) return problem;
    const what =
      form.kind === "change" ? `The new password for ${ssid}` : form.kind === "replace" ? `The backup network ${ssid}` : `${ssid}`;
    setNotice(
      `${what} was sealed for ${plural(outcome.sealedFor, "switch", "switches")} and is on its way.${unusableNote(outcome.unusable)}`,
    );
    if (form.kind === "change") {
      setRouterChanged((known) => ({ ...known, [form.role]: undefined }));
      setPanel({ kind: "progress", role: form.role });
    } else {
      setPanel(null);
    }
    void load();
    return null;
  }

  async function sendReenter(item: { id: string; role: WifiRole; ssid: string }, macs: string[], password: string, isCurrent: () => boolean) {
    if (!home) return "This page hasn't loaded yet.";
    const outcome = await submitReenter(bridgeid, item, password, home, macs, isCurrent);
    const problem = outcomeError(outcome);
    if (problem || !outcome.ok || !alive.current) return problem;
    setNotice(`The password for ${item.ssid} was sealed again for ${plural(outcome.sealedFor, "switch", "switches")}.${unusableNote(outcome.unusable)}`);
    setPanel(null);
    void load();
    return null;
  }

  async function sendMissing(id: string, password: string, isCurrent: () => boolean) {
    if (!home) return "This page hasn't loaded yet.";
    // From the data on screen now, not when the form opened: a switch that got it, or joined
    // another network of the role, since then is not sent to.
    const { item, targets } = missingTargets(home, id);
    if (!item || targets.length === 0) return "No switch is waiting for this network now. Nothing was sent.";
    const outcome = await submitReenter(bridgeid, item, password, home, targets.map((target) => target.mac), isCurrent);
    const problem = outcomeError(outcome);
    if (problem || !outcome.ok || !alive.current) return problem;
    setNotice(`${item.ssid} was sealed for ${plural(outcome.sealedFor, "more switch", "more switches")} and is on its way.${unusableNote(outcome.unusable)}`);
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
  const { targets, left } = sealTargets(home.switches);

  // A form for one network: who gets it, who doesn't and why.
  function whoGetsIt(role: WifiRole, change: boolean): ReactNode {
    if (!home) return null;
    return (
      <div className="flex flex-col gap-1.5 text-sm">
        <p>
          {targets.length === 0
            ? "No switch on this Bridge can receive it yet."
            : `It goes to ${plural(targets.length, "switch", "switches")}, each with its own sealed copy:`}
        </p>
        <TargetList switches={switchesOf(home, targets)} />
        {left.length > 0 ? (
          <div className="rounded-lg border border-warn/40 bg-warn-soft px-3 py-2">
            <p className="font-medium">
              {left.length === 1 ? "This switch won't get it:" : `These ${left.length} switches won't get it:`}
            </p>
            <ul className="mt-1 flex flex-col gap-0.5">
              {left.map(({ item, reason }) => (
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

  let body: ReactNode;
  if (panel?.kind === "form") {
    const { form, ssids } = panel;
    const current = ssids[0] ?? "";
    body = (
      <section className="max-w-2xl rounded-xl border border-line bg-cream p-5">
        <WifiNetworkForm
          heading={
            form.kind === "change"
              ? ssids.length > 1
                ? `Change the ${ROLE_LABEL[form.role].toLowerCase()} network's password`
                : `Change the password of ${current}`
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
          ssidChoices={form.kind === "change" && ssids.length > 1 ? ssids : undefined}
          ssidEditable={form.kind !== "change"}
          newSsidOption={form.kind === "change"}
          submitLabel={`Send to ${plural(targets.length, "switch", "switches")}`}
          canSubmit={targets.length > 0 && !busy}
          onSubmit={(ssid, password, isCurrent) => sendForm(form, ssid, password, isCurrent)}
          onCancel={() => open(null)}
        >
          {whoGetsIt(form.role, form.kind === "change")}
        </WifiNetworkForm>
      </section>
    );
  } else if (panel?.kind === "reenter") {
    const item = { id: panel.id, role: panel.role, ssid: panel.ssid };
    const switches = home.switches.filter((sw) => panel.macs.includes(sw.mac));
    const { targets: usableTargets, left: unusable } = sealTargets(switches);
    const usable = usableTargets.length;
    body = (
      <section className="max-w-2xl rounded-xl border border-line bg-cream p-5">
        <WifiNetworkForm
          heading={`Re-enter the password of ${panel.ssid}`}
          intro={
            <>
              <p>
                {ROLE_LABEL[panel.role]} network.{" "}
                {usable > 0 ? "It goes to these switches, sealed again for each:" : "None of these switches can receive it now."}
              </p>
              <TargetList switches={switchesOf(home, usableTargets)} />
            </>
          }
          ssid={panel.ssid}
          ssidEditable={false}
          newSsidOption={false}
          confirmPassword
          submitLabel={`Send to ${plural(usable, "switch", "switches")}`}
          canSubmit={usable > 0 && !busy}
          onSubmit={(_ssid, password, isCurrent) => sendReenter(item, panel.macs, password, isCurrent)}
          onCancel={() => open(null)}
        >
          {unusable.length > 0 ? <NotSentList left={unusable} role={panel.role} sending /> : null}
        </WifiNetworkForm>
      </section>
    );
  } else if (panel?.kind === "missing") {
    const { item, targets: missing, left: notSent, replaces } = missingTargets(home, panel.id);
    const ssid = item?.ssid ?? panel.ssid;
    body = (
      <section className="max-w-2xl rounded-xl border border-line bg-cream p-5">
        <WifiNetworkForm
          heading={`Send ${ssid} to the switches that don't have it`}
          intro={
            <>
              <p>
                {ROLE_LABEL[panel.role]} network.{" "}
                {missing.length > 0
                  ? "It goes to these switches, sealed for each. The switches that have it already are not touched."
                  : item
                    ? "No switch is waiting for it now."
                    : "It changed while this form was open: it is no longer this home's current network, or a change of it is prepared."}
              </p>
              {missing.length > 0 ? <TargetList switches={switchesOf(home, missing)} /> : null}
              {replaces.length > 0 ? (
                <p className="mt-1">
                  Replaces the current {ROLE_LABEL[panel.role].toLowerCase()} network on{" "}
                  {replaces.map(({ item: sw, ssid: other }) => `${switchName(sw)} (${other})`).join(", ")}.
                </p>
              ) : null}
              <p className="mt-1">Type the same password the other switches use. The console can&apos;t check it.</p>
            </>
          }
          ssid={ssid}
          ssidEditable={false}
          newSsidOption={false}
          confirmPassword
          submitLabel={`Send to ${plural(missing.length, "switch", "switches")}`}
          canSubmit={item !== null && missing.length > 0 && !busy}
          onSubmit={(_ssid, password, isCurrent) => sendMissing(panel.id, password, isCurrent)}
          onCancel={() => open(null)}
        >
          {notSent.length > 0 ? <NotSentList left={notSent} role={panel.role} sending /> : null}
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
          open({ kind: "reenter", id: next.id, role, ssid: next.ssid, macs: lateForChange(home, next).map((sw) => sw.mac) });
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
          {loadError}. Showing what loaded last.
        </p>
      ) : null}
      {body}
      {total === 0 ? null : <SwitchesTable home={home} latest={latest} />}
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
  onOpen: (panel: Panel) => void;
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
                {next.ssid !== current ? `Change to ${next.ssid}` : `Password change for ${next.ssid}`}:{" "}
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
            <strong className="font-semibold">Re-enter the password of {group.ssid}.</strong>{" "}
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
  onOpen: (panel: Panel) => void;
  onRemove: () => void;
  onCancelChange: () => void;
}) {
  const state = home.roles[role];
  const total = home.switches.length;
  const current = state.current;
  const ssid = current[0]?.ssid ?? null;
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
      <div className="flex items-center gap-2">
        <span className="text-[11px] font-semibold tracking-[0.08em] text-muted uppercase">{ROLE_LABEL[role]}</span>
        <span className="ml-auto text-xs text-muted">{ROLE_TAG[role]}</span>
      </div>
      <div className="flex items-center gap-2.5">
        <WifiIcon />
        <span className={`text-lg font-semibold ${ssid ? "" : "text-muted"}`}>{ssid ?? (role === "primary" ? "Not known yet" : "None")}</span>
      </div>
      {current.length > 1 ? (
        <p className="text-xs text-warn">
          Switches disagree: {current.map((group) => `${group.ssid} (${group.switches})`).join(", ")}.
        </p>
      ) : null}
      <p className="min-h-10 text-sm text-muted">
        {role === "primary" && !ssid
          ? "Switches report it once they run firmware with home Wi-Fi networks. It is set over USB in Setup."
          : ROLE_HELP[role]}
      </p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 rounded-lg bg-background px-3 py-2.5 text-sm">
        <dt className="text-muted">Received by</dt>
        <dd>
          {delivered} of {plural(total, "switch", "switches")}
        </dd>
        {waiting > 0 ? <dd className="col-start-2 text-warn">{waiting} waiting for their next check-in</dd> : null}
        <dt className="text-muted">In use by</dt>
        <dd>{inUse === 0 ? "none" : plural(inUse, "switch", "switches")}</dd>
      </dl>
      {next ? (
        <div className="rounded-lg border border-filament/40 bg-filament-soft px-3 py-2.5 text-sm">
          <div className="font-semibold">{next.ssid !== ssid ? `New network prepared: ${next.ssid}` : "New password prepared"}</div>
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
            Remove {ssid} from every switch on this Bridge? Switches on it now must move first.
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
              <button
                type="button"
                disabled={!canSend}
                title={noRelease ?? undefined}
                className={PRIMARY_BUTTON}
                onClick={() =>
                  onOpen({
                    kind: "form",
                    form: role === "backup" ? { kind: "replace", role } : { kind: "change", role },
                    ssids: current.map((group) => group.ssid),
                  })
                }
              >
                {role === "backup" ? "Replace" : "Prepare a password change"}
              </button>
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
              onClick={() => onOpen({ kind: "form", form: { kind: "add", role }, ssids: [] })}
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
function TargetList({ switches }: { switches: HomeSwitch[] }) {
  if (switches.length === 0) return null;
  return (
    <ul aria-label="Switches that get it" className="mt-1 flex flex-col gap-0.5 text-sm">
      {switches.map((sw) => (
        <li key={sw.mac}>
          {switchName(sw)} <span className="text-muted">— {keyText(sw)}</span>
        </li>
      ))}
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

function SwitchesTable({ home, latest }: { home: HomeNetworks; latest: { round: string; simple: string } }) {
  const nexts = ROLES.map((role) => home.roles[role].next).filter((next): next is RoleNext => next !== null);
  return (
    <section aria-label="Switches on this Bridge" className="overflow-hidden rounded-xl border border-line bg-cream">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line px-4 py-3">
        <h2 className="text-base font-medium">Switches</h2>
        <span className="text-sm text-muted">What each switch has and which network it is on now</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] border-collapse text-sm">
          <thead>
            <tr className="text-left text-muted">
              <th className="px-4 py-2.5 font-medium">Switch</th>
              <th className="px-3 py-2.5 font-medium">On now</th>
              <th className="px-3 py-2.5 font-medium">Networks</th>
              <th className="px-4 py-2.5 font-medium">Wi-Fi key</th>
            </tr>
          </thead>
          <tbody>
            {home.switches.map((item) => (
              <tr key={item.mac} className="border-t border-line">
                <td className="px-4 py-2">
                  <Link href={`/switches/${item.mac}`} className="font-medium hover:text-filament">
                    {switchName(item)}
                  </Link>{" "}
                  <span className="text-muted">· {productName(item.product)}</span>
                </td>
                <td className="px-3 py-2">
                  <OnNowChip item={item} />
                </td>
                <td className={`px-3 py-2 ${item.wifi_capable ? "" : "text-warn"}`}>{networksCell(home, item, nexts, latest)}</td>
                <td className={`px-4 py-2 ${keyAlert(item) ? "text-danger" : "text-muted"}`}>
                  {keyAlert(item) && keyAlert(item) !== "blocked" ? (
                    <Link href={`/switches/${item.mac}`} className="underline underline-offset-2">
                      {keyText(item)}
                    </Link>
                  ) : (
                    keyText(item)
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function OnNowChip({ item }: { item: HomeSwitch }) {
  const network = item.net_in_use;
  if (!item.wifi_capable && !network) return <span className="text-muted">Not reported</span>;
  if (!network) return <span className="text-muted">Not known yet</span>;
  const tone = network.role === "backup" ? "bg-warn-soft text-warn" : "bg-ok-soft text-ok";
  return <span className={`inline-block rounded-full px-2 py-0.5 text-xs ${tone}`}>{networkText(network)}</span>;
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

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}
