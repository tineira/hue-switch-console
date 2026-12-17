"use client";

import { useState } from "react";
import { DANGER_BUTTON, PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/app/switches/wifi-network-form";
import type { HomeNetworks, RoleNext, WifiRole } from "@/lib/wifi-api";
import {
  ROLE_LABEL,
  SKIP_TEXT,
  changeStage,
  changeStateOf,
  finishShown,
  lateEligible,
  lateKept,
  reenterGroups,
  sealTargets,
  switchName,
  visibleSsid,
  wasPromoted,
} from "@/lib/wifi-home";

const STEPS = ["New password", "Send to switches", "Change your router", "Switches move"];

const STATE_TEXT = {
  moved: { text: "On the new password", className: "text-ok" },
  received: { text: "Received", className: "text-ok" },
  waiting: { text: "Waiting for check-in", className: "text-muted" },
  none: { text: "Not sent", className: "text-warn" },
} as const;

/** Where a prepared change of the primary or secondary stands, and what to do next. */
export function ChangeProgress({
  home,
  role,
  next,
  lastKnown,
  routerChanged,
  busy,
  onRouterChanged,
  onCancel,
  onFinish,
  onSendLate,
  onReenter,
  onBack,
}: {
  home: HomeNetworks;
  role: WifiRole;
  /** Null once the change was promoted (or cancelled elsewhere). */
  next: RoleNext | null;
  /** The change as last seen, to say what finished. */
  lastKnown: RoleNext | null;
  routerChanged: boolean;
  busy: boolean;
  onRouterChanged: () => void;
  onCancel: () => void;
  onFinish: () => void;
  onSendLate: () => void;
  onReenter: (group: ReturnType<typeof reenterGroups>[number]) => void;
  onBack: () => void;
}) {
  const [askFinish, setAskFinish] = useState(false);
  const [askCancel, setAskCancel] = useState(false);
  const nameOf = (mac: string) => {
    const item = home.switches.find((sw) => sw.mac === mac);
    return item ? switchName(item) : mac;
  };

  if (!next) {
    const promoted = lastKnown !== null && wasPromoted(home, lastKnown.id);
    return (
      <section className="flex flex-col gap-3 rounded-xl border border-line bg-cream p-5">
        {promoted && lastKnown ? (
          <h2 className="flex items-center gap-2 text-lg font-medium text-ok">
            <CheckIcon />
            Done: the new password of {visibleSsid(lastKnown.ssid)} is now the current one
          </h2>
        ) : (
          <h2 className="text-lg font-medium">This change is no longer prepared</h2>
        )}
        <p className="text-sm text-muted">
          {promoted
            ? "Each switch erases the old password once it has joined the new one. Switches that join this home later get the new one in Setup."
            : `There is no prepared change for the ${ROLE_LABEL[role].toLowerCase()} network now: it was cancelled or finished. The networks page shows what each switch has.`}
        </p>
        <div>
          <button type="button" className={PRIMARY_BUTTON} onClick={onBack}>
            Back to Wi-Fi networks
          </button>
        </div>
      </section>
    );
  }

  const failed = reenterGroups(home).filter((group) => group.role === role);
  const stage = changeStage(next, routerChanged, failed.length > 0);
  const left = sealTargets(home.switches).left;
  const canCancel = next.can_cancel && !routerChanged;
  const at = stage === "sending" ? 1 : stage === "ready" ? 2 : 3;
  const sealed = home.switches.filter((item) => changeStateOf(item, next) !== "none");
  // Late copies follow the change's own rule (Tomas, 2026-12-17): only switches on the network it
  // replaces, or with none of the role; the others keep theirs and are named.
  const late = lateEligible(home, role, next);
  const kept = lateKept(home, role, next);
  const pct = (part: number, whole: number) => `${whole > 0 ? Math.round((part / whole) * 100) : 0}%`;

  return (
    <section className="flex flex-col gap-4 rounded-xl border border-line bg-cream p-5">
      <ol aria-label="Steps" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {STEPS.map((label, i) => (
          <li key={label} className={`flex flex-col gap-1.5 text-xs ${i <= at ? "" : "text-muted"}`}>
            <span
              className={`h-1 rounded-full ${i < at ? "bg-ok" : i === at ? "bg-filament" : "bg-line"}`}
              aria-hidden="true"
            />
            <span>
              <span className="font-mono">{i + 1}</span> {label}
              {i === at ? <span className="sr-only"> (current step)</span> : null}
            </span>
          </li>
        ))}
      </ol>

      {stage === "sending" ? (
        <div className="flex flex-col gap-3">
          <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <strong className="text-lg font-semibold">
              Received by {next.received} of {next.sealed_for} switches
            </strong>
          </p>
          <p className="text-sm text-muted">
            The first check-in can take up to 30 minutes: idle switches check in every 30 minutes.
            After that, they check in every 30 seconds while this page is open, so keep it open.
          </p>
          <Bar value={pct(next.received, next.sealed_for)} tone="bg-filament" />
        </div>
      ) : stage === "ready" ? (
        <div className="flex flex-col gap-3">
          <p className="flex items-center gap-2 font-semibold text-ok">
            <CheckIcon />
            All {next.sealed_for} switches report they have the new password
          </p>
          {left.length > 0 ? (
            <div className="rounded-lg border border-warn/40 bg-warn-soft px-3 py-2 text-sm">
              <p className="font-medium">
                {left.length === 1 ? "This switch won't get it" : `These ${left.length} switches won't get it`} and{" "}
                {left.length === 1 ? "goes" : "go"} offline when the router changes:
              </p>
              <ul className="mt-1 flex flex-col gap-0.5">
                {left.map(({ item, reason }) => (
                  <li key={item.mac}>
                    {switchName(item)}: {SKIP_TEXT[reason]}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <h2 className="text-lg font-medium">Now change it on your router</h2>
          <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm">
            <li>Open your router&apos;s settings and set the new password{next.ssid ? ` for ${visibleSsid(next.ssid)}` : ""}.</li>
            <li>Come back here. The switches move to the new password by themselves, usually within a minute or two.</li>
          </ol>
          <p className="text-sm text-muted">
            No rush: until the router changes, the switches keep using the current password. If a switch still
            can&apos;t join afterwards, turn on the backup hotspot: it comes back to the console through it.
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <strong className="text-lg font-semibold">
            Moved to the new password: {next.moved} of {next.sealed_for}
          </strong>
          <Bar value={pct(next.moved, next.sealed_for)} tone="bg-ok" />
          <p className="text-sm text-muted">
            A switch moves after its current password fails, then checks in. Waiting more than 10
            minutes? It may be out of range: turn on the backup hotspot.
          </p>
        </div>
      )}

      <ul className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
        {sealed.map((item) => {
          const state = STATE_TEXT[changeStateOf(item, next)];
          return (
            <li key={item.mac} className="flex justify-between gap-3 border-b border-line py-1.5">
              <span className="truncate">{switchName(item)}</span>
              <span className={state.className}>{state.text}</span>
            </li>
          );
        })}
      </ul>

      {failed.map((group) => (
        <div key={group.id} role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-warn/40 bg-warn-soft px-3 py-2 text-sm">
          <p className="min-w-0 flex-[1_1_280px]">
            <strong className="font-semibold">{group.switches.map(switchName).join(", ")}</strong>{" "}
            couldn&apos;t open the password of {visibleSsid(group.ssid)}. Re-enter it before you change the router.
          </p>
          <button type="button" className={SECONDARY_BUTTON} onClick={() => onReenter(group)}>
            Re-enter the password
          </button>
        </div>
      ))}

      {late.length > 0 ? (
        <p className="rounded-lg border border-warn/40 bg-warn-soft px-3 py-2 text-sm">
          {late.map(switchName).join(", ")} can take the new password now but {late.length === 1 ? "doesn't" : "don't"} have it.{" "}
          <button type="button" onClick={onSendLate} className="font-medium underline underline-offset-2">
            Type it again to send it
          </button>
        </p>
      ) : null}

      {kept.length > 0 ? (
        <p className="rounded-lg border border-line bg-background px-3 py-2 text-sm">
          {kept.map(({ item, ssid }) => `${switchName(item)} keeps ${visibleSsid(ssid)}`).join(", ")}: on another{" "}
          {ROLE_LABEL[role].toLowerCase()} network, which this change doesn&apos;t replace. Give{" "}
          {kept.length === 1 ? "it" : "them"} the new one over USB in Setup if needed.
        </p>
      ) : null}

      {stage === "sending" ? (
        <p className="text-sm text-muted">
          A switch that never checks in (unplugged, out of range) won&apos;t have it. If you change the
          router anyway, it goes offline until you turn on the backup hotspot.
        </p>
      ) : null}

      {askFinish ? (
        <div role="alertdialog" aria-label="Finish the change" className="flex flex-col gap-2 rounded-lg border border-warn/40 bg-warn-soft px-3 py-3 text-sm">
          <p>
            <strong className="font-semibold">Finish now?</strong>{" "}
            {next.not_moved.length > 0
              ? `${next.not_moved.map(nameOf).join(", ")} ${next.not_moved.length === 1 ? "hasn't" : "haven't"} moved yet. ${next.not_moved.length === 1 ? "It keeps" : "They keep"} the old password until ${next.not_moved.length === 1 ? "it joins" : "they join"} the new one; one that never does goes offline once the router has changed.`
              : "Every switch has moved."}
          </p>
          <div className="flex gap-2">
            <button type="button" disabled={busy} className={PRIMARY_BUTTON} onClick={onFinish}>
              {busy ? "Finishing…" : "Finish"}
            </button>
            <button type="button" className={SECONDARY_BUTTON} onClick={() => setAskFinish(false)}>
              Not yet
            </button>
          </div>
        </div>
      ) : askCancel && canCancel ? (
        <div role="alertdialog" aria-label="Cancel the change" className="flex flex-col gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-3 text-sm">
          <p>
            <strong className="font-semibold">Cancel the change?</strong> Every switch drops the new
            password and keeps the current one. Don&apos;t change the router after this.
          </p>
          <div className="flex gap-2">
            <button type="button" disabled={busy} className={DANGER_BUTTON} onClick={onCancel}>
              {busy ? "Cancelling…" : "Cancel the change"}
            </button>
            <button type="button" className={SECONDARY_BUTTON} onClick={() => setAskCancel(false)}>
              Keep it
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {stage === "ready" ? (
            <button type="button" className={PRIMARY_BUTTON} onClick={onRouterChanged}>
              I changed it
            </button>
          ) : null}
          {finishShown(next, routerChanged, stage) ? (
            <button type="button" className={PRIMARY_BUTTON} onClick={() => setAskFinish(true)}>
              Finish
            </button>
          ) : null}
          {canCancel ? (
            <button type="button" className={SECONDARY_BUTTON} onClick={() => setAskCancel(true)}>
              Cancel the change
            </button>
          ) : null}
          {stage === "sending" ? (
            <button type="button" className={SECONDARY_BUTTON} onClick={onRouterChanged}>
              I changed the router anyway
            </button>
          ) : null}
          <button type="button" className={SECONDARY_BUTTON} onClick={onBack}>
            Back to Wi-Fi networks
          </button>
        </div>
      )}
    </section>
  );
}

function Bar({ value, tone }: { value: string; tone: string }) {
  return (
    <div className="h-2 rounded-full bg-background" aria-hidden="true">
      <div className={`h-2 rounded-full ${tone}`} style={{ width: value }} />
    </div>
  );
}

export function CheckIcon() {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}
