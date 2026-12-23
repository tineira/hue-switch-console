"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/app/button-styles";
import { AP_NAME_MAX } from "@/lib/wifi-ap";
import { nameAccessPoint, wifiErrorText } from "@/lib/wifi-api";

/**
 * The field that names an access point for the whole home. The diagram on the Wi-Fi networks page
 * opens it (access-points-over-time.tsx). It saves by itself, then says what was stored.
 */
export function RenameForm({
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
