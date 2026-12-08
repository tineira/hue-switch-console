// The Wi-Fi forms' submissions: check, seal one copy per switch in this browser, send. The page
// calls these and nothing else that carries a password, so tests/wifi-requests.test.ts covers
// every body it can build.

import {
  addSeals,
  createNetwork,
  replaceBackup,
  sealForSwitches,
  type HomeSwitch,
  type SealTarget,
  type WifiResult,
  type WifiRole,
  type WriteResult,
} from "@/lib/wifi-api";
import { sealTargets } from "@/lib/wifi-home";
import { passwordProblem, ssidProblem, utf8Length } from "@/lib/wifi-seal";

/** A Wi-Fi (WPA2/WPA3 personal) password: 8 to 63 characters, or 64 hex digits; at most 64 bytes. */
export const MIN_PASSWORD_BYTES = 8;

export function formPasswordProblem(password: string): string | null {
  if (password === "") return "Type the password.";
  if (utf8Length(password) < MIN_PASSWORD_BYTES) return "A Wi-Fi password has at least 8 characters.";
  return passwordProblem(password);
}

export type NetworkForm =
  /** Add a role the home has none of. */
  | { kind: "add"; role: WifiRole }
  /** Prepare a password (and maybe SSID) change of the primary or secondary. */
  | { kind: "change"; role: "primary" | "secondary" }
  /** Replace the backup. */
  | { kind: "replace"; role: "backup" };

export type SubmitOutcome =
  | { ok: true; sealedFor: number; skipped: string[] }
  | { ok: false; problem: string }
  | { ok: false; failed: WifiResult<WriteResult> & { ok: false } }
  /** The form changed or closed while sealing: nothing was sent. */
  | { ok: false; stale: true };

/** Whether the form that started a submit is still the one on screen (an epoch check). */
export type StillCurrent = () => boolean;

function checkInputs(ssid: string, password: string): string | null {
  return ssidProblem(ssid) ?? formPasswordProblem(password);
}

/**
 * Seals the password for every switch on the Bridge that has a usable key, then sends the SSID
 * and the sealed copies. `ssid` is sent exactly as sealed. Returns before sealing when the input
 * is wrong or no switch can take it.
 */
export async function submitNetwork(
  bridgeid: string,
  form: NetworkForm,
  ssid: string,
  password: string,
  switches: HomeSwitch[],
  isCurrent: StillCurrent = () => true,
  subtle?: SubtleCrypto,
): Promise<SubmitOutcome> {
  const problem = checkInputs(ssid, password);
  if (problem) return { ok: false, problem };
  const { targets } = sealTargets(switches);
  if (targets.length === 0) return { ok: false, problem: "No switch on this Bridge can receive it yet." };
  const seals = await sealForSwitches(targets, form.role, ssid, password, subtle);
  if (!isCurrent()) return { ok: false, stale: true };
  const result =
    form.kind === "replace" ? await replaceBackup(bridgeid, ssid, seals) : await createNetwork(bridgeid, form.role, ssid, seals);
  if (!result.ok) return { ok: false, failed: result };
  return { ok: true, sealedFor: targets.length, skipped: result.data.skipped ?? [] };
}

/**
 * "Re-enter the password" for one item (`id`, with its own role and SSID), sealed for the
 * switches given that have a usable key.
 */
export async function submitReenter(
  bridgeid: string,
  item: { id: string; role: WifiRole; ssid: string },
  password: string,
  switches: HomeSwitch[],
  isCurrent: StillCurrent = () => true,
  subtle?: SubtleCrypto,
): Promise<SubmitOutcome> {
  const problem = formPasswordProblem(password);
  if (problem) return { ok: false, problem };
  const targets: SealTarget[] = sealTargets(switches).targets;
  if (targets.length === 0) return { ok: false, problem: "None of these switches can receive it yet." };
  const seals = await sealForSwitches(targets, item.role, item.ssid, password, subtle);
  if (!isCurrent()) return { ok: false, stale: true };
  const result = await addSeals(bridgeid, item.id, seals);
  if (!result.ok) return { ok: false, failed: result };
  return { ok: true, sealedFor: targets.length, skipped: result.data.skipped ?? [] };
}
