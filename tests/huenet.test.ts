import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeHueValue } from "@/lib/web-setup/devices";
import {
  buildHuenetLine,
  decodeWifiPk,
  encodeHueValue,
  HUE_LINE_MAX,
  hueNet,
  huePub,
  huenetErrorText,
  huenetRemovalLine,
  parseHuepubAnswer,
  planNetworkSends,
  wifiKeyFingerprint,
  type NetForm,
} from "@/lib/web-setup/huenet";
import { hueBoot, hueClear, hueGet, huePair, nextHueLine } from "@/lib/web-setup/huecmd";
import type { BytePort } from "@/lib/web-setup/serial";
import { keyFingerprint as consoleFingerprint } from "@/lib/wifi";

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

  it("never makes an open network or a removal by itself", () => {
    // An empty password is refused unless the person ticked Open network.
    const empty = buildHuenetLine("secondary", "Casa", "");
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.field).toBe("password");
    expect(buildHuenetLine("secondary", "Casa", "", { open: true })).toEqual({
      ok: true,
      line: "HUENET secondary Casa",
    });
    // Open network with a password typed is a contradiction, not a guess.
    expect(buildHuenetLine("secondary", "Casa", "pw123456", { open: true }).ok).toBe(false);
    // An empty SSID is refused, whatever the password; removal is its own line.
    for (const password of ["", "secret12"]) {
      const built = buildHuenetLine("backup", "", password, { open: password === "" });
      expect(built.ok).toBe(false);
      if (!built.ok) {
        expect(built.field).toBe("ssid");
        expect(built.message).not.toContain("secret12");
      }
    }
    expect(huenetRemovalLine("backup")).toBe("HUENET backup");
  });

  it("names the SSID when it is over 32 bytes, counting UTF-8 bytes", () => {
    const ssid = "ñ".repeat(17); // 17 characters, 34 bytes
    expect(bytes(ssid)).toBe(34);
    const built = buildHuenetLine("backup", ssid, "pw123456");
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.field).toBe("ssid");
    expect(buildHuenetLine("backup", "x".repeat(32), "", { open: true }).ok).toBe(true);
    expect(buildHuenetLine("backup", "x".repeat(33), "", { open: true }).ok).toBe(false);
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
    const longPassword = buildHuenetLine("backup", "Casa", "!".repeat(20), { max: 40 });
    expect(longPassword.ok).toBe(false);
    if (!longPassword.ok) {
      expect(longPassword.field).toBe("password");
      expect(longPassword.message).toContain("too long to send");
    }
    const longSsid = buildHuenetLine("backup", "é".repeat(10), "pw", { max: 40 });
    expect(longSsid.ok).toBe(false);
    if (!longSsid.ok) expect(longSsid.field).toBe("ssid");
    expect(buildHuenetLine("backup", "Casa", "pw", { max: 40 }).ok).toBe(true);
  });
});

