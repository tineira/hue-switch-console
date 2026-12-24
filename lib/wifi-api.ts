// Client for the home Wi-Fi Human API (docs/device-api.md § "Human API for a Bridge's networks").
// Every request the Wi-Fi pages send is built here, so tests/wifi-requests.test.ts can check that
// no password leaves the browser outside `sealed`.
//
// The shapes are the console core's own (lib/wifi.ts, TIN-1525), imported as types only:
// lib/wifi.ts uses node:crypto, so this browser code must not import its values.

import type { ConflictKind, RoleView, WifiItem, WifiRole, homeView } from "@/lib/wifi";
import type { ReportRange, SwitchReports } from "@/lib/switch-reports";
import type { ApHistory } from "@/lib/wifi-history";
import { SealError, sealPassword } from "@/lib/wifi-seal";

export type { KeyStatus, WifiRole } from "@/lib/wifi";

export type KeyConflict = ConflictKind | null;

/** The body of `GET …/networks` (and of `sync` and every write), as the server builds it. */
export type HomeNetworks = ReturnType<typeof homeView>;
export type HomeSwitch = HomeNetworks["switches"][number];
/** An item in `switches[].networks`; `delivered` says the switch applied a list that carried it. */
export type NetworkItem = WifiItem & { delivered?: boolean };
export type ReenterItem = HomeSwitch["reenter"][number];
export type RoleState = RoleView;
export type RoleNext = NonNullable<RoleView["next"]>;

/** `{ "<mac>": { wifi_pk, sealed } }`: one sealed copy per switch, with the key it was sealed to. */
export type Seals = Record<string, { wifi_pk: string; sealed: string }>;

export type WifiResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; error: string; body: Record<string, unknown> };

/** Turns a failure into a line for the page. Never includes request data. */
export function wifiErrorText(result: { status: number; error: string }, fallback: string): string {
  switch (result.error) {
    case "change_pending":
      return "A change is already prepared for this network. Cancel or finish it first.";
    case "use_replace":
      return "This home already has a backup network: replace it instead.";
    case "use_change":
      return "Prepare a password change for this network instead.";
    case "change_in_use":
      return "A switch already moved to the new password, so the change can't be cancelled. Finish it instead.";
    case "no_change":
      return "There is no prepared change for this network anymore.";
    case "primary_required":
      return "Every switch needs a primary network: it can't be removed.";
    case "network_in_use":
      return "A switch is on this network right now, so it can't be removed or replaced yet.";
    case "key_changed":
      return "A switch's Wi-Fi key changed while you typed. The list below is up to date: send again.";
    case "invalid_sealed":
      return "The sealed password didn't look right. Send again.";
    case "validation_error":
      return "Check the network name: 1 to 32 bytes.";
    case "nothing_to_block":
      return "This switch has no unusual key to block anymore.";
    case "not_dismissable":
      return "This alert can't be dismissed: confirm the key with Setup or block the switch.";
    case "invalid_origin":
      // The console refused a write that didn't come from its own page (lane 1's Origin check):
      // usually a page left open across a deploy or a browser that strips the headers.
      return `${fallback}: the console didn't accept it from this page. Reload the page.`;
    case "busy":
      return `${fallback}: the console is busy with this switch. Try again in a moment.`;
    case "not_found":
      return "This Bridge or switch is not in your account.";
    case "network_error":
      return `${fallback}: the console didn't answer.`;
    default:
      return result.status >= 500 ? `${fallback}: the console had a problem.` : fallback;
  }
}

function bridgePath(bridgeid: string, rest = ""): string {
  return `/api/bridges/${encodeURIComponent(bridgeid)}/networks${rest}`;
}

function switchPath(mac: string, rest: string): string {
  return `/api/switches/${encodeURIComponent(mac)}${rest}`;
}

/** The only place these pages call `fetch`. Bodies are JSON; nothing goes in the URL but ids. */
async function call<T>(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<WifiResult<T>> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      cache: "no-store",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return { ok: false, status: 0, error: "network_error", body: {} };
  }
  const parsed = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    return { ok: false, status: res.status, error: typeof parsed.error === "string" ? parsed.error : "error", body: parsed };
  }
  return { ok: true, data: parsed as T };
}

