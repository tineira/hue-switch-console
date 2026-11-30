import { normalizeOrigin } from "@/lib/console-url";
import type { Huesta } from "@/lib/web-setup/devices";
import { drainLines, PORT_LOST } from "@/lib/web-setup/huecmd";
import { BytePort } from "@/lib/web-setup/serial";

const HUEOK_MS = 8000;

export { PORT_LOST };

/** No `HUEOK <kind>` within the wait. The board may still have saved the value. */
export class HueOkTimeoutError extends Error {
  constructor(readonly kind: "token" | "url") {
    super(`Timed out waiting for HUEOK ${kind}`);
    this.name = "HueOkTimeoutError";
  }
}

/**
 * After `HUESET url` timed out (and `HUEOK token` came back), a fresh `HUEGET` that shows
 * exactly the console origin Setup wrote (scheme, host and port, no path) and `token=1` means the
 * board saved both and its answer was late or lost. A token timeout never counts: `token=1`
 * cannot tell the new key from an old one.
 */
export function lateUrlConfirmed(
  timedOut: "token" | "url",
  card: Pick<Huesta, "url" | "token"> | null,
  target: string,
): boolean {
  if (timedOut !== "url" || !card || !card.token) return false;
  const stored = card.url.trim();
  const origin = normalizeOrigin(stored);
  if (!origin || origin !== normalizeOrigin(target)) return false;
  const url = new URL(stored);
  return url.pathname === "/" && !url.search && !url.hash && !url.username && !url.password;
}

async function expectHueOk(port: BytePort, kind: "token" | "url"): Promise<void> {
  const deadline = Date.now() + HUEOK_MS;
  while (Date.now() < deadline) {
    if (port.dead) throw new Error(PORT_LOST);
    const line = await port.readLine(Math.min(2000, deadline - Date.now()));
    if (line == null) continue;
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed === `HUEOK ${kind}`) return;
    if (trimmed.startsWith("HUEERR")) {
      throw new Error(trimmed);
    }
  }
  throw new HueOkTimeoutError(kind);
}

export async function writeConsoleNvs(
  port: BytePort,
  token: string,
  url: string,
): Promise<void> {
  await drainLines(port);
  if (port.dead) throw new Error(PORT_LOST);
  await port.writeLine(`HUESET token ${token}`);
  await expectHueOk(port, "token");
  await drainLines(port);
  await port.writeLine(`HUESET url ${url}`);
  await expectHueOk(port, "url");
}

export async function mintUsbDeviceToken(name: string): Promise<string> {
  const res = await fetch("/api/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const body = (await res.json()) as { token?: string; error?: string; details?: string };
  if (!res.ok || !body.token) {
    throw new Error(body.details ?? body.error ?? "Could not create a device key");
  }
  return body.token;
}