// The Wi-Fi step's send decision (app/setup/more-networks.tsx sends exactly this plan).
describe("planNetworkSends: what Save to the switch sends", () => {
  const untouched = (ssid: string): NetForm => ({ skipped: false, ssid, password: "", open: false });

  it("sends nothing for untouched roles, even with the home's names filled in", () => {
    expect(planNetworkSends({ secondary: untouched("Casa-Arriba"), backup: untouched("Tomas iPhone") })).toEqual({
      sends: [],
      errors: {},
    });
  });

  it("never sends a prefilled name with an empty password (it would overwrite a stored network)", () => {
    const plan = planNetworkSends({
      secondary: untouched("Casa-Arriba"),
      backup: { skipped: false, ssid: "Tomas iPhone", password: "hotspot1", open: false },
    });
    expect(plan.sends.map((s) => s.role)).toEqual(["backup"]);
    expect(plan.sends[0]).toEqual({ role: "backup", line: "HUENET backup Tomas%20iPhone hotspot1", removes: false });
  });

  it("sends the open line only when Open network is ticked", () => {
    const plan = planNetworkSends({
      secondary: { skipped: false, ssid: "Guest", password: "", open: true },
      backup: untouched(""),
    });
    expect(plan).toEqual({
      sends: [{ role: "secondary", line: "HUENET secondary Guest", removes: false }],
      errors: {},
    });
  });

  it("sends nothing for a skipped role, even with a password typed", () => {
    const plan = planNetworkSends({
      secondary: { skipped: true, ssid: "Casa-Arriba", password: "typed123", open: false },
      backup: untouched("Tomas iPhone"),
    });
    expect(plan.sends).toEqual([]);
  });

  it("never plans a removal: a cleared name with a password is an error, without one it is untouched", () => {
    const withPassword = planNetworkSends({
      secondary: untouched(""),
      backup: { skipped: false, ssid: "", password: "hotspot1", open: false },
    });
    expect(withPassword.sends).toEqual([]);
    expect(withPassword.errors["backup-ssid"]).toBeDefined();
    const cleared = planNetworkSends({ secondary: untouched(""), backup: untouched("") });
    expect(cleared.sends).toEqual([]);
    expect(cleared.errors).toEqual({});
  });

  it("checks every role before sending any", () => {
    const plan = planNetworkSends({
      secondary: { skipped: false, ssid: "x".repeat(33), password: "pw123456", open: false },
      backup: { skipped: false, ssid: "Tomas iPhone", password: "hotspot1", open: false },
    });
    expect(plan.errors["secondary-ssid"]).toBeDefined();
    // The form sends nothing while any error stands (more-networks.tsx save()).
    expect(plan.sends.map((s) => s.role)).toEqual(["backup"]);
  });

  it("removal is its own explicit line", () => {
    expect(huenetRemovalLine("secondary")).toBe("HUENET secondary");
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
    expect(parseHuepubAnswer("HUEERR key")).toMatchObject({ kind: "failed", hasKeys: true });
    expect(parseHuepubAnswer("HUEPUB short")?.kind).toBe("failed");
    expect(parseHuepubAnswer("HUEPUB short")).not.toHaveProperty("hasKeys");
    expect(parseHuepubAnswer("HUEOK url")).toBeNull();
  });

  it("matches the docs vector pair (device-api.md, sealed-test-vector)", async () => {
    // Copied from the doc by a script (diff check R10), not typed, and not recomputed here.
    const fixture = JSON.parse(
      readFileSync(fileURLToPath(new URL("./fixtures/wifi-key-vector.json", import.meta.url)), "utf8"),
    ) as { wifi_pk: string; fingerprint: string };
    expect(await wifiKeyFingerprint(fixture.wifi_pk)).toBe(fixture.fingerprint);
    // Once TIN-1525's doc is in this tree, the fixture must still equal it.
    const doc = readFileSync(fileURLToPath(new URL("../docs/device-api.md", import.meta.url)), "utf8");
    const block = doc.split("<!-- sealed-test-vector:start -->")[1]?.split("<!-- sealed-test-vector:end -->")[0];
    if (block) {
      const row = (name: string) =>
        block
          .split("\n")
          .find((l) => l.startsWith(`| ${name} |`))
          ?.split("|")[2]
          .trim()
          .replace(/^`|`$/g, "");
      expect(row("`wifi_pk`")).toBe(fixture.wifi_pk);
      expect(row("fingerprint")).toBe(fixture.fingerprint);
    }
  });

  it("shows the same fingerprint as the console's pages (lib/wifi.ts keyFingerprint)", async () => {
    // lib/wifi.ts is server-only (node:crypto), so Setup keeps its WebCrypto copy; they must agree.
    for (let seed = 0; seed < 16; seed += 1) {
      const key = b64url(Uint8Array.from({ length: 32 }, (_, i) => (i * 29 + seed * 53 + 7) & 0xff));
      expect(await wifiKeyFingerprint(key)).toBe(consoleFingerprint(key));
    }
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
    expect(log.some((l) => l.startsWith("RX HUENET"))).toBe(false);
  });

  it("logs only the reason word of a HUEERR, nothing the board wrote after it", async () => {
    const built = buildHuenetLine("backup", "Casa", "hunter22");
    if (!built.ok) throw new Error(built.message);
    const port = new FakePort((line) => (line.startsWith("HUENET") ? ["HUEERR long hunter22"] : []));
    const log: string[] = [];
    const done = hueNet(port as unknown as BytePort, "backup", built.line, (l) => log.push(l)).catch(() => null);
    await vi.advanceTimersByTimeAsync(500);
    await done;
    expect(log).toContain("RX HUEERR long");
    expect(log.join("\n")).not.toContain("hunter22");
  });

  it("a HUENET echo that another reader skips never reaches the log; only its own answer does", async () => {
    const built = buildHuenetLine("backup", "Casa", "hunter22");
    if (!built.ok) throw new Error(built.message);
    // The board echoes the line it got in the middle of the answer to HUECLR.
    const echoing = new FakePort((line) => (line === "HUECLR" ? [built.line, `HUENET backup ${PW63}`, "HUEOK clear"] : []));
    const log: string[] = [];
    const done = hueClear(echoing as unknown as BytePort, (l) => log.push(l));
    await vi.advanceTimersByTimeAsync(500);
    await done;
    expect(log).toEqual(["TX HUECLR", "RX HUEOK clear"]);
    expect(log.join("|")).not.toContain("hunter22");
  });

  it("hueGet and huePair skip a HUENET echo without logging it; only their own answer is logged", async () => {
    const built = buildHuenetLine("backup", "Casa", "hunter22");
    if (!built.ok) throw new Error(built.message);
    const huesta = "HUESTA mac=aabbccddeeff product=simple ver=0.9.0 chip=c6 ssid=Casa wifi=up ip=10.0.0.5 bid= bip= url= token=1 key=1";
    const get = new FakePort((line) => (line === "HUEGET" ? [built.line, huesta] : []));
    const getLog: string[] = [];
    const card = hueGet(get as unknown as BytePort, 2000, (l) => getLog.push(l));
    await vi.advanceTimersByTimeAsync(500);
    expect(await card).not.toBeNull();
    expect(getLog).toEqual(["TX HUEGET", `RX ${huesta}`]);
    expect(getLog.join("|")).not.toContain("hunter22");

    const pair = new FakePort((line) => (line === "HUEPAIR" ? [built.line, "HUEOK pair"] : []));
    const pairLog: string[] = [];
    const paired = huePair(pair as unknown as BytePort, (l) => pairLog.push(l));
    await vi.advanceTimersByTimeAsync(500);
    expect(await paired).toBe("ok");
    expect(pairLog).toEqual(["TX HUEPAIR", "RX HUEOK pair"]);
    expect(pairLog.join("|")).not.toContain("hunter22");
  });

  it("hueBoot logs HUEOK boot, and only a fixed word for any other answer", async () => {
    const ok = new FakePort((line) => (line === "HUEBOOT" ? ["HUEOK boot"] : []));
    const okLog: string[] = [];
    const first = hueBoot(ok as unknown as BytePort, (l) => okLog.push(l));
    await vi.advanceTimersByTimeAsync(500);
    expect(await first).toBe("ok");
    expect(okLog).toEqual(["TX HUEBOOT", "RX HUEOK boot"]);

    const odd = new FakePort((line) => (line === "HUEBOOT" ? ["HUENET backup Casa hunter22"] : []));
    const oddLog: string[] = [];
    const second = hueBoot(odd as unknown as BytePort, (l) => oddLog.push(l));
    await vi.advanceTimersByTimeAsync(500);
    expect(await second).toBe("unknown");
    expect(oddLog.join("|")).not.toContain("hunter22");
    expect(oddLog.join("|")).not.toContain("HUENET");
  });

  it("nextHueLine takes no logger: it reads the HUE line and logs nothing", async () => {
    const port = new FakePort(() => []);
    port.buffered.push("boot noise", "HUENET backup Casa hunter22");
    expect(nextHueLine.length).toBe(2);
    const got = nextHueLine(port as unknown as BytePort, 500);
    await vi.advanceTimersByTimeAsync(10);
    expect(await got).toBe("HUENET backup Casa hunter22");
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
        // Copy text may say "password"; what matters is which values reach the sink. Plain string
        // literals are dropped; template literals keep only their ${…} expressions.
        const code = args
          .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""')
          .replace(/`(?:[^`\\]|\\.)*`/g, (tpl) => (tpl.match(/\$\{[^}]*\}/g) ?? []).join(" "));
        expect(code, `${file}: ${args}`).not.toMatch(/\bline\b|\bpassword\b|built\.line/);
      }
    });
  }
});
