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
  // The console has no pin route (TIN-1525 not deployed here): Setup carries on as before.
  | { kind: "unavailable" }
  | { kind: "failed"; message: string };

/**
 * `PUT /api/switches/{mac}/wifi-key` with the key the board gave over USB (`HUEPUB`). Works
 * before the switch row exists. `link: true` is sent only by Link to console, the one Setup step
 * that may unblock a Blocked switch (design invariant 3); Detect and Erase settings pin without it.
 * Pinned only when the console answers `{ status: "confirmed" }`.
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
    if (res.status === 404 || res.status === 405) return { kind: "unavailable" };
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

/** The SSIDs a home already uses, one per role (the one most of its switches hold). */
export type HomeNetworks = {
  bridgeid: string;
  primary: string | null;
  secondary: string | null;
  backup: string | null;
};

function mostUsedSsid(role: unknown): string | null {
  if (!role || typeof role !== "object") return null;
  const current = (role as { current?: unknown }).current;
  if (!Array.isArray(current)) return null;
  let best: { ssid: string; switches: number } | null = null;
  for (const item of current) {
    if (!item || typeof item !== "object") continue;
    const { ssid, switches } = item as { ssid?: unknown; switches?: unknown };
    if (typeof ssid !== "string" || !ssid) continue;
    const count = typeof switches === "number" ? switches : 0;
    if (!best || count > best.switches) best = { ssid, switches: count };
  }
  return best?.ssid ?? null;
}

/** Reads `GET /api/bridges/{bridgeid}/networks`. Null when the body isn't that shape. */
export function homeFromBody(body: unknown): HomeNetworks | null {
  if (!body || typeof body !== "object") return null;
  const { bridgeid, roles } = body as { bridgeid?: unknown; roles?: unknown };
  if (typeof bridgeid !== "string" || !roles || typeof roles !== "object") return null;
  const r = roles as Record<string, unknown>;
  return {
    bridgeid,
    primary: mostUsedSsid(r.primary),
    secondary: mostUsedSsid(r.secondary),
    backup: mostUsedSsid(r.backup),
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
