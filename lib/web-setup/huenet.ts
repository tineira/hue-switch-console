// Setup's home Wi-Fi commands over USB (docs/usb-protocol.md, `HUEPUB` and `HUENET`).
//
// A `HUENET` line carries a Wi-Fi password. It never reaches a log, a status line or the console:
// the only thing that receives it is `port.writeLine`. Errors thrown here name the role and the
// firmware's reason, never the line or its values.

import { drainLines, logReply, nextHueLine, PORT_LOST, type HueLog } from "@/lib/web-setup/huecmd";
import type { BytePort } from "@/lib/web-setup/serial";

/** The firmware's USB line buffer: a longer line is refused with `HUEERR long`. */
export const HUE_LINE_MAX = 320;
export const SSID_MAX_BYTES = 32;
export const PASSWORD_MAX_BYTES = 64;

/** Roles `HUENET` sets. The primary stays on Improv, which tests the join. */
export type NetRole = "secondary" | "backup";

const ROLE_NAME: Record<NetRole, string> = { secondary: "secondary", backup: "backup" };

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function isUnreserved(byte: number): boolean {
  return (
    (byte >= 0x41 && byte <= 0x5a) || // A-Z
    (byte >= 0x61 && byte <= 0x7a) || // a-z
    (byte >= 0x30 && byte <= 0x39) || // 0-9
    byte === 0x2d || // -
    byte === 0x2e || // .
    byte === 0x5f || // _
    byte === 0x7e // ~
  );
}

/**
 * The `HUESTA` value encoding, used for `HUENET` too: UTF-8 bytes other than
 * `A–Z a–z 0–9 - . _ ~` become `%HH` with uppercase hex. The result is printable ASCII
 * without spaces, so a value can never split a field or end the line.
 */
