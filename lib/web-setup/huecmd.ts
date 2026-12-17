import {
  parseHuestaLine,
  type Huesta,
} from "@/lib/web-setup/devices";
import { BytePort } from "@/lib/web-setup/serial";

export type HueLog = (line: string) => void;

/** Drops whatever is buffered and not read yet. */
export function discard(port: BytePort) {
  const pending = port.peek().length;
  if (pending) port.consume(pending);
}

export const PORT_LOST = "Serial port lost. Connect the board again.";

// How long stale lines (a late answer to an earlier attempt) are read and dropped before a write.
const DRAIN_MS = 150;

/** Drops buffered bytes and any line that arrives in the next moment: none answers what comes next. */
export async function drainLines(port: BytePort): Promise<void> {
  discard(port);
  const deadline = Date.now() + DRAIN_MS;
  while (!port.dead) {
    const remain = deadline - Date.now();
    if (remain <= 0) break;
    if ((await port.readLine(remain)) == null) break;
  }
}

/**
 * First line that starts with HUE. Other bytes are ignored until the deadline. It logs nothing:
 * a line read here may be any `HUE*` line, including a future `HUENET` echo. A reader that wants
 * a line in the log calls `logReply` for the one it accepted.
 */
export async function nextHueLine(port: BytePort, timeoutMs: number): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const remain = deadline - Date.now();
    if (remain <= 0) break;
    const line = await port.readLine(Math.min(1500, remain));
    if (line == null) {
      if (port.dead) return null;
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed.startsWith("HUE")) continue;
    return trimmed;
  }
  return null;
}

/** Logs a reply a reader accepted as the answer to its own command. */
export function logReply(onLog: HueLog | undefined, reply: string) {
  onLog?.(`RX ${reply.slice(0, 300)}`);
}

export async function hueGet(
  port: BytePort,
  timeoutMs = 6000,
  onLog?: HueLog,
): Promise<Huesta | null> {
  discard(port);
  onLog?.("TX HUEGET");
  await port.writeLine("HUEGET");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const line = await nextHueLine(port, deadline - Date.now());
    if (line == null) return null;
    if (line.startsWith("HUEERR")) {
      logReply(onLog, line);
      return null;
    }
    if (line.startsWith("HUESTA")) {
      logReply(onLog, line);
      return parseHuestaLine(line);
    }
  }
  return null;
}

/**
 * Improv can answer while the board is still inside a Hue request and not
 * reading USB. Keep asking until the stored-card line shows up.
 */
export async function hueGetSettled(
  port: BytePort,
  onLog?: HueLog,
  extraMs = 20000,
): Promise<Huesta | null> {
  const first = await hueGet(port, 6000, onLog);
  if (first || port.dead) return first;
  const deadline = Date.now() + extraMs;
  while (Date.now() < deadline) {
    if (port.dead) return null;
    const remain = deadline - Date.now();
    const card = await hueGet(port, Math.min(6000, remain), onLog);
    if (card) return card;
  }
  return null;
}

/**
 * The answer to the command just sent: `ok` or a `HUEERR` line. Callers drain pending lines
 * before the write, so a stale `HUEERR` is not this command's answer. Other HUE lines (a late
 * answer to an earlier command, such as `HUEOK url`) are skipped. Null when nothing came in time.
 */
async function answerLine(
  port: BytePort,
  ok: string,
  timeoutMs: number,
  onLog?: HueLog,
): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const line = await nextHueLine(port, deadline - Date.now());
    if (line == null) return null;
    if (line === ok || line.startsWith("HUEERR")) {
      logReply(onLog, line);
      return line;
    }
  }
  return null;
}

/** Immediate ack only. The board's 90s button wait is not held open here. */
export async function huePair(
  port: BytePort,
  onLog?: HueLog,
): Promise<"ok" | "no-wifi"> {
  await drainLines(port);
  if (port.dead) throw new Error(PORT_LOST);
  onLog?.("TX HUEPAIR");
  await port.writeLine("HUEPAIR");
  const line = await answerLine(port, "HUEOK pair", 8000, onLog);
  if (line === "HUEOK pair") return "ok";
  if (line != null && line.startsWith("HUEERR") && line.includes("no-wifi")) {
    return "no-wifi";
  }
  if (!line) throw new Error("Timed out waiting for HUEPAIR");
  throw new Error(line);
}

export async function hueClear(port: BytePort, onLog?: HueLog): Promise<void> {
  await drainLines(port);
  if (port.dead) throw new Error(PORT_LOST);
  onLog?.("TX HUECLR");
  await port.writeLine("HUECLR");
  const line = await answerLine(port, "HUEOK clear", 8000, onLog);
  if (line === "HUEOK clear") return;
  if (!line) throw new Error("Timed out waiting for HUEOK clear");
  // Simple ≥ 0.9.0 and Round ≥ 0.11.0: an NVS erase failed, so part of the data may be left.
  if (line === "HUEERR nvs") throw new Error(CLEAR_NVS_FAILED);
  throw new Error(line);
}

/** What Setup shows when `HUECLR` answers `HUEERR nvs` (docs/usb-protocol.md). */
export const CLEAR_NVS_FAILED =
  "The board could not erase all of its saved data, so some of it may still be there. Run Erase settings again.";

/**
 * Asks the Simple to restart into its ROM download mode (docs/usb-protocol.md, `HUEBOOT`).
 * Firmware before Simple 0.2.11 answers HUEERR unknown; the caller then asks for BOOT+RESET.
 */
export async function hueBoot(
  port: BytePort,
  onLog?: HueLog,
): Promise<"ok" | "unknown" | "timeout"> {
  discard(port);
  onLog?.("TX HUEBOOT");
  await port.writeLine("HUEBOOT");
  const line = await nextHueLine(port, 1500);
  if (line === "HUEOK boot") {
    logReply(onLog, line);
    return "ok";
  }
  if (!line) return "timeout";
  onLog?.("RX unexpected answer to HUEBOOT");
  return "unknown";
}
