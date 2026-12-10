"use client";

import { useState } from "react";
import { PasswordInput } from "@/app/password-input";
import {
  huenetRemovalLine,
  planNetworkSends,
  type NetPlan,
  type NetRole,
  type NetSend,
} from "@/lib/web-setup/huenet";

const INPUT =
  "w-full rounded-md border border-line bg-background px-3 py-2 text-sm outline-none focus:border-filament disabled:opacity-60";
const PRIMARY =
  "w-fit rounded-md bg-filament px-3 py-2 text-sm font-medium text-filament-ink disabled:opacity-60";
const LINK =
  "w-fit text-sm text-muted underline underline-offset-2 hover:text-foreground disabled:opacity-60";

const NAME: Record<NetRole, string> = { secondary: "secondary", backup: "backup" };

/** What the panel did with the lines: sent (some may have failed, the panel says so) or not at all. */
export type SendOutcome = { sent: true } | { sent: false; reason: "busy" | "no-board" };

/**
 * The secondary (optional) and backup (recommended) networks, sent with `HUENET` after the
 * primary went over Improv. Names start from the home's networks; the person types passwords.
 * What is sent is `planNetworkSends`: a role goes to the board only when the person typed its
 * password in this round or ticked Open network. Removing a role is its own button and confirm.
 * The passwords live only in this form and are cleared once the lines were sent.
 */
