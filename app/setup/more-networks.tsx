"use client";

import { useState } from "react";
import { buildHuenetLine, type HuenetField, type NetRole } from "@/lib/web-setup/huenet";

const INPUT =
  "w-full rounded-md border border-line bg-background px-3 py-2 text-sm outline-none focus:border-filament";
const PRIMARY =
  "w-fit rounded-md bg-filament px-3 py-2 text-sm font-medium text-filament-ink disabled:opacity-60";
const LINK =
  "w-fit text-sm text-muted underline underline-offset-2 hover:text-foreground disabled:opacity-60";

const ROLES: NetRole[] = ["secondary", "backup"];

type FieldErrors = Partial<Record<`${NetRole}-${HuenetField}`, string>>;

/**
 * The secondary (optional) and backup (recommended) networks, sent with `HUENET` after the
 * primary went over Improv. Names start from the home's networks; the person types passwords.
 * The passwords live only in this form: `onSend` gets the built line, which goes to the board
 * and nowhere else, and each password field is cleared once its line was sent.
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
  onSend: (items: { role: NetRole; line: string; removes: boolean }[]) => Promise<NetRole[]>;
}) {
  // null: follow the home's name (it may arrive after the form opens).
  const [ssid, setSsid] = useState<Record<NetRole, string | null>>({ secondary: null, backup: null });
  const [password, setPassword] = useState<Record<NetRole, string>>({ secondary: "", backup: "" });
  // null: the default (secondary skipped unless the home has one; backup offered).
  const [skip, setSkip] = useState<Record<NetRole, boolean | null>>({ secondary: null, backup: null });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [note, setNote] = useState<string | null>(null);

  const home: Record<NetRole, string | null> = { secondary: homeSecondary, backup: homeBackup };
  const shownSsid = (role: NetRole) => ssid[role] ?? home[role] ?? "";
  const skipped = (role: NetRole) => skip[role] ?? (role === "secondary" ? !homeSecondary : false);

  function edit(role: NetRole, field: HuenetField, value: string) {
    if (field === "ssid") setSsid((prev) => ({ ...prev, [role]: value }));
    else setPassword((prev) => ({ ...prev, [role]: value }));
    setErrors((prev) => ({ ...prev, [`${role}-${field}`]: undefined }));
    setNote(null);
  }

  function setSkipped(role: NetRole, value: boolean) {
    setSkip((prev) => ({ ...prev, [role]: value }));
    setErrors({});
    setNote(null);
    if (value) setPassword((prev) => ({ ...prev, [role]: "" }));
  }

  async function save() {
    setNote(null);
    const roles = ROLES.filter((role) => !skipped(role));
    if (roles.length === 0) {
      setNote("Both are skipped: nothing to save.");
      return;
    }
    // Check every field before anything goes to the board.
    const found: FieldErrors = {};
    const lines: { role: NetRole; line: string; removes: boolean }[] = [];
    for (const role of roles) {
      const built = buildHuenetLine(role, shownSsid(role), password[role]);
      if (!built.ok) found[`${role}-${built.field}`] = built.message;
      else lines.push({ role, line: built.line, removes: built.removes });
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    const removals = lines.filter((l) => l.removes).map((l) => l.role);
    if (
      removals.length > 0 &&
      !window.confirm(
        `The ${removals.join(" and ")} network name is empty. Remove the ${removals.join(" and ")} network from this switch?`,
      )
    ) {
      return;
    }
    try {
      await onSend(lines);
    } finally {
      // Sent or not, the passwords are not kept: the person types them again to retry.
      setPassword({ secondary: "", backup: "" });
    }
  }

  function roleFields(role: NetRole, nameLabel: string, passwordLabel: string) {
    const name = shownSsid(role);
    return (
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-sm text-muted">{nameLabel}</span>
          <input
            value={name}
            onChange={(event) => edit(role, "ssid", event.target.value)}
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
          <input
            type="password"
            value={password[role]}
            onChange={(event) => edit(role, "password", event.target.value)}
            placeholder={name ? `Password of ${name}` : undefined}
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
            <button type="button" disabled={busy} onClick={() => setSkipped("secondary", true)} className={LINK}>
              Skip the secondary
            </button>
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
            <button type="button" disabled={busy} onClick={() => setSkipped("backup", true)} className={LINK}>
              Skip the backup
            </button>
          </>
        )}
      </fieldset>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <button type="submit" disabled={busy} className={PRIMARY}>
          Save to the switch
        </button>
        <span className="text-sm text-muted">These are only stored: the switch joins them when it needs to.</span>
      </div>
      {note ? <p className="text-sm text-muted">{note}</p> : null}
    </form>
  );
}