export function encodeHueValue(value: string): string {
  let out = "";
  for (const byte of utf8(value)) {
    out += isUnreserved(byte)
      ? String.fromCharCode(byte)
      : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

export type HuenetField = "ssid" | "password";

export type HuenetLine =
  | { ok: true; line: string }
  | { ok: false; field: HuenetField; message: string };

/**
 * Builds `HUENET <role> <ssid> <password>` with percent-encoded values, or says which field
 * cannot be sent. Nothing is implicit: an empty password is refused unless `open` says the
 * person chose an open network, and an empty SSID is refused (removing a role is
 * `huenetRemovalLine`, its own explicit action). `max` is the firmware's line buffer; tests pass
 * a smaller one.
 */
export function buildHuenetLine(
  role: NetRole,
  ssid: string,
  password: string,
  options: { open?: boolean; max?: number } = {},
): HuenetLine {
  const open = options.open === true;
  const max = options.max ?? HUE_LINE_MAX;
  const name = ROLE_NAME[role];
  const ssidBytes = utf8(ssid).length;
  const passwordBytes = utf8(password).length;
  if (ssidBytes === 0) {
    return { ok: false, field: "ssid", message: `Type the ${name} network's name.` };
  }
  if (ssidBytes > SSID_MAX_BYTES) {
    return {
      ok: false,
      field: "ssid",
      message: `The ${name} network name is too long: ${ssidBytes} bytes, at most ${SSID_MAX_BYTES}. Letters with accents and emoji take more than one byte.`,
    };
  }
  if (open && passwordBytes > 0) {
    return {
      ok: false,
      field: "password",
      message: `An open network has no password: clear the ${name} password or untick Open network.`,
    };
  }
  if (!open && passwordBytes === 0) {
    return {
      ok: false,
      field: "password",
      message: `Type the ${name} password, or tick Open network if it has none.`,
    };
  }
  if (passwordBytes > PASSWORD_MAX_BYTES) {
    return {
      ok: false,
      field: "password",
      message: `The ${name} password is too long: ${passwordBytes} bytes, at most ${PASSWORD_MAX_BYTES}.`,
    };
  }
  const encSsid = encodeHueValue(ssid);
  const encPassword = encodeHueValue(password);
  // An open network leaves out the password field; the firmware reads it as empty.
  const line = ["HUENET", role, encSsid, ...(encPassword ? [encPassword] : [])].join(" ");
  // The line is ASCII after encoding, so its length is its byte count.
  if (line.length > max) {
    const field: HuenetField = encPassword.length > encSsid.length ? "password" : "ssid";
    return {
      ok: false,
      field,
      message:
        field === "password"
          ? `The ${name} password is too long to send over USB.`
          : `The ${name} network name is too long to send over USB.`,
    };
  }
  return { ok: true, line };
}

/** `HUENET <role>`: removes that role from the switch. Only for an explicit Remove. */
export function huenetRemovalLine(role: NetRole): string {
  return `HUENET ${role}`;
}

/** One line for the board, from the Wi-Fi step's form. */
export type NetSend = { role: NetRole; line: string; removes: boolean };

/** What the person left in one role's fields when they clicked Save to the switch. */
export type NetForm = { skipped: boolean; ssid: string; password: string; open: boolean };

export type NetPlan = {
  sends: NetSend[];
  errors: Partial<Record<`${NetRole}-${HuenetField}`, string>>;
};

/**
 * The form's send decision. A role is sent only when the person typed a password for it in this
 * round or ticked Open network; any other role (skipped, untouched, a prefilled name with an
 * empty password) sends nothing, so a stored network is never overwritten by accident. Removal
 * is not decided here: it is `huenetRemovalLine` behind its own button.
 */
export function planNetworkSends(forms: Record<NetRole, NetForm>): NetPlan {
  const plan: NetPlan = { sends: [], errors: {} };
  for (const role of ["secondary", "backup"] as const) {
    const form = forms[role];
    if (form.skipped) continue;
    if (!form.open && form.password === "") continue;
    const built = buildHuenetLine(role, form.ssid, form.password, { open: form.open });
    if (built.ok) plan.sends.push({ role, line: built.line, removes: false });
    else plan.errors[`${role}-${built.field}`] = built.message;
  }
  return plan;
}

const HUEERR_TEXT: Record<string, (role: string) => string> = {
  role: (role) => `The switch refused the ${role} network's role.`,
  encoding: (role) => `The switch could not read the ${role} network's name or password.`,
  ssid: (role) => `The switch says the ${role} network name is too long.`,
  password: (role) => `The switch refused the ${role} password (too long, or a password without a network name).`,
  key: () => "The switch could not create its Wi-Fi key. Disconnect, plug it in again and retry.",
  nvs: (role) => `The switch could not store the ${role} network. Its previous networks are kept.`,
  long: (role) => `The ${role} network's line is too long for the switch.`,
  unknown: () => "This firmware stores one network only. Update it to add a secondary or a backup network.",
};

/** The first word after `HUEERR`, kept only if it is one of the firmware's reason words. */
function hueerrWord(answer: string): string {
  const word = answer.replace(/^HUEERR\s*/, "").trim().split(/\s+/)[0] ?? "";
  return Object.hasOwn(HUEERR_TEXT, word) ? word : "other";
}

/** What to show for `HUEERR <word>` after a `HUENET` line. Never contains the line. */
export function huenetErrorText(answer: string, role: NetRole): string {
  const word = hueerrWord(answer);
  const text = HUEERR_TEXT[word];
  return text ? text(ROLE_NAME[role]) : `The switch did not store the ${ROLE_NAME[role]} network.`;
}

// ---------------------------------------------------------------- the switch's Wi-Fi key

const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/**
 * A `wifi_pk`: 32 bytes as base64url without padding, 43 characters, canonical (the last
 * character carries 4 bits, so its 2 low bits are zero). Null when it isn't one.
 */
export function decodeWifiPk(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) return null;
  const out = new Uint8Array(32);
  let acc = 0;
  let bits = 0;
  let n = 0;
  for (const ch of value) {
    acc = (acc << 6) | B64URL.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (acc >> bits) & 0xff;
    }
  }
  if (n !== 32 || (acc & ((1 << bits) - 1)) !== 0) return null;
  return out;
}

export type HuePubAnswer =
  | { kind: "key"; wifiPk: string }
  | { kind: "unknown" }
  /** `hasKeys`: the answer proves the firmware has Wi-Fi keys, although it could not give this one. */
  | { kind: "failed"; reason: string; hasKeys?: true };