export function getHomeNetworks(bridgeid: string) {
  return call<HomeNetworks>("GET", bridgePath(bridgeid));
}

/** While the networks page is visible: every switch on the Bridge polls fast; returns the same body as GET. */
export function syncHomeNetworks(bridgeid: string) {
  return call<HomeNetworks>("POST", bridgePath(bridgeid, "/sync"));
}

export type WriteResult = { skipped?: string[] } & Record<string, unknown>;

/** Adds a role the home has none of, or prepares a change (`next`) of the primary or secondary. */
export function createNetwork(bridgeid: string, role: WifiRole, ssid: string, seals: Seals) {
  return call<WriteResult>("POST", bridgePath(bridgeid), { role, ssid, seals });
}

export function replaceBackup(bridgeid: string, ssid: string, seals: Seals) {
  return call<WriteResult>("PUT", bridgePath(bridgeid, "/backup"), { ssid, seals });
}

/** "Re-enter the password", or a switch whose key became usable later. */
export function addSeals(bridgeid: string, id: string, seals: Seals) {
  return call<WriteResult>("PUT", bridgePath(bridgeid, `/${encodeURIComponent(id)}/seals`), { seals });
}

export function cancelChange(bridgeid: string, role: WifiRole) {
  return call<Record<string, unknown>>("DELETE", bridgePath(bridgeid, `/${role}/next`));
}

export function finishChange(bridgeid: string, role: WifiRole) {
  return call<{ promoted: string[]; not_moved: string[] }>("POST", bridgePath(bridgeid, `/${role}/finish`));
}

export function removeNetwork(bridgeid: string, role: WifiRole) {
  return call<Record<string, unknown>>("DELETE", bridgePath(bridgeid, `/${role}`));
}

export function blockSwitch(mac: string) {
  return call<{ blocked: boolean; revoked_key_ids: string[]; switches: { mac: string; label: string | null }[] }>(
    "POST",
    switchPath(mac, "/block"),
  );
}

export function dismissKeyAlert(mac: string) {
  return call<Record<string, unknown>>("POST", switchPath(mac, "/wifi-key/dismiss"));
}

/** 30 days of hourly access points, signal and transmit power of every switch of the home. */
export function getAccessPointHistory(bridgeid: string) {
  return call<ApHistory>("GET", bridgePath(bridgeid, "/access-points"));
}

/** One switch's check-ins over a time range. */
export function getSwitchReports(mac: string, range: ReportRange) {
  const query = new URLSearchParams({ hours: String(range.hours), ...(range.end ? { end: range.end } : {}) });
  return call<SwitchReports>("GET", switchPath(mac, `/reports?${query}`));
}

/** Names an access point for the whole home; an empty name clears it. */
export function nameAccessPoint(bridgeid: string, ap: string, name: string) {
  return call<{ ap: string; name: string | null }>("PUT", bridgePath(bridgeid, `/access-points/${encodeURIComponent(ap)}`), { name });
}

/** A switch that gets a sealed copy: it has a key the API vouches for. */
export type SealTarget = { mac: string; wifi_pk: string };

/**
 * One sealed copy per switch. Every copy is sealed with this exact role and SSID (the AAD), and
 * the request must carry the same SSID string. The password is only read here, never stored.
 * A switch whose key can't be sealed to (`SealError`: a malformed or low-order key) is left out
 * and listed in `unusable`; any other failure throws.
 */
export async function sealForSwitches(
  targets: SealTarget[],
  role: WifiRole,
  ssid: string,
  password: string,
  subtle: SubtleCrypto,
): Promise<{ seals: Seals; unusable: string[] }> {
  const seals: Seals = {};
  const unusable: string[] = [];
  for (const target of targets) {
    try {
      seals[target.mac] = {
        wifi_pk: target.wifi_pk,
        sealed: await sealPassword({ wifiPk: target.wifi_pk, mac: target.mac, role, ssid, password }, subtle),
      };
    } catch (err) {
      if (!(err instanceof SealError)) throw err;
      unusable.push(target.mac);
    }
  }
  return { seals, unusable };
}
