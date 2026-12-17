// The body of Setup's "Save to the switch" for the secondary and backup networks: the `HUENET`
// lines in order on one session, and what the page shows about them. React state is reached only
// through `ui`, so tests can drive a session swap mid-save (TIN-1552 #3).

import { PORT_LOST } from "@/lib/web-setup/huecmd";
import type { NetRole, NetSend } from "@/lib/web-setup/huenet";

export type SaveUi = {
  setStatus: (text: string | null) => void;
  setError: (text: string | null) => void;
  setBusy: (busy: boolean) => void;
  setBackupSaved: (saved: boolean) => void;
};

/**
 * Writes each line with `send`, stopping at the first failure. `owns`: the session that started
 * the save is still the page's session (identity only); `live`: it is, and its port is open.
 * Only the owning session clears `busy` and shows an error: after a swap, Detect (or Disconnect)
 * on the new session owns them. A port that died mid-save is still this session, so it does clear
 * `busy`. The caller set `busy` before calling.
 */
export async function saveNetworkLines(input: {
  items: NetSend[];
  send: (role: NetRole, line: string) => Promise<void>;
  owns: () => boolean;
  live: () => boolean;
  ui: SaveUi;
  errorText: (err: unknown) => string;
}): Promise<{ sent: true }> {
  const { items, send, owns, live, ui, errorText } = input;
  const done: string[] = [];
  try {
    for (const { role, line, removes } of items) {
      if (!live()) throw new Error(PORT_LOST);
      ui.setStatus(removes ? `Removing the ${role} network…` : `Saving the ${role} network…`);
      await send(role, line);
      if (!live()) return { sent: true };
      done.push(removes ? `The ${role} network was removed.` : `The ${role} network is stored.`);
      if (role === "backup") ui.setBackupSaved(!removes);
    }
    ui.setStatus(done.join(" "));
  } catch (err) {
    if (owns()) {
      ui.setError(errorText(err));
      ui.setStatus(done.length ? done.join(" ") : null);
    }
  } finally {
    if (owns()) ui.setBusy(false);
  }
  return { sent: true };
}
