// Sealed format v1 (docs/device-api.md § "Sealed format v1"): the browser seals one Wi-Fi
// password for one switch, so only that switch can open it. The console relays the blob and can
// never read it. WebCrypto only: X25519 → HKDF-SHA256 → AES-256-GCM.
//
// This module never logs, stores or returns the password in any other form than `sealed`.

export const SEALED_VERSION = 0x01;
/** The longest password a switch takes, in UTF-8 bytes. */
export const MAX_PASSWORD_BYTES = 64;
/** Blob: version (1) ‖ epk (32) ‖ nonce (12) ‖ ciphertext (65) ‖ tag (16). */
export const SEALED_BLOB_BYTES = 126;
/** base64url of the blob without padding. */
export const SEALED_LENGTH = 168;

// The role type is the console core's (lib/wifi.ts); its values can't be imported here because
// lib/wifi.ts uses node:crypto. tests/wifi-core-parity.test.ts checks this list against it.
import type { WifiRole } from "@/lib/wifi";

export type { WifiRole } from "@/lib/wifi";
export const WIFI_ROLES: readonly WifiRole[] = ["primary", "secondary", "backup"];

const HKDF_INFO_PREFIX = "hue-wifi-v1";
const PLAINTEXT_BYTES = MAX_PASSWORD_BYTES + 1;
const NONCE_BYTES = 12;
const KEY_BYTES = 32;

export class SealError extends Error {}

const utf8 = new TextEncoder();

/** UTF-8 length of a password or SSID, as the switch counts it. */
export function utf8Length(text: string): number {
  return utf8.encode(text).length;
}

export function isWifiRole(value: unknown): value is WifiRole {
  return WIFI_ROLES.includes(value as WifiRole);
}

/** RFC 4648 §5, without padding. */
export function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Strict RFC 4648 §5 decode without padding; null when malformed. */
export function fromBase64url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    return null;
  }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  // Reject non-canonical trailing bits, so one key has one spelling.
  return base64url(out) === text ? out : null;
}

/** A switch's `wifi_pk`: 43 base64url characters for 32 bytes. Null when malformed. */
export function wifiPublicKeyBytes(wifiPk: string): Uint8Array<ArrayBuffer> | null {
  if (wifiPk.length !== 43) return null;
  const bytes = fromBase64url(wifiPk);
  return bytes && bytes.length === KEY_BYTES ? bytes : null;
}

/**
 * The key fingerprint Setup and the console both show: the first 8 bytes of SHA-256 over the
 * 32 raw key bytes, lowercase hex, four groups of four (`3f9a 0c21 77be 5d04`).
 */
