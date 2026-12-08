"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { MAX_PASSWORD_BYTES, utf8Length } from "@/lib/wifi-seal";

export const PRIMARY_BUTTON =
  "shrink-0 rounded-md bg-filament px-3 py-1.5 text-sm font-medium text-filament-ink disabled:opacity-50";
export const SECONDARY_BUTTON =
  "shrink-0 rounded-md border border-line px-3 py-1.5 text-sm text-muted hover:border-filament/50 hover:text-filament disabled:opacity-50";
export const DANGER_BUTTON =
  "shrink-0 rounded-md bg-danger px-3 py-1.5 text-sm font-medium text-background disabled:opacity-50";

/**
 * A Wi-Fi password form. The password lives only in the (uncontrolled) input: it is read when
 * the form is sent, handed to `onSubmit`, and the input is cleared once the send succeeds, when
 * the form closes, and when it unmounts. No React state holds it.
 */
export function WifiNetworkForm({
  heading,
  intro,
  ssid,
  ssidEditable,
  newSsidOption,
  submitLabel,
  busyLabel = "Sealing and sending…",
  canSubmit,
  children,
  onSubmit,
  onCancel,
}: {
  heading: string;
  intro: ReactNode;
  /** The current SSID: fixed unless `ssidEditable`, or the person ticks "the name changes too". */
  ssid: string;
  ssidEditable: boolean;
  /** For a prepared change: offer "The network name changes too". */
  newSsidOption: boolean;
  submitLabel: string;
  busyLabel?: string;
  canSubmit: boolean;
  /** Who gets it and who doesn't, shown above the buttons. */
  children?: ReactNode;
  /**
   * Seals and sends. `isCurrent` turns false once the form changes or closes, so a seal that
   * finishes late sends nothing. Returns an error line, or null when it was sent.
   */
  onSubmit: (ssid: string, password: string, isCurrent: () => boolean) => Promise<string | null>;
  onCancel: () => void;
}) {
  const ids = useId();
  const passwordRef = useRef<HTMLInputElement>(null);
  const epoch = useRef(0);
  const [shown, setShown] = useState(false);
  const [bytes, setBytes] = useState(0);
  const [newName, setNewName] = useState(false);
  const [name, setName] = useState(ssidEditable ? ssid : "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // Leaving the form (Cancel, another view, another page) clears the password and makes any
  // seal still running stale.
  useEffect(() => {
    const input = passwordRef.current;
    const current = epoch;
    return () => {
      current.current++;
      if (input) input.value = "";
    };
  }, []);

  function changed() {
    epoch.current++;
    setProblem(null);
  }

  const editing = ssidEditable || newName;
  const sendSsid = editing ? name : ssid;
  const tooLong = bytes > MAX_PASSWORD_BYTES;

  async function send(event: FormEvent) {
    event.preventDefault();
    const input = passwordRef.current;
    if (!input || busy) return;
    const started = ++epoch.current;
    setBusy(true);
    setProblem(null);
    const error = await onSubmit(sendSsid, input.value, () => epoch.current === started);
    if (epoch.current !== started) return; // closed or changed meanwhile: nothing to show
    setBusy(false);
    if (error) {
      setProblem(error);
      return;
    }
    input.value = "";
    setBytes(0);
  }

  return (
    <form onSubmit={send} className="flex flex-col gap-4" autoComplete="off">
      <h2 className="text-lg font-medium">{heading}</h2>
      <div className="text-sm">{intro}</div>
      {editing ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${ids}-ssid`} className="text-sm font-medium">
            {ssidEditable ? "Network name" : "New network name"}
          </label>
          <input
            id={`${ids}-ssid`}
            type="text"
            value={name}
            disabled={busy}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(event) => {
              changed();
              setName(event.target.value);
            }}
            className="rounded-md border border-line bg-background px-3 py-2 text-sm focus:border-filament focus:outline-none"
          />
          <span className="text-xs text-muted">
            Exactly as your phone lists it. It must be a 2.4 GHz network.
          </span>
        </div>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-password`} className="text-sm font-medium">
          {newSsidOption && !newName ? `New password for ${ssid}` : `Password for ${sendSsid || "this network"}`}
        </label>
        <div className="flex gap-2">
          <input
            id={`${ids}-password`}
            ref={passwordRef}
            type={shown ? "text" : "password"}
            disabled={busy}
            // Shown as text, the field must not land in the browser's form history.
            autoComplete={shown ? "off" : "new-password"}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(event) => {
              changed();
              setBytes(utf8Length(event.target.value));
            }}
            className="min-w-0 flex-1 rounded-md border border-line bg-background px-3 py-2 text-sm focus:border-filament focus:outline-none"
          />
          <button type="button" className={SECONDARY_BUTTON} onClick={() => setShown((value) => !value)}>
            {shown ? "Hide" : "Show"}
          </button>
        </div>
        {tooLong ? (
          <span className="text-xs text-danger">A switch takes passwords up to {MAX_PASSWORD_BYTES} bytes.</span>
        ) : null}
      </div>
      {newSsidOption ? (
        <label className="flex cursor-pointer items-start gap-2.5 text-sm">
          <input
            type="checkbox"
            checked={newName}
            disabled={busy}
            onChange={() => {
              changed();
              setNewName((value) => !value);
            }}
            className="mt-1 accent-filament"
          />
          <span>
            The network name changes too
            <br />
            <span className="text-xs text-muted">For a new router, or a new name on the same one.</span>
          </span>
        </label>
      ) : null}
      {children}
      <p className="text-xs text-muted">
        Sealed in this browser for each switch. The console relays it but can&apos;t read it.
      </p>
      {problem ? (
        <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
          {problem}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy || !canSubmit || tooLong} className={PRIMARY_BUTTON}>
          {busy ? busyLabel : submitLabel}
        </button>
        <button
          type="button"
          className={SECONDARY_BUTTON}
          onClick={() => {
            epoch.current++;
            if (passwordRef.current) passwordRef.current.value = "";
            onCancel();
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
