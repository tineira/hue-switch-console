// Restarting a switch from Switches (contract #125): the line under its name while the restart
// waits or was just done, and the question before asking for it. It reads the page's shared clock
// (`nowMs`), so server render and hydration agree.

import { restartLine } from "@/lib/restart";

export function RestartLine({
  requestedAt,
  restartedAt,
  checkInUntil,
  nowMs,
  busy,
  cancelling,
  onCancel,
}: {
  requestedAt: string | null;
  restartedAt: string | null;
  /** "in about 18 min" while the next check-in is ahead, else null. */
  checkInUntil: string | null;
  nowMs: number;
  /** Another request of the page is running. */
  busy: boolean;
  /** That request is this one's Cancel. */
  cancelling: boolean;
  onCancel: () => void;
}) {
  const line = restartLine({ requestedAt, restartedAt, checkInUntil, nowMs });
  if (!line) return null;
  return (
    <p role="status" className={`text-sm ${line.state === "done" ? "text-ok" : "text-muted"}`}>
      {line.text}
      {line.state === "waiting" ? (
        <>
          {" "}
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="font-medium underline underline-offset-2 disabled:opacity-50"
          >
            {cancelling ? "Cancelling…" : "Cancel restart"}
          </button>
        </>
      ) : null}
    </p>
  );
}

export function RestartConfirm({
  name,
  checkInUntil,
  busy,
  onCancel,
  onConfirm,
}: {
  name: string;
  checkInUntil: string | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-background px-3.5 py-3">
      <p className="min-w-56 flex-1 text-sm">
        <span className="font-medium">{`Restart ${name}?`}</span>{" "}
        {`It restarts at its next check-in, ${checkInUntil ?? "up to an hour away when nobody uses it"}, ` +
          "and doesn't respond for a few seconds. Its settings, Wi-Fi and Hue pairing stay as they are."}
      </p>
      <button
        type="button"
        onClick={onCancel}
        disabled={busy}
        className="rounded-md border border-line bg-cream px-3 py-1.5 text-sm disabled:opacity-60"
      >
        Not now
      </button>
      <button
        type="button"
        onClick={onConfirm}
        disabled={busy}
        className="rounded-md bg-filament px-3 py-1.5 text-sm font-medium text-filament-ink disabled:opacity-60"
      >
        {busy ? "Asking…" : "Restart"}
      </button>
    </div>
  );
}