export async function wifiKeyFingerprint(wifiPk: string, subtle: SubtleCrypto | null = browserSubtle()): Promise<string | null> {
  const raw = wifiPublicKeyBytes(wifiPk);
  if (!raw || !subtle) return null;
  const digest = new Uint8Array(await subtle.digest("SHA-256", raw));
  const hex = Array.from(digest.slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
  return hex.match(/.{4}/g)!.join(" ");
}

/** Why a password can't be sealed, or null. Checked before any sealing starts. */
export function passwordProblem(password: string): string | null {
  if (utf8Length(password) > MAX_PASSWORD_BYTES) {
    return `A switch takes passwords up to ${MAX_PASSWORD_BYTES} bytes.`;
  }
  return null;
}

/** Why an SSID can't be used, or null: 1–32 bytes of UTF-8. */
export function ssidProblem(ssid: string): string | null {
  const length = utf8Length(ssid);
  if (length === 0) return "Type the network name.";
  if (length > 32) return "A network name has at most 32 bytes.";
  return null;
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** `mac ‖ 0x00 ‖ role ‖ 0x00 ‖ ssid`: binds the password to this switch, role and SSID. */
export function sealedAad(mac: string, role: WifiRole, ssid: string): Uint8Array<ArrayBuffer> {
  return concat(utf8.encode(mac), Uint8Array.of(0), utf8.encode(role), Uint8Array.of(0), utf8.encode(ssid));
}

/** `"hue-wifi-v1" ‖ mac`. */
export function sealedInfo(mac: string): Uint8Array<ArrayBuffer> {
  return concat(utf8.encode(HKDF_INFO_PREFIX), utf8.encode(mac));
}

export type SealInput = {
  /** The switch's key from the API (`confirmed` or `trusted`, no conflict). */
  wifiPk: string;
  /** 12 lowercase hex characters. */
  mac: string;
  role: WifiRole;
  /** Exactly the SSID the request carries: its raw UTF-8 bytes go into the AAD. */
  ssid: string;
  password: string;
};

/**
 * Seals one password for one switch: a fresh ephemeral key and nonce every call. Throws
 * `SealError` for bad input (a password over 64 bytes is refused before any crypto).
 */
export async function sealPassword(input: SealInput, subtle: SubtleCrypto): Promise<string> {
  return sealWith(input, subtle, async () => ({
    // The private half can't be exported; the public half (epk) always can.
    ephemeral: (await subtle.generateKey({ name: "X25519" }, false, ["deriveBits"])) as CryptoKeyPair,
    nonce: crypto.getRandomValues(new Uint8Array(NONCE_BYTES)),
  }));
}

/** The page's WebCrypto, or null: a console served over plain http has no `crypto.subtle`. */
export function browserSubtle(): SubtleCrypto | null {
  return globalThis.crypto?.subtle ?? null;
}

/** Whether this WebCrypto can seal: X25519 key generation is the part older browsers lack. */
export async function canSeal(subtle: SubtleCrypto): Promise<boolean> {
  try {
    await subtle.generateKey({ name: "X25519" }, false, ["deriveBits"]);
    return typeof globalThis.crypto?.getRandomValues === "function";
  } catch {
    return false;
  }
}

/**
 * The same seal with a given ephemeral key pair and nonce. Only for the fixed test vector in
 * docs/device-api.md: a real seal must use `sealPassword`, never a reused key or nonce.
 */
export async function sealPasswordForTestVector(
  input: SealInput,
  ephemeral: CryptoKeyPair,
  nonce: Uint8Array<ArrayBuffer>,
  subtle: SubtleCrypto,
): Promise<string> {
  return sealWith(input, subtle, async () => ({ ephemeral, nonce }));
}

async function sealWith(
  input: SealInput,
  subtle: SubtleCrypto,
  fresh: () => Promise<{ ephemeral: CryptoKeyPair; nonce: Uint8Array<ArrayBuffer> }>,
): Promise<string> {
  const { wifiPk, mac, role, ssid, password } = input;
  const passwordIssue = passwordProblem(password);
  if (passwordIssue) throw new SealError(passwordIssue);
  if (!/^[0-9a-f]{12}$/.test(mac)) throw new SealError("Bad switch MAC.");
  if (!isWifiRole(role)) throw new SealError("Bad network role.");
  const ssidIssue = ssidProblem(ssid);
  if (ssidIssue) throw new SealError(ssidIssue);
  const switchKey = wifiPublicKeyBytes(wifiPk);
  if (!switchKey) throw new SealError("Bad switch Wi-Fi key.");

  const { ephemeral, nonce } = await fresh();
  if (nonce.length !== NONCE_BYTES) throw new SealError("Bad nonce.");
  const epk = new Uint8Array(await subtle.exportKey("raw", ephemeral.publicKey));
  let shared: Uint8Array;
  try {
    const peer = await subtle.importKey("raw", switchKey, { name: "X25519" }, false, []);
    shared = new Uint8Array(await subtle.deriveBits({ name: "X25519", public: peer }, ephemeral.privateKey, 256));
  } catch {
    // WebCrypto refuses a key it can't import or an all-zero result (a low-order key): the switch couldn't open it either.
    throw new SealError("This switch's Wi-Fi key can't be used.");
  }
  if (shared.every((byte) => byte === 0)) throw new SealError("This switch's Wi-Fi key can't be used.");

  const ikm = await subtle.importKey("raw", shared as Uint8Array<ArrayBuffer>, "HKDF", false, ["deriveBits"]);
  shared.fill(0);
  const keyBytes = new Uint8Array(
    await subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: concat(epk, switchKey), info: sealedInfo(mac) },
      ikm,
      KEY_BYTES * 8,
    ),
  );
  const aesKey = await subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["encrypt"]);
  keyBytes.fill(0);

  // password ‖ 0x00 × (64 − len) ‖ len: every blob has the same size.
  const plaintext = new Uint8Array(PLAINTEXT_BYTES);
  const passwordBytes = utf8.encode(password);
  plaintext.set(passwordBytes, 0);
  plaintext[MAX_PASSWORD_BYTES] = passwordBytes.length;
  passwordBytes.fill(0);

  let sealed: Uint8Array;
  try {
    sealed = new Uint8Array(
      await subtle.encrypt(
        { name: "AES-GCM", iv: nonce, additionalData: sealedAad(mac, role, ssid), tagLength: 128 },
        aesKey,
        plaintext,
      ),
    );
  } finally {
    plaintext.fill(0);
  }
  const blob = concat(Uint8Array.of(SEALED_VERSION), epk, nonce, sealed);
  if (blob.length !== SEALED_BLOB_BYTES) throw new SealError("Unexpected sealed size.");
  return base64url(blob);
}
