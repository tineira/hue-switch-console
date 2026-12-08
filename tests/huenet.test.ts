import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeHueValue } from "@/lib/web-setup/devices";
import { rxLogLine } from "@/lib/web-setup/huecmd";
import {
  buildHuenetLine,
  decodeWifiPk,
  encodeHueValue,
  HUE_LINE_MAX,
  hueNet,
  huePub,
  huenetErrorText,
  parseHuepubAnswer,
  wifiKeyFingerprint,
} from "@/lib/web-setup/huenet";
import type { BytePort } from "@/lib/web-setup/serial";

const bytes = (s: string) => new TextEncoder().encode(s).length;

// 63 characters with every kind of symbol a router accepts, spaces and a percent sign included.
const PW63 = "Aa1 !\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~ Zz9 pass phrase%20%%end!!?";

function b64url(raw: Uint8Array): string {
  return Buffer.from(raw).toString("base64url");
}

const KEY_BYTES = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 0xff);
const KEY = b64url(KEY_BYTES);

describe("encodeHueValue", () => {
  it("keeps unreserved bytes and encodes the rest as uppercase %HH", () => {
    expect(encodeHueValue("Az09-._~")).toBe("Az09-._~");
    expect(encodeHueValue("a b%c")).toBe("a%20b%25c");
    expect(encodeHueValue("Tomas’s iPhone")).toBe("Tomas%E2%80%99s%20iPhone");
  });

  it("round-trips through Setup's own HUESTA decoder", () => {
    for (const value of ["Casa", "Café Ñandú 🏠", PW63, "line\nbreak\r\t", ""]) {
      expect(decodeHueValue(encodeHueValue(value))).toBe(value);
    }
  });
});

describe("buildHuenetLine", () => {
  it("matches the docs example byte for byte", () => {
    const built = buildHuenetLine("backup", "Tomas’s iPhone", "s3cret!pw");
    expect(built).toEqual({
      ok: true,
      line: "HUENET backup Tomas%E2%80%99s%20iPhone s3cret%21pw",
      removes: false,
    });
  });

  it("sends a non-ASCII SSID and a 63-character password with symbols as four clean fields", () => {
    expect(PW63.length).toBe(63);
    const ssid = "Café Ñandú 🏠";
    const built = buildHuenetLine("secondary", ssid, PW63);
    if (!built.ok) throw new Error(built.message);
    expect(/^[\x21-\x7e ]+$/.test(built.line)).toBe(true);
    const fields = built.line.split(" ");
    expect(fields).toHaveLength(4);
    expect(fields[0]).toBe("HUENET");
    expect(fields[1]).toBe("secondary");
    expect(decodeHueValue(fields[2])).toBe(ssid);
    expect(decodeHueValue(fields[3])).toBe(PW63);
    expect(built.line).not.toContain(PW63);
    expect(built.line.length).toBeLessThanOrEqual(HUE_LINE_MAX);
  });

  it("keeps the longest valid line under the 320-byte buffer (306 bytes)", () => {
    const ssid = "!".repeat(32);
    const password = "!".repeat(64);
    const built = buildHuenetLine("secondary", ssid, password);
    if (!built.ok) throw new Error(built.message);
    expect(built.line.length).toBe(306);
  });

  it("leaves out an empty password (open network) and removes the role on an empty SSID", () => {
    expect(buildHuenetLine("secondary", "Casa", "")).toEqual({
      ok: true,
      line: "HUENET secondary Casa",
      removes: false,
    });
    expect(buildHuenetLine("backup", "", "")).toEqual({ ok: true, line: "HUENET backup", removes: true });
  });

  it("refuses a password without a network name", () => {
    const built = buildHuenetLine("backup", "", "secret12");
    expect(built.ok).toBe(false);
    if (!built.ok) {
      expect(built.field).toBe("password");
      expect(built.message).not.toContain("secret12");
    }
  });

  it("names the SSID when it is over 32 bytes, counting UTF-8 bytes", () => {
    const ssid = "ñ".repeat(17); // 17 characters, 34 bytes
    expect(bytes(ssid)).toBe(34);
    const built = buildHuenetLine("backup", ssid, "pw123456");
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.field).toBe("ssid");
    expect(buildHuenetLine("backup", "x".repeat(32), "").ok).toBe(true);
    expect(buildHuenetLine("backup", "x".repeat(33), "").ok).toBe(false);
  });

  it("names the password when it is over 64 bytes, without showing it", () => {
    const password = "p".repeat(65);
    const built = buildHuenetLine("secondary", "Casa", password);
    expect(built.ok).toBe(false);
    if (!built.ok) {
      expect(built.field).toBe("password");
      expect(built.message).not.toContain(password.slice(0, 20));
    }
    expect(buildHuenetLine("secondary", "Casa", "p".repeat(64)).ok).toBe(true);
  });

  it("checks the encoded line length per field before anything is sent", () => {
    // A smaller buffer stands in for 320: the field whose encoding is longer is named.
    const longPassword = buildHuenetLine("backup", "Casa", "!".repeat(20), 40);
    expect(longPassword.ok).toBe(false);
    if (!longPassword.ok) {
      expect(longPassword.field).toBe("password");
      expect(longPassword.message).toContain("too long to send");
    }
    const longSsid = buildHuenetLine("backup", "é".repeat(10), "pw", 40);
    expect(longSsid.ok).toBe(false);
    if (!longSsid.ok) expect(longSsid.field).toBe("ssid");
    expect(buildHuenetLine("backup", "Casa", "pw", 40).ok).toBe(true);
  });
});

