import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { referenceOpen, subtle } from "./wifi-reference-opener";
import { sealPasswordForTestVector, wifiKeyFingerprint, type WifiRole } from "@/lib/wifi-seal";

// The fixed test vector of docs/device-api.md § "Sealed format v1" (TIN-1525), which the browser
// and both firmwares test. These values were written by a script from that table, not typed.
const VECTOR = {
  "sk": "436c3f8ceecc416efefbbc15c07e2039831334ff4de955aecec2aab35fbef152",
  "wifiPk": "lOA59w7_o7azx_RmYCZMbnZFfvrhYtovmzI0u4XEaXM",
  "fingerprint": "39a7 3127 de6e 947d",
  "esk": "80d9463026b76c9690d01b2e85314e953905c200a5a50162abc5dbdb2b102fbf",
  "epk": "2165ab7dcf7fbafcdf78b532e840dad18a9a929779f94d14531095b66cd14114",
  "nonce": "000102030405060708090a0b",
  "password": "hunter22",
  "sealed": "ASFlq33Pf7r833i1MuhA2tGKmpKXeflNFFMQlbZs0UEUAAECAwQFBgcICQoLEHqmNL3wkL0Q6YYFkpcnHaP02EeG6jcV8p57W3jHPTR4fD5vKIqkbIgCZgrmN-wXMM_fAZCZ5sRo1toDj3SRx2wW5FLlmTDZoMsoqFAN7LFE",
  "mac": "aabbccddeeff",
  "role": "backup",
  "ssid": "Tomas\u2019s iPhone"
};

// PKCS#8 wrapper of a raw X25519 private key (RFC 8410).
const PKCS8_X25519 = "302e020100300506032b656e04220420";

const hex = (text: string) => new Uint8Array(Buffer.from(text, "hex"));

async function pairFrom(privateHex: string): Promise<CryptoKeyPair> {
  const privateKey = await subtle.importKey("pkcs8", hex(PKCS8_X25519 + privateHex), { name: "X25519" }, true, ["deriveBits"]);
  const jwk = await subtle.exportKey("jwk", privateKey);
  const publicKey = await subtle.importKey("jwk", { kty: jwk.kty, crv: jwk.crv, x: jwk.x }, { name: "X25519" }, true, []);
  return { privateKey, publicKey };
}

describe("sealed format v1 test vector", () => {
  it("seals to exactly the documented bytes", async () => {
    const ephemeral = await pairFrom(VECTOR.esk);
    expect(Buffer.from(await subtle.exportKey("raw", ephemeral.publicKey)).toString("hex")).toBe(VECTOR.epk);
    const sealed = await sealPasswordForTestVector(
      { wifiPk: VECTOR.wifiPk, mac: VECTOR.mac, role: VECTOR.role as WifiRole, ssid: VECTOR.ssid, password: VECTOR.password },
      ephemeral,
      hex(VECTOR.nonce),
      subtle,
    );
    expect(sealed).toBe(VECTOR.sealed);
  });

  it("opens with the board key and shows the documented fingerprint", async () => {
    const board = await pairFrom(VECTOR.sk);
    const raw = new Uint8Array(await subtle.exportKey("raw", board.publicKey));
    expect(Buffer.from(raw).toString("base64url")).toBe(VECTOR.wifiPk);
    await expect(referenceOpen(VECTOR.sealed, board.privateKey, raw, VECTOR.mac, VECTOR.role, VECTOR.ssid)).resolves.toBe(VECTOR.password);
    expect(await wifiKeyFingerprint(VECTOR.wifiPk, subtle)).toBe(VECTOR.fingerprint);
  });

  // After the rebase onto main the contract doc is in this tree: the copy above must match it.
  it.runIf(existsSync("docs/device-api.md") && readFileSync("docs/device-api.md", "utf8").includes("sealed-test-vector:start"))(
    "matches docs/device-api.md",
    () => {
      const doc = readFileSync("docs/device-api.md", "utf8");
      const block = doc.slice(doc.indexOf("sealed-test-vector:start"), doc.indexOf("sealed-test-vector:end"));
      for (const value of [VECTOR.sk, VECTOR.wifiPk, VECTOR.fingerprint, VECTOR.esk, VECTOR.epk, VECTOR.nonce, VECTOR.sealed, VECTOR.ssid]) {
        expect(block).toContain(value);
      }
    },
  );
});
