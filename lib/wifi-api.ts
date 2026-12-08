// Client for the home Wi-Fi Human API (docs/device-api.md § "Human API for a Bridge's networks").
// Every request the Wi-Fi pages send is built here, so tests/wifi-requests.test.ts can check that
// no password leaves the browser outside `sealed`. The types are this client's own reading of the
// docs; once the console core (TIN-1525) is merged, switch to its exported types where they exist.

import { SealError, sealPassword, type WifiRole } from "@/lib/wifi-seal";

export type { WifiRole } from "@/lib/wifi-seal";

export type KeyStatus = "none" | "pending" | "trusted" | "confirmed";
export type KeyConflict = null | "key" | "firmware";

export type NetworkItem = {
  id: string;
  role: WifiRole;
  next: boolean;
  ssid: string;
  /** In `switches[].networks`: whether the switch applied a list that carried it. */
  delivered?: boolean;
};

export type ReenterItem = { id: string; role: WifiRole; ssid: string };

export type HomeSwitch = {
  mac: string;
  label: string | null;
  product: "round" | "simple" | string;
  firmware: string | null;
  wifi_capable: boolean;
  key: KeyStatus;
  /** Only when `key` is `confirmed` or `trusted` and `conflict` is null: the key to seal to. */
  wifi_pk?: string | null;
  /** The held key's fingerprint (`3f9a 0c21 77be 5d04`), or null. */
  fingerprint?: string | null;
  /** The pending (unconfirmed or different) key's fingerprint, or null. */
  pending_fingerprint?: string | null;
  conflict: KeyConflict;
  blocked: boolean;
  net_in_use: NetworkItem | null;
  net_in_use_since: string | null;
  networks: NetworkItem[];
  reenter: ReenterItem[];
};

export type RoleNext = {
  id: string;
  ssid: string;
  sealed_for: number;
  received: number;
  moved: number;
  can_cancel: boolean;
  not_moved: string[];
};

export type RoleState = {
  current: { ssid: string; switches: number }[];
  next: RoleNext | null;
};

export type HomeNetworks = {
  bridgeid: string;
  roles: Record<WifiRole, RoleState>;
  switches: HomeSwitch[];
};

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
      return "A switch is on this network right now, so it can't be removed yet.";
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
