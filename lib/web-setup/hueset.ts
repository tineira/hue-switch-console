import { consoleMove } from "@/lib/console-url";
import type { Huesta } from "@/lib/web-setup/devices";
import { BytePort } from "@/lib/web-setup/serial";

/** No `HUEOK <kind>` within the wait. The board may still have saved the value. */
export class HueOkTimeoutError extends Error {
  constructor(readonly kind: "token" | "url") {
    super(`Timed out waiting for HUEOK ${kind}`);
    this.name = "HueOkTimeoutError";
  }
}

/**
 * After `HUESET url` timed out (and `HUEOK token` came back), a fresh `HUEGET` that shows the
 * target console and `token=1` means the board saved both and its answer was late or lost.
 * A token timeout never counts: `token=1` cannot tell the new key from an old one.
 */
export function lateUrlConfirmed(
  timedOut: "token" | "url",
  card: Pick<Huesta, "url" | "token"> | null,
  target: string,
): boolean {
  if (timedOut !== "url" || !card || !card.token) return false;
  return consoleMove(card.url, target).kind === "same";
}

async function expectHueOk(port: BytePort, kind: "token" | "url"): Promise<void> {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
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
  await port.writeLine(`HUESET token ${token}`);
  await expectHueOk(port, "token");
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