/**
 * One line read after `HUEPUB`: the key, `HUEERR unknown` (older firmware: skip, no error), or a
 * failure. Null for a line that doesn't answer `HUEPUB` (a late answer to something else).
 */
export function parseHuepubAnswer(line: string): HuePubAnswer | null {
  const trimmed = line.trim();
  if (trimmed.startsWith("HUEPUB ") || trimmed === "HUEPUB") {
    const value = trimmed.slice("HUEPUB".length).trim();
    return decodeWifiPk(value)
      ? { kind: "key", wifiPk: value }
      : { kind: "failed", reason: "The switch sent a Wi-Fi key that is not 32 bytes of base64url." };
  }
  if (trimmed.startsWith("HUEERR")) {
    const word = trimmed.slice("HUEERR".length).trim().split(/\s+/)[0] ?? "";
    if (word === "unknown") return { kind: "unknown" };
    if (word === "key") {
      return {
        kind: "failed",
        reason:
          "The switch could not create its Wi-Fi key. If it keeps happening, use Erase settings under " +
          "Maintenance, then set the switch up again.",
        hasKeys: true,
      };
    }
    return { kind: "failed", reason: `The switch did not give its Wi-Fi key (${word || "no reason"}).` };
  }
  return null;
}

/**
 * The key's fingerprint, the same in Setup and the console's pages: the first 8 bytes of
 * SHA-256 over the 32 raw key bytes, lowercase hex, 4 groups of 4 (`3f9a 0c21 77be 5d04`).
 */
export async function wifiKeyFingerprint(wifiPk: string): Promise<string> {
  const raw = decodeWifiPk(wifiPk);
  if (!raw) throw new Error("Not a Wi-Fi key");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", raw as BufferSource));
  const hex = Array.from(digest.slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
  return hex.match(/.{4}/g)!.join(" ");
}

// ---------------------------------------------------------------- over the port

const HUEPUB_MS = 4000;
const HUENET_MS = 8000;

/** `HUEPUB`: the switch's Wi-Fi key. `timeout` when nothing answered in time. */
export async function huePub(
  port: BytePort,
  onLog?: HueLog,
): Promise<HuePubAnswer | { kind: "timeout" }> {
  await drainLines(port);
  if (port.dead) throw new Error(PORT_LOST);
  onLog?.("TX HUEPUB");
  await port.writeLine("HUEPUB");
  const deadline = Date.now() + HUEPUB_MS;
  while (Date.now() < deadline) {
    const line = await nextHueLine(port, deadline - Date.now());
    if (line == null) break;
    const answer = parseHuepubAnswer(line);
    if (answer) {
      logReply(onLog, line);
      return answer;
    }
  }
  if (port.dead) throw new Error(PORT_LOST);
  return { kind: "timeout" };
}

/**
 * Sends one line from `buildHuenetLine` and waits for `HUEOK net`. The log gets a fixed note,
 * never the line. Throws with `huenetErrorText` on `HUEERR`.
 */
export async function hueNet(
  port: BytePort,
  role: NetRole,
  line: string,
  onLog?: HueLog,
): Promise<void> {
  await drainLines(port);
  if (port.dead) throw new Error(PORT_LOST);
  onLog?.(`TX ${ROLE_NAME[role]} network (line not logged)`);
  await port.writeLine(line);
  const deadline = Date.now() + HUENET_MS;
  while (Date.now() < deadline) {
    // Only the answer's fixed words reach the log, never a line read back.
    const answer = await nextHueLine(port, deadline - Date.now());
    if (answer == null) break;
    if (answer === "HUEOK net") {
      onLog?.("RX HUEOK net");
      return;
    }
    if (answer.startsWith("HUEERR")) {
      onLog?.(`RX HUEERR ${hueerrWord(answer)}`);
      throw new Error(huenetErrorText(answer, role));
    }
  }
  if (port.dead) throw new Error(PORT_LOST);
  throw new Error(`The switch did not answer about the ${ROLE_NAME[role]} network. It may not have stored it.`);
}
