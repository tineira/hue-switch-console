// Setup's calls to the console for home Wi-Fi (docs/device-api.md, § Home Wi-Fi networks,
// "Human API for a Bridge's networks"). Session cookie only. No password is ever sent here:
// passwords set in Setup go to the switch over USB and nowhere else.
//
// Client types are Setup's own, written from TIN-1525's docs; once TIN-1525 merges, switch to its
// exported types where they exist.

/**
 * The Wi-Fi networks page of a home (TIN-1527). Assumed route: the page lives under Switches,
 * keyed by the Bridge id. Change it here if TIN-1527 names it differently.
 */
export function homeNetworksHref(bridgeid: string): string {
  return `/switches/networks/${encodeURIComponent(bridgeid)}`;
}

export type PinResult =
  | { kind: "pinned" }
  | { kind: "failed"; message: string };

/**
 * `PUT /api/switches/{mac}/wifi-key` with the key the board gave over USB (`HUEPUB`). Works
 * before the switch row exists. `link: true` is sent only by Link to console, the one Setup step
 * that may unblock a Blocked switch (design invariant 3); Detect and Erase settings pin without it.
 * Pinned only when the console answers `{ status: "confirmed" }`; any other answer, a missing
 * route included, is a failure (TIN-1783).
 */
export async function pinWifiKey(
  mac: string,
  wifiPk: string,
  options: { link?: boolean } = {},
): Promise<PinResult> {
  try {
    const res = await fetch(`/api/switches/${encodeURIComponent(mac)}/wifi-key`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(options.link ? { wifi_pk: wifiPk, link: true } : { wifi_pk: wifiPk }),
      cache: "no-store",
    });
    if (res.ok) {
      let status: unknown = null;
      try {
        status = ((await res.json()) as { status?: unknown }).status;
      } catch {
        status = null;
      }
      if (status === "confirmed") return { kind: "pinned" };
      return { kind: "failed", message: "The console did not confirm this switch's Wi-Fi key." };
    }
    let code: string | null = null;
    try {
      const body = (await res.json()) as { error?: unknown; details?: unknown };
      code =
        typeof body.details === "string"
          ? body.details
          : typeof body.error === "string"
            ? body.error
            : null;
    } catch {
      code = null;
    }
    return {
      kind: "failed",
      message: `The console did not record this switch's Wi-Fi key (${code ?? `HTTP ${res.status}`}).`,
    };
  } catch {
    return { kind: "failed", message: "The console could not be reached to record this switch's Wi-Fi key." };
  }
}

/** What Link to console just read of the board's Wi-Fi key; the parts that decide the link. */
type LinkKey =
  | { kind: "unsupported" | "silent" }
  | { kind: "failed"; message: string }
  | { kind: "key"; pin: "pinning" | "pinned" | { failed: string } };

/**
 * Why Link to console must stop before it makes a device key, or null to go on (TIN-1783).
 * `hasKeys`: since it was connected, this board showed that its firmware has Wi-Fi keys, so another try
 * that goes unanswered does not get past the stop. Such a board must have its key confirmed now:
 * without that, a switch the console blocked stays blocked while Setup says it is linked. So must
 * one that answers that it can't give its key: only firmware that has keys answers that. A board
 * that never gave a key and stays silent, or does not know the question (older firmware), links
 * as before. `now` is null when the board was disconnected or changed meanwhile.
 */
export function linkStopReason(hasKeys: boolean, now: LinkKey | null): string | null {
  if (now === null) return "The board was disconnected, so it was not linked. Connect it and try again.";
  const needed = "Linking needs it: a switch the console blocked stays blocked without it. Try again.";
  if (now.kind === "failed") return `${now.message} ${needed}`;
  if (now.kind === "key") {
    if (now.pin === "pinned") return null;
    const why =
      typeof now.pin === "object" ? now.pin.failed : "The console did not confirm this switch's Wi-Fi key.";
    return `${why} ${needed}`;
  }
  return hasKeys ? "The board did not give its Wi-Fi key again, so it was not linked. Try again." : null;
}