describe("huenetErrorText", () => {
  it("maps the firmware's words and never needs the line", () => {
    expect(huenetErrorText("HUEERR long", "backup")).toContain("too long");
    expect(huenetErrorText("HUEERR nvs", "secondary")).toContain("previous networks are kept");
    expect(huenetErrorText("HUEERR unknown", "backup")).toContain("one network");
    expect(huenetErrorText("HUEERR whatever", "backup")).toContain("did not store the backup");
  });
});

describe("the switch's Wi-Fi key", () => {
  it("accepts 43 canonical base64url characters for 32 bytes", () => {
    expect(KEY).toHaveLength(43);
    expect(decodeWifiPk(KEY)).toEqual(KEY_BYTES);
    expect(decodeWifiPk(`${KEY}=`)).toBeNull();
    expect(decodeWifiPk(KEY.slice(0, 42))).toBeNull();
    expect(decodeWifiPk(`${KEY.slice(0, 42)}+`)).toBeNull();
    // The last character carries 4 bits: low bits set means it isn't the canonical encoding.
    const last = KEY[42];
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const bumped = alphabet[alphabet.indexOf(last) + 1];
    expect(decodeWifiPk(KEY.slice(0, 42) + bumped)).toBeNull();
  });

  it("reads HUEPUB answers, older firmware and failures", () => {
    expect(parseHuepubAnswer(`HUEPUB ${KEY}`)).toEqual({ kind: "key", wifiPk: KEY });
    expect(parseHuepubAnswer("HUEERR unknown")).toEqual({ kind: "unknown" });
    expect(parseHuepubAnswer("HUEERR key")?.kind).toBe("failed");
    expect(parseHuepubAnswer("HUEPUB short")?.kind).toBe("failed");
    expect(parseHuepubAnswer("HUEOK url")).toBeNull();
  });

  it("fingerprints the raw key: first 8 bytes of SHA-256, 4 groups of 4 lowercase hex", async () => {
    const expected = createHash("sha256").update(KEY_BYTES).digest("hex").slice(0, 16);
    const fp = await wifiKeyFingerprint(KEY);
    expect(fp).toMatch(/^[0-9a-f]{4}( [0-9a-f]{4}){3}$/);
    expect(fp.replaceAll(" ", "")).toBe(expected);
  });
});

/** A board on the other end of the USB cable. */
class FakePort {
  dead = false;
  written: string[] = [];
  buffered: string[] = [];

  constructor(private readonly answer: (line: string) => string[]) {}

  peek(): Uint8Array {
    return new TextEncoder().encode(this.buffered.map((line) => `${line}\n`).join(""));
  }

  consume(n: number): Uint8Array {
    this.buffered = [];
    return new Uint8Array(n);
  }

  async writeLine(line: string): Promise<void> {
    this.written.push(line);
    this.buffered.push(...this.answer(line));
  }