export function MoreNetworks({
  homeSecondary,
  homeBackup,
  busy,
  onSend,
}: {
  homeSecondary: string | null;
  homeBackup: string | null;
  busy: boolean;
  /** Writes the lines to the board in order, stopping at the first failure. */
  onSend: (items: NetSend[]) => Promise<SendOutcome>;
}) {
  // null: follow the home's name (it may arrive after the form opens).
  const [ssid, setSsid] = useState<Record<NetRole, string | null>>({ secondary: null, backup: null });
  const [password, setPassword] = useState<Record<NetRole, string>>({ secondary: "", backup: "" });
  const [open, setOpen] = useState<Record<NetRole, boolean>>({ secondary: false, backup: false });
  // null: the default (secondary skipped unless the home has one; backup offered).
  const [skip, setSkip] = useState<Record<NetRole, boolean | null>>({ secondary: null, backup: null });
  const [errors, setErrors] = useState<NetPlan["errors"]>({});
  const [note, setNote] = useState<string | null>(null);

  const home: Record<NetRole, string | null> = { secondary: homeSecondary, backup: homeBackup };
  const shownSsid = (role: NetRole) => ssid[role] ?? home[role] ?? "";
  const skipped = (role: NetRole) => skip[role] ?? (role === "secondary" ? !homeSecondary : false);

  /** Clears the typed password and the Open tick of these roles (both, unless named). */
  function clearSecrets(roles: NetRole[] = ["secondary", "backup"]) {
    setPassword((prev) => ({ ...prev, ...Object.fromEntries(roles.map((role) => [role, ""])) }));
    setOpen((prev) => ({ ...prev, ...Object.fromEntries(roles.map((role) => [role, false])) }));
  }

  function touched() {
    setErrors({});
    setNote(null);
  }

  function setSkipped(role: NetRole, value: boolean) {
    setSkip((prev) => ({ ...prev, [role]: value }));
    if (value) {
      setPassword((prev) => ({ ...prev, [role]: "" }));
      setOpen((prev) => ({ ...prev, [role]: false }));
    }
    touched();
  }

  async function send(items: NetSend[], clear?: NetRole[]) {
    const outcome = await onSend(items);
    if (!outcome.sent) {
      // Nothing reached the board: keep what the person typed so they can try again.
      if (outcome.reason === "busy") setNote("Setup is busy, try again.");
      return;
    }
    clearSecrets(clear);
  }

  async function save() {
    touched();
    const plan = planNetworkSends({
      secondary: { skipped: skipped("secondary"), ssid: shownSsid("secondary"), password: password.secondary, open: open.secondary },
      backup: { skipped: skipped("backup"), ssid: shownSsid("backup"), password: password.backup, open: open.backup },
    });
    if (Object.keys(plan.errors).length > 0) {
      setErrors(plan.errors);
      return;
    }
    if (plan.sends.length === 0) {
      setNote(
        "Nothing to save: type the password of the network you want on the switch, or tick Open network.",
      );
      return;
    }
    await send(plan.sends);
  }

  async function remove(role: NetRole) {
    touched();
    if (
      !window.confirm(
        `Remove the ${NAME[role]} network from this switch? It keeps its other networks; you can add this one again later.`,
      )
    ) {
      return;
    }
    // Only the removed role's secret goes: the other role's typed password stays for its own save.
    await send([{ role, line: huenetRemovalLine(role), removes: true }], [role]);
  }

  function roleFields(role: NetRole, nameLabel: string, passwordLabel: string) {
    const name = shownSsid(role);
    return (
      <>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="text-sm text-muted">{nameLabel}</span>
            <input
              value={name}
              onChange={(event) => {
                const value = event.target.value;
                setSsid((prev) => ({ ...prev, [role]: value }));
                touched();
              }}
              autoComplete="off"
              className={INPUT}
            />
            {errors[`${role}-ssid`] ? (
              <span className="text-sm text-danger" role="alert">
                {errors[`${role}-ssid`]}
              </span>
            ) : null}
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-sm text-muted">{passwordLabel}</span>
            <PasswordInput
              value={password[role]}
              aria-label={passwordLabel}
              disabled={open[role]}
              onChange={(event) => {
                const value = event.target.value;
                setPassword((prev) => ({ ...prev, [role]: value }));
                touched();
              }}
              placeholder={open[role] ? "No password" : name ? `Password of ${name}` : undefined}
              autoComplete="off"
              className={INPUT}
            />
            {errors[`${role}-password`] ? (
              <span className="text-sm text-danger" role="alert">
                {errors[`${role}-password`]}
              </span>
            ) : null}
          </label>
        </div>
        <label className="flex w-fit items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            checked={open[role]}
            onChange={(event) => {
              const value = event.target.checked;
              setOpen((prev) => ({ ...prev, [role]: value }));
              if (value) setPassword((prev) => ({ ...prev, [role]: "" }));
              touched();
            }}
          />
          Open network (no password)
        </label>
      </>
    );
  }

  function roleActions(role: NetRole) {
    return (
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <button type="button" disabled={busy} onClick={() => setSkipped(role, true)} className={LINK}>
          Skip the {NAME[role]}
        </button>
        <button type="button" disabled={busy} onClick={() => void remove(role)} className={LINK}>
          Remove this network from the switch
        </button>
      </div>
    );
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) void save();
      }}
      className="flex flex-col gap-3"
    >
      <fieldset className="flex flex-col gap-2.5 rounded-lg border border-line p-3">
        <legend className="px-1.5 font-medium">
          Secondary network <span className="font-normal text-muted">· optional</span>
        </legend>
        {skipped("secondary") ? (
          <button type="button" disabled={busy} onClick={() => setSkipped("secondary", false)} className={LINK}>
            Add a secondary network
          </button>
        ) : (
          <>
            <p className="text-sm text-muted">For a home that needs a second network to reach every room.</p>
            {roleFields("secondary", "Network", "Password")}
            {roleActions("secondary")}
          </>
        )}
      </fieldset>

      <fieldset className="flex flex-col gap-2.5 rounded-lg border border-filament/40 p-3">
        <legend className="px-1.5 font-medium">
          Backup network <span className="font-normal text-filament">· recommended</span>
        </legend>
        {skipped("backup") ? (
          <button type="button" disabled={busy} onClick={() => setSkipped("backup", false)} className={LINK}>
            Add a backup network
          </button>
        ) : (
          <>
            <p className="text-sm">
              Use <span className="font-medium">your phone&apos;s hotspot</span>. If the home Wi-Fi ever
              fails or its password changes without warning, turn the hotspot on: the switches join it,
              reach the console, and you fix their Wi-Fi from there instead of taking them out of the
              wall.
            </p>
            {roleFields("backup", "Hotspot name", "Hotspot password")}
            <p className="text-sm text-muted">
              The hotspot can stay off: the switch only uses it when the home network fails. On iPhone,
              turn on Maximize Compatibility in Personal Hotspot; switches use 2.4 GHz only.
            </p>
            {roleActions("backup")}
          </>
        )}
      </fieldset>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <button type="submit" disabled={busy} className={PRIMARY}>
          Save to the switch
        </button>
        <span className="text-sm text-muted">
          Only networks whose password you typed are sent. They are stored: the switch joins them when it
          needs to.
        </span>
      </div>
      {note ? (
        <p className="text-sm text-muted" role="status">
          {note}
        </p>
      ) : null}
    </form>
  );
}