/**
 * The SSIDs a home already uses, one per role: names the console itself set (a console item, not
 * a board's own `u` row), the one most switches hold. A name only boards reported (set over USB,
 * sent in `wifi_list`) is null: a stolen device key could choose it, so Setup never fills it in
 * or tags a network with it (TIN-1533 #5).
 */
export type HomeNetworks = {
  bridgeid: string;
  primary: string | null;
  secondary: string | null;
  backup: string | null;
};

/** The console-named SSID of `role` that most switches hold as current, or null. */
function consoleSsid(switches: unknown[], role: "primary" | "secondary" | "backup"): string | null {
  const counts = new Map<string, number>();
  for (const sw of switches) {
    if (!sw || typeof sw !== "object") continue;
    const networks = (sw as { networks?: unknown }).networks;
    if (!Array.isArray(networks)) continue;
    const held = new Set<string>();
    for (const row of networks) {
      if (!row || typeof row !== "object") continue;
      const { id, role: rowRole, next, ssid } = row as { id?: unknown; role?: unknown; next?: unknown; ssid?: unknown };
      if (rowRole !== role || next !== false) continue;
      if (typeof id !== "string" || !id || id.startsWith("u")) continue;
      if (typeof ssid !== "string" || !ssid) continue;
      held.add(ssid);
    }
    for (const ssid of held) counts.set(ssid, (counts.get(ssid) ?? 0) + 1);
  }
  let best: { ssid: string; switches: number } | null = null;
  for (const [ssid, switches] of counts) if (!best || switches > best.switches) best = { ssid, switches };
  return best?.ssid ?? null;
}

/** Reads `GET /api/bridges/{bridgeid}/networks`. Null when the body isn't that shape. */
export function homeFromBody(body: unknown): HomeNetworks | null {
  if (!body || typeof body !== "object") return null;
  const { bridgeid, roles, switches } = body as { bridgeid?: unknown; roles?: unknown; switches?: unknown };
  if (typeof bridgeid !== "string" || !roles || typeof roles !== "object") return null;
  const list = Array.isArray(switches) ? switches : [];
  return {
    bridgeid,
    primary: consoleSsid(list, "primary"),
    secondary: consoleSsid(list, "secondary"),
    backup: consoleSsid(list, "backup"),
  };
}

/**
 * Which of the account's Bridges is this board's home: the one the board is paired with
 * (`HUESTA bid`, compared without case). Only a board paired with no Bridge yet falls back to the
 * account's only Bridge. Null otherwise (a board paired with a Bridge the account doesn't have).
 */
export function pickHomeBridge(bridgeids: string[], bid: string): string | null {
  const wanted = bid.trim().toLowerCase();
  if (wanted) return bridgeids.find((id) => id.toLowerCase() === wanted) ?? null;
  return bridgeids.length === 1 ? bridgeids[0] : null;
}

/** The home's networks for this board, or null when there is no home to read (or no route yet). */
export async function loadHomeNetworks(bid: string): Promise<HomeNetworks | null> {
  try {
    const list = await fetch("/api/bridges", { cache: "no-store" });
    if (!list.ok) return null;
    const { bridges } = (await list.json()) as { bridges?: unknown };
    const ids = Array.isArray(bridges)
      ? bridges
          .map((b) => (b && typeof b === "object" ? (b as { bridgeid?: unknown }).bridgeid : null))
          .filter((id): id is string => typeof id === "string")
      : [];
    const bridgeid = pickHomeBridge(ids, bid);
    if (!bridgeid) return null;
    const res = await fetch(`/api/bridges/${encodeURIComponent(bridgeid)}/networks`, {
      cache: "no-store",
    });
    if (!res.ok) return null;
    return homeFromBody(await res.json());
  } catch {
    return null;
  }
}