  async readLine(timeoutMs: number): Promise<string | null> {
    const next = this.buffered.shift();
    if (next !== undefined) return next;
    await new Promise((resolve) => setTimeout(resolve, timeoutMs));
    return null;
  }
}

describe("over the port", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("writes the HUENET line to the board only: the log never holds it or the password", async () => {
    const built = buildHuenetLine("backup", "Tomas’s iPhone", PW63);
    if (!built.ok) throw new Error(built.message);
    // A debug build that echoed the line would still not reach the log.
    const port = new FakePort((line) => (line.startsWith("HUENET") ? [line, "HUEOK net"] : []));
    const log: string[] = [];
    const done = hueNet(port as unknown as BytePort, "backup", built.line, (l) => log.push(l));
    await vi.advanceTimersByTimeAsync(500);
    await done;
    expect(port.written).toEqual([built.line]);
    const text = log.join("\n");
    expect(text).not.toContain("HUENET backup");
    expect(text).not.toContain(PW63);
    expect(text).not.toContain(encodeHueValue(PW63));
    expect(text).toContain("RX HUEOK net");
  });

  it("throws the firmware's reason, never the line", async () => {
    const built = buildHuenetLine("secondary", "Casa", "hunter22");
    if (!built.ok) throw new Error(built.message);
    const port = new FakePort((line) => (line.startsWith("HUENET") ? ["HUEERR long"] : []));
    const done = hueNet(port as unknown as BytePort, "secondary", built.line).catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(500);
    const err = (await done) as Error;
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain("too long");
    expect(err.message).not.toContain("hunter22");
    expect(err.message).not.toContain("HUENET");
  });

  it("asks HUEPUB and treats HUEERR unknown as older firmware", async () => {
    const old = new FakePort((line) => (line === "HUEPUB" ? ["HUEERR unknown"] : []));
    const log: string[] = [];
    const pending = huePub(old as unknown as BytePort, (l) => log.push(l));
    await vi.advanceTimersByTimeAsync(500);
    expect(await pending).toEqual({ kind: "unknown" });
    expect(log).toContain("TX HUEPUB");

    const fresh = new FakePort((line) => (line === "HUEPUB" ? ["HUEOK url", `HUEPUB ${KEY}`] : []));
    const got = huePub(fresh as unknown as BytePort);
    await vi.advanceTimersByTimeAsync(500);
    expect(await got).toEqual({ kind: "key", wifiPk: KEY });
  });

  it("keeps an echoed HUENET line out of the RX log", () => {
    expect(rxLogLine("HUENET backup Casa secret")).toBe("RX HUENET (not logged)");
    expect(rxLogLine("HUEOK net")).toBe("RX HUEOK net");
  });
});

// Inspects what the Setup code logs and shows: no call that writes the USB log, a status line,
// an error or a note passes the HUENET line or a password.
describe("Setup never logs or shows a HUENET line or a password", () => {
  // Calls only, not the declaration `function appendUsbLog(line: string)`.
  const SINKS = /(?<!function )\b(appendUsbLog|onLog|setStatus|setError|setNote|setErrors|console\.(?:log|info|warn|error|debug))(?:\?\.)?\(/g;

  function sinkCalls(source: string): string[] {
    const calls: string[] = [];
    for (const match of source.matchAll(SINKS)) {
      let depth = 1;
      let i = (match.index ?? 0) + match[0].length;
      const start = i;
      while (i < source.length && depth > 0) {
        if (source[i] === "(") depth += 1;
        else if (source[i] === ")") depth -= 1;
        i += 1;
      }
      calls.push(source.slice(start, i - 1));
    }
    return calls;
  }

  for (const file of [
    "app/setup/setup-panel.tsx",
    "app/setup/more-networks.tsx",
    "lib/web-setup/huenet.ts",
    "lib/web-setup/huecmd.ts",
  ]) {
    it(file, () => {
      const source = readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), "utf8");
      const calls = sinkCalls(source);
      expect(calls.length).toBeGreaterThan(0);
      for (const args of calls) {
        expect(args, `${file}: ${args}`).not.toMatch(/\bline\b(?!\s*not logged)|\bpassword\b|built\.line/);
      }
    });
  }
});
