import { describe, expect, it } from "vitest";
// The reference opener lives in tests/wifi-reference-opener.ts, written from the docs, not from lib/wifi-seal.ts.
import { b64urlDecode, b64urlEncode, referenceOpen, subtle, switchKeys } from "./wifi-reference-opener";
import { SEALED_LENGTH, SealError, sealPassword, wifiKeyFingerprint } from "@/lib/wifi-seal";

const MAC = "aabbccddeeff";

describe("sealPassword (sealed format v1)", () => {
  it("round-trips through the reference opener", async () => {
    const sw = await switchKeys();
    const sealed = await sealPassword({ wifiPk: sw.wifiPk, mac: MAC, role: "primary", ssid: "Casa", password: "hunter22" }, subtle);
    expect(sealed).toHaveLength(SEALED_LENGTH);
    expect(await referenceOpen(sealed, sw.privateKey, sw.raw, MAC, "primary", "Casa")).toBe("hunter22");
  });

  it("fails to open for another MAC, role or SSID", async () => {
    const sw = await switchKeys();
    const sealed = await sealPassword({ wifiPk: sw.wifiPk, mac: MAC, role: "secondary", ssid: "Casa-Arriba", password: "correct horse" }, subtle);
    await expect(referenceOpen(sealed, sw.privateKey, sw.raw, MAC, "secondary", "Casa-Arriba")).resolves.toBe("correct horse");
    await expect(referenceOpen(sealed, sw.privateKey, sw.raw, "aabbccddee00", "secondary", "Casa-Arriba")).rejects.toThrow();
    await expect(referenceOpen(sealed, sw.privateKey, sw.raw, MAC, "primary", "Casa-Arriba")).rejects.toThrow();
    await expect(referenceOpen(sealed, sw.privateKey, sw.raw, MAC, "secondary", "Casa-arriba")).rejects.toThrow();
  });

  it("fails to open for another switch's key", async () => {
    const sw = await switchKeys();
    const other = await switchKeys();
    const sealed = await sealPassword({ wifiPk: sw.wifiPk, mac: MAC, role: "backup", ssid: "Phone", password: "hotspot1" }, subtle);
    await expect(referenceOpen(sealed, other.privateKey, other.raw, MAC, "backup", "Phone")).rejects.toThrow();
  });

  it("binds the raw UTF-8 bytes of a curly-apostrophe SSID", async () => {
    const sw = await switchKeys();
    const ssid = "Tomas’s iPhone";
    // ’ is U+2019: e2 80 99 in UTF-8, and those raw bytes go into the AAD.
    expect(Buffer.from(ssid, "utf8").toString("hex")).toBe("546f6d6173e2809973206950686f6e65");
    const sealed = await sealPassword({ wifiPk: sw.wifiPk, mac: MAC, role: "backup", ssid, password: "pässwörd" }, subtle);
    await expect(referenceOpen(sealed, sw.privateKey, sw.raw, MAC, "backup", ssid)).resolves.toBe("pässwörd");
    // A straight apostrophe is other bytes, so it fails.
    await expect(referenceOpen(sealed, sw.privateKey, sw.raw, MAC, "backup", "Tomas's iPhone")).rejects.toThrow();
  });

  it("seals a 0-byte and a 64-byte password to the same size", async () => {
    const sw = await switchKeys();
    const long = "x".repeat(60) + "ñé"; // 60 + 2 × 2 bytes = 64 bytes
    expect(Buffer.byteLength(long, "utf8")).toBe(64);
    const empty = await sealPassword({ wifiPk: sw.wifiPk, mac: MAC, role: "primary", ssid: "Open", password: "" }, subtle);
    const full = await sealPassword({ wifiPk: sw.wifiPk, mac: MAC, role: "primary", ssid: "Casa", password: long }, subtle);
    expect(empty).toHaveLength(SEALED_LENGTH);
    expect(full).toHaveLength(SEALED_LENGTH);
    await expect(referenceOpen(empty, sw.privateKey, sw.raw, MAC, "primary", "Open")).resolves.toBe("");
    await expect(referenceOpen(full, sw.privateKey, sw.raw, MAC, "primary", "Casa")).resolves.toBe(long);
  });

  it("refuses a 65-byte password before sealing", async () => {
    const sw = await switchKeys();
    let cryptoCalls = 0;
    const counting = new Proxy(subtle, {
      get(target, prop) {
        const value = Reflect.get(target, prop) as unknown;
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          cryptoCalls++;
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    await expect(
      sealPassword({ wifiPk: sw.wifiPk, mac: MAC, role: "primary", ssid: "Casa", password: "x".repeat(65) }, counting),
    ).rejects.toBeInstanceOf(SealError);
    // 63 ASCII + one 2-byte character = 65 bytes, though only 64 characters.
    await expect(
      sealPassword({ wifiPk: sw.wifiPk, mac: MAC, role: "primary", ssid: "Casa", password: "x".repeat(63) + "é" }, counting),
    ).rejects.toBeInstanceOf(SealError);
    expect(cryptoCalls).toBe(0);
  });

  it("uses a fresh ephemeral key and nonce for every seal", async () => {
    const sw = await switchKeys();
    const input = { wifiPk: sw.wifiPk, mac: MAC, role: "primary" as const, ssid: "Casa", password: "same" };
    const a = b64urlDecode(await sealPassword(input, subtle));
    const b = b64urlDecode(await sealPassword(input, subtle));
    expect(Buffer.from(a.subarray(1, 33)).equals(Buffer.from(b.subarray(1, 33)))).toBe(false);
    expect(Buffer.from(a.subarray(33, 45)).equals(Buffer.from(b.subarray(33, 45)))).toBe(false);
  });

  it("refuses a malformed key, MAC, role or SSID", async () => {
    const sw = await switchKeys();
    const ok = { wifiPk: sw.wifiPk, mac: MAC, role: "primary" as const, ssid: "Casa", password: "pw" };
    await expect(sealPassword({ ...ok, wifiPk: sw.wifiPk.slice(1) }, subtle)).rejects.toBeInstanceOf(SealError);
    await expect(sealPassword({ ...ok, wifiPk: sw.wifiPk.slice(0, 42) + "=" }, subtle)).rejects.toBeInstanceOf(SealError);
    await expect(sealPassword({ ...ok, mac: "AABBCCDDEEFF" }, subtle)).rejects.toBeInstanceOf(SealError);
    await expect(sealPassword({ ...ok, role: "guest" as never }, subtle)).rejects.toBeInstanceOf(SealError);
    await expect(sealPassword({ ...ok, ssid: "" }, subtle)).rejects.toBeInstanceOf(SealError);
    await expect(sealPassword({ ...ok, ssid: "s".repeat(33) }, subtle)).rejects.toBeInstanceOf(SealError);
  });

  it("refuses a low-order key whose shared secret is all zero", async () => {
    const zeroKey = b64urlEncode(new Uint8Array(32)); // the identity point
    await expect(
      sealPassword({ wifiPk: zeroKey, mac: MAC, role: "primary", ssid: "Casa", password: "pw" }, subtle),
    ).rejects.toBeInstanceOf(SealError);
  });
});

describe("wifiKeyFingerprint", () => {
  it("is the first 8 bytes of SHA-256 over the raw key, in four groups", async () => {
    const sw = await switchKeys();
    const digest = Buffer.from(await subtle.digest("SHA-256", sw.raw)).subarray(0, 8).toString("hex");
    const expected = digest.match(/.{4}/g)!.join(" ");
    expect(await wifiKeyFingerprint(sw.wifiPk, subtle)).toBe(expected);
    expect(await wifiKeyFingerprint("short", subtle)).toBeNull();
  });
});
