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
import { browserSubtle, canSeal, passwordProblem, ssidProblem, utf8Length } from "@/lib/wifi-seal";

/** A Wi-Fi (WPA2/WPA3 personal) password: 8 to 63 characters, or 64 hex digits; at most 64 bytes. */
export const MIN_PASSWORD_BYTES = 8;

export const CANT_SEAL =
  "This browser can't seal passwords. Open the console over https in a current Chrome, Edge, Firefox or Safari.";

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
  /**
   * `unusable`: switches whose key can't be sealed to; they got nothing. `inUse`: switches the
   * seals route left out because the new row would drop the network they are on now (`in_use`).
   */
  | { ok: true; sealedFor: number; skipped: string[]; unusable: string[]; inUse: string[] }
  | { ok: false; problem: string }
  | { ok: false; failed: WifiResult<WriteResult> & { ok: false } }
  /** The form changed or closed while sealing: nothing was sent. */
  | { ok: false; stale: true };

/** Whether the form that started a submit is still the one on screen (an epoch check). */
export type StillCurrent = () => boolean;

/** The page's data for one Bridge: what the seals are computed from. */
export type HomeData = { bridgeid: string; switches: HomeSwitch[] };

const UNUSABLE_KEY = "its Wi-Fi key can't be used";

function unusableProblem(names: string[]): string {
  return `Nothing was sent: no switch could take it. ${names.join(", ")}: ${UNUSABLE_KEY}.`;
}

/** Bridge ids are hex: a difference in letter case is the same Bridge. */
export function sameBridge(a: string, b: string): boolean {
  return a.toUpperCase() === b.toUpperCase();
}

function nameOf(home: HomeData, mac: string): string {
  const item = home.switches.find((sw) => sw.mac === mac);
  return item?.label?.trim() || mac;
}

/**
 * Seals for each target, to the key it carries (the form's frozen key, never one read from a
 * later load), then calls `send` with the copies. Shared by both submits: browser support first,
 * a switch whose key can't be sealed to is left out and named, any other failure stops before
 * anything is sent. `home` only names switches and checks the Bridge.
 */
async function sealAndSend(
  bridgeid: string,
  home: HomeData,
  targets: SealTarget[],
  explicit: boolean,
  role: WifiRole,
  ssid: string,
  password: string,
  isCurrent: StillCurrent,
  subtle: SubtleCrypto | undefined,
  send: (seals: Awaited<ReturnType<typeof sealForSwitches>>["seals"]) => Promise<WifiResult<WriteResult>>,
): Promise<SubmitOutcome> {
  if (!sameBridge(home.bridgeid, bridgeid)) return { ok: false, problem: "This page's data is for another Bridge. Reload the page." };
  if (targets.length === 0) {
    return { ok: false, problem: explicit ? "None of these switches can receive it yet." : "No switch on this Bridge can receive it yet." };
  }
  const crypto = subtle ?? browserSubtle();
  if (!crypto || !(await canSeal(crypto))) return { ok: false, problem: CANT_SEAL };
  let sealed: Awaited<ReturnType<typeof sealForSwitches>>;
  try {
    sealed = await sealForSwitches(targets, role, ssid, password, crypto);
  } catch {
    return { ok: false, problem: "Couldn't seal the password in this browser. Nothing was sent." };
  }
  if (!isCurrent()) return { ok: false, stale: true };
  const unusable = sealed.unusable.map((mac) => nameOf(home, mac));
  if (Object.keys(sealed.seals).length === 0) return { ok: false, problem: unusableProblem(unusable) };
  const result = await send(sealed.seals);
  if (!result.ok) return { ok: false, failed: result };
  const inUse = Array.isArray(result.data.in_use) ? (result.data.in_use as unknown[]).filter((mac): mac is string => typeof mac === "string") : [];
  return { ok: true, sealedFor: Object.keys(sealed.seals).length, skipped: result.data.skipped ?? [], unusable, inUse };
}

/** `macs` names switches to look up in `home`; `SealTarget`s are sealed as they are (frozen keys). */
function resolveTargets(home: HomeData, chosen: SealTarget[] | string[] | null): SealTarget[] {
  if (chosen === null) return sealTargets(home.switches).targets;
  if (chosen.every((entry): entry is SealTarget => typeof entry !== "string")) return chosen;
  const macs = chosen as string[];
  return sealTargets(home.switches.filter((sw) => macs.includes(sw.mac))).targets;
}

/**
 * Seals the password for `targets` (default: every switch on the Bridge that has a usable key),
 * then sends the SSID and the sealed copies. `ssid` is sent exactly as sealed.
 */
export async function submitNetwork(
  bridgeid: string,
  form: NetworkForm,
  ssid: string,
  password: string,
  home: HomeData,
  isCurrent: StillCurrent = () => true,
  subtle?: SubtleCrypto,
  targets: SealTarget[] | null = null,
): Promise<SubmitOutcome> {
  const problem = ssidProblem(ssid) ?? formPasswordProblem(password);
  if (problem) return { ok: false, problem };
  return sealAndSend(bridgeid, home, resolveTargets(home, targets), targets !== null, form.role, ssid, password, isCurrent, subtle, (seals) =>
    form.kind === "replace" ? replaceBackup(bridgeid, ssid, seals) : createNetwork(bridgeid, form.role, ssid, seals),
  );
}

/**
 * "Re-enter the password" for one item (`id`, with its own role and SSID), sealed for `targets`:
 * frozen `SealTarget`s as they are, or switches named by mac that have a usable key.
 */
export async function submitReenter(
  bridgeid: string,
  item: { id: string; role: WifiRole; ssid: string },
  password: string,
  home: HomeData,
  targets: SealTarget[] | string[],
  isCurrent: StillCurrent = () => true,
  subtle?: SubtleCrypto,
): Promise<SubmitOutcome> {
  const problem = formPasswordProblem(password);
  if (problem) return { ok: false, problem };
  return sealAndSend(bridgeid, home, resolveTargets(home, targets), true, item.role, item.ssid, password, isCurrent, subtle, (seals) =>
    addSeals(bridgeid, item.id, seals),
  );
}

export const UNUSABLE_KEY_TEXT = UNUSABLE_KEY;
