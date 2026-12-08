import { webcrypto } from "node:crypto";

export const subtle = webcrypto.subtle as unknown as SubtleCrypto;

// ---------------------------------------------------------------------------------------------
// Reference opener, written from docs/device-api.md § "Sealed format v1" without using
// lib/wifi-seal.ts: what a switch does with `sealed`. It returns the password or throws.
// ---------------------------------------------------------------------------------------------

export function b64urlDecode(text: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(text, "base64url"));
}

export function b64urlEncode(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

export async function referenceOpen(
  sealed: string,
  switchPrivate: CryptoKey,
  switchPublicRaw: Uint8Array<ArrayBuffer>,
  mac: string,
  role: string,
  ssid: string,
): Promise<string> {
  if (!/^[A-Za-z0-9_-]{168}$/.test(sealed)) throw new Error("not 168 base64url chars");
  const blob = b64urlDecode(sealed);
  if (blob.length !== 126) throw new Error("blob size");
  if (blob[0] !== 1) throw new Error("version");
  const epk = blob.slice(1, 33);
  const nonce = blob.slice(33, 45);
  const body = blob.slice(45); // ciphertext (65) ‖ tag (16)

  const ephemeralPublic = await subtle.importKey("raw", epk, { name: "X25519" }, false, []);
  const shared = new Uint8Array(
    await subtle.deriveBits({ name: "X25519", public: ephemeralPublic }, switchPrivate, 256),
  );
  if (shared.every((b) => b === 0)) throw new Error("all-zero shared secret");

  const salt = Buffer.concat([epk, switchPublicRaw]);
  const info = Buffer.concat([Buffer.from("hue-wifi-v1", "ascii"), Buffer.from(mac, "ascii")]);
  const hkdfKey = await subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
  const aesRaw = await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, hkdfKey, 256);
  const aes = await subtle.importKey("raw", aesRaw, { name: "AES-GCM" }, false, ["decrypt"]);
  const aad = Buffer.concat([
    Buffer.from(mac, "ascii"),
    Buffer.from([0]),
    Buffer.from(role, "ascii"),
    Buffer.from([0]),
    Buffer.from(ssid, "utf8"),
  ]);
  const plain = new Uint8Array(
    await subtle.decrypt({ name: "AES-GCM", iv: nonce, additionalData: new Uint8Array(aad), tagLength: 128 }, aes, body),
  );
  if (plain.length !== 65) throw new Error("plaintext size");
  const len = plain[64];
  if (len > 64) throw new Error("length byte");
  for (let i = len; i < 64; i++) if (plain[i] !== 0) throw new Error("padding");
  return Buffer.from(plain.subarray(0, len)).toString("utf8");
}

export async function switchKeys() {
  const pair = (await subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
  const raw = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  return { privateKey: pair.privateKey, raw, wifiPk: b64urlEncode(raw) };
}

