import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { referenceOpen, subtle, switchKeys } from "./wifi-reference-opener";
import { CANT_SEAL, submitNetwork, submitReenter } from "@/lib/wifi-actions";
import { missingTargets } from "@/lib/wifi-home";
import {
  blockSwitch,
  cancelChange,
  dismissKeyAlert,
  finishChange,
  getHomeNetworks,
  removeNetwork,
  syncHomeNetworks,
  type HomeSwitch,
} from "@/lib/wifi-api";

// Every request the Wi-Fi pages can build goes through lib/wifi-api.ts (via lib/wifi-actions.ts
// for the forms). This drives each of them with a known password and fails if the password, in
// any common encoding, appears anywhere in a request except inside a `sealed` value that opens
// to it for the right switch, role and SSID.

const PASSWORD = "Sup3r-Secret ünï ’pw";
const BRIDGE = "001788FFFE123456";

type Sent = { url: string; method: string; headers: string; body: string | null };
let sent: Sent[] = [];

function encodings(secret: string): string[] {
  const bytes = Buffer.from(secret, "utf8");
  return [
    secret,
    encodeURIComponent(secret),
    JSON.stringify(secret).slice(1, -1),
    bytes.toString("base64"),
    bytes.toString("base64url"),
    bytes.toString("hex"),
    secret.slice(0, 10), // a recognisable part of it
  ];
}

function assertNoSecret(text: string, where: string) {
  for (const form of encodings(PASSWORD)) {
    expect(text.includes(form), `${where} contains the password (${form})`).toBe(false);
  }
}

/** Every string in the body, with its key path; `sealed` values are collected apart. */
function walk(value: unknown, path: string, strings: [string, string][], sealed: [string, string][]) {
  if (typeof value === "string") {
    (path.endsWith(".sealed") ? sealed : strings).push([path, value]);
  } else if (Array.isArray(value)) {
    value.forEach((item, i) => walk(item, `${path}[${i}]`, strings, sealed));
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      strings.push([`${path}.<key>`, key]);
      walk(item, `${path}.${key}`, strings, sealed);
    }
  }
}

let keys: Record<string, Awaited<ReturnType<typeof switchKeys>>> = {};

function homeSwitch(mac: string, extra: Partial<HomeSwitch>): HomeSwitch {
  return {
    mac,
    label: `Switch ${mac.slice(-2)}`,
    product: "simple",
    firmware: "0.9.0",
    wifi_capable: true,
    key: "confirmed",
    wifi_pk: keys[mac]?.wifiPk,
    fingerprint: null,
    pending_fingerprint: null,
    conflict: null,
    blocked: false,
    net_in_use: { id: "u1", role: "primary", next: false, ssid: "Casa" },
    net_in_use_since: null,
    wifi_signal: null,
    reports_access_points: false, access_point: null,
    networks: [{ id: "u1", role: "primary", next: false, ssid: "Casa", delivered: true }],
    reenter: [],
    ...extra,
  };
}

let switches: HomeSwitch[] = [];

function home(list: HomeSwitch[] = switches, bridgeid = BRIDGE) {
  return { bridgeid, switches: list };
}

beforeEach(async () => {
  sent = [];
  keys = { aabbccddee01: await switchKeys(), aabbccddee02: await switchKeys() };
  switches = [
    homeSwitch("aabbccddee01", { key: "confirmed" }),
    homeSwitch("aabbccddee02", { key: "trusted", reenter: [{ id: "c7", role: "backup", next: false, ssid: "Tomas’s iPhone" }] }),
    homeSwitch("aabbccddee03", { wifi_capable: false, key: "none", firmware: "0.8.1", wifi_pk: undefined }),
    homeSwitch("aabbccddee04", { key: "confirmed", conflict: "key", wifi_pk: undefined }),
    homeSwitch("aabbccddee05", { key: "pending", wifi_pk: undefined }),
    homeSwitch("aabbccddee06", { blocked: true, wifi_pk: undefined }),
  ];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({
      url: String(url),
      method: init.method ?? "GET",
      headers: JSON.stringify(init.headers ?? {}),
      body: typeof init.body === "string" ? init.body : init.body == null ? null : "<non-string body>",
    });
    return new Response(JSON.stringify({ skipped: [] }), { status: 200, headers: { "content-type": "application/json" } });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function checkAll(expectations: { role: string; ssid: string }) {
  expect(sent.length).toBeGreaterThan(0);
  for (const request of sent) {
    assertNoSecret(request.url, `URL ${request.url}`);
    assertNoSecret(request.headers, `headers of ${request.url}`);
    expect(request.body).not.toBe("<non-string body>");
    if (request.body === null) continue;
    const parsed = JSON.parse(request.body) as unknown;
    const strings: [string, string][] = [];
    const sealedValues: [string, string][] = [];
    walk(parsed, "body", strings, sealedValues);
    for (const [path, text] of strings) assertNoSecret(text, `${request.url} ${path}`);
    // With the sealed values cut out, the raw text holds no trace of the password either.
    let rest = request.body;
    for (const [, value] of sealedValues) rest = rest.split(value).join("");
    assertNoSecret(rest, `${request.url} body outside sealed`);
    // Each sealed value opens to the password, for its own switch, role and SSID only.
    for (const [path, value] of sealedValues) {
      const mac = path.split(".")[2];
      const key = keys[mac];
      expect(key, `sealed for a switch without a usable key: ${mac}`).toBeDefined();
      await expect(referenceOpen(value, key.privateKey, key.raw, mac, expectations.role, expectations.ssid)).resolves.toBe(PASSWORD);
    }
  }
}

describe("Wi-Fi requests carry the password only inside sealed", () => {
  it("adds a network: seals for usable keys only, SSID sent as sealed", async () => {
    const outcome = await submitNetwork(BRIDGE, { kind: "add", role: "secondary" }, "Casa-Arriba", PASSWORD, home(), undefined, subtle);
    expect(outcome.ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe("POST");
    expect(sent[0].url).toBe(`/api/bridges/${BRIDGE}/networks`);
    const body = JSON.parse(sent[0].body!) as { role: string; ssid: string; seals: Record<string, { wifi_pk: string }> };
    expect(body.role).toBe("secondary");
    expect(body.ssid).toBe("Casa-Arriba");
    expect(Object.keys(body.seals).sort()).toEqual(["aabbccddee01", "aabbccddee02"]);
    expect(body.seals.aabbccddee01.wifi_pk).toBe(keys.aabbccddee01.wifiPk);
    await checkAll({ role: "secondary", ssid: "Casa-Arriba" });
  });

  it("prepares a change with a new curly-apostrophe SSID", async () => {
    const ssid = "Tomas’s Casa";
    const outcome = await submitNetwork(BRIDGE, { kind: "change", role: "primary" }, ssid, PASSWORD, home(), undefined, subtle);
    expect(outcome.ok).toBe(true);
    expect(JSON.parse(sent[0].body!).ssid).toBe(ssid);
    await checkAll({ role: "primary", ssid });
  });

  it("replaces the backup", async () => {
    const outcome = await submitNetwork(BRIDGE, { kind: "replace", role: "backup" }, "Phone", PASSWORD, home(), undefined, subtle);
    expect(outcome.ok).toBe(true);
    expect(sent[0].method).toBe("PUT");
    expect(sent[0].url).toBe(`/api/bridges/${BRIDGE}/networks/backup`);
    await checkAll({ role: "backup", ssid: "Phone" });
  });

  it("seals to the frozen key it is given (F4), never the key in the data passed for names", async () => {
    // The page's latest load says aabbccddee01 has another key; the form froze the old one.
    const later = await switchKeys();
    const data = home([homeSwitch("aabbccddee01", { wifi_pk: later.wifiPk }), switches[1]]);
    const frozen = [{ mac: "aabbccddee01", wifi_pk: keys.aabbccddee01.wifiPk }];
    const outcome = await submitNetwork(BRIDGE, { kind: "add", role: "backup" }, "Phone", PASSWORD, data, undefined, subtle, frozen);
    expect(outcome).toMatchObject({ ok: true, sealedFor: 1 });
    const body = JSON.parse(sent[0].body!) as { seals: Record<string, { wifi_pk: string }> };
    expect(Object.keys(body.seals)).toEqual(["aabbccddee01"]);
    expect(body.seals.aabbccddee01.wifi_pk).toBe(keys.aabbccddee01.wifiPk);
    await checkAll({ role: "backup", ssid: "Phone" });
    sent = [];
    const reenter = await submitReenter(BRIDGE, { id: "c7", role: "backup", ssid: "Phone" }, PASSWORD, data, frozen, undefined, subtle);
    expect(reenter).toMatchObject({ ok: true, sealedFor: 1 });
    expect(JSON.parse(sent[0].body!).seals.aabbccddee01.wifi_pk).toBe(keys.aabbccddee01.wifiPk);
  });

  it("re-enters a password for one item, with that item's role and SSID", async () => {
    const outcome = await submitReenter(BRIDGE, { id: "c7", role: "backup", ssid: "Tomas’s iPhone" }, PASSWORD, home(), ["aabbccddee02"], undefined, subtle);
    expect(outcome.ok).toBe(true);
    expect(sent[0].url).toBe(`/api/bridges/${BRIDGE}/networks/c7/seals`);
    expect(Object.keys(JSON.parse(sent[0].body!).seals)).toEqual(["aabbccddee02"]);
    await checkAll({ role: "backup", ssid: "Tomas’s iPhone" });
  });

  it("sends an existing network to the switches that don't have it: PUT …/seals for exactly those", async () => {
    const ssid = "Tomas’s iPhone";
    const list = [
      homeSwitch("aabbccddee01", {
        networks: [
          { id: "u1", role: "primary", next: false, ssid: "Casa", delivered: true },
          { id: "c9", role: "backup", next: false, ssid, delivered: true },
        ],
      }),
      homeSwitch("aabbccddee02", {}),
      ...switches.slice(2),
    ];
    const data = { ...home(list), roles: { primary: { current: [], next: null }, secondary: { current: [], next: null }, backup: { current: [], next: null } } };
    const { item, targets } = missingTargets(data, "c9");
    expect(item).toEqual({ id: "c9", role: "backup", ssid });
    expect(targets.map((t) => t.mac)).toEqual(["aabbccddee02"]);
    const outcome = await submitReenter(BRIDGE, item!, PASSWORD, home(list), targets.map((t) => t.mac), undefined, subtle);
    expect(outcome).toMatchObject({ ok: true, sealedFor: 1 });
    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe("PUT");
    expect(sent[0].url).toBe(`/api/bridges/${BRIDGE}/networks/c9/seals`);
    expect(Object.keys(JSON.parse(sent[0].body!))).toEqual(["seals"]);
    expect(Object.keys(JSON.parse(sent[0].body!).seals)).toEqual(["aabbccddee02"]);
    await checkAll({ role: "backup", ssid });
  });

  it("sends nothing for a bad password or when no switch can take it", async () => {
    expect((await submitNetwork(BRIDGE, { kind: "add", role: "backup" }, "Phone", "x".repeat(65), home(), undefined, subtle)).ok).toBe(false);
    expect((await submitNetwork(BRIDGE, { kind: "add", role: "backup" }, "Phone", "short", home(), undefined, subtle)).ok).toBe(false);
    expect((await submitNetwork(BRIDGE, { kind: "add", role: "backup" }, "", PASSWORD, home(), undefined, subtle)).ok).toBe(false);
    expect((await submitNetwork(BRIDGE, { kind: "add", role: "backup" }, "Phone", PASSWORD, home(switches.slice(2)), undefined, subtle)).ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it("sends nothing when the form changed while sealing", async () => {
    let epoch = 0;
    const started = epoch;
    const pending = submitNetwork(BRIDGE, { kind: "add", role: "backup" }, "Phone", PASSWORD, home(), () => epoch === started, subtle);
    epoch++; // the person edits the form, or leaves the page, while the seal runs
    expect(await pending).toEqual({ ok: false, stale: true });
    const reenter = submitReenter(BRIDGE, { id: "c7", role: "backup", ssid: "Phone" }, PASSWORD, home(), ["aabbccddee02"], () => false, subtle);
    expect(await reenter).toEqual({ ok: false, stale: true });
    expect(sent).toHaveLength(0);
  });

  it("leaves out a switch whose key can't be sealed to, names it, and still sends the others", async () => {
    // 32 zero bytes: a low-order X25519 point, whose shared secret is all zero.
    const lowOrder = homeSwitch("aabbccddee07", { label: "Hall", wifi_pk: "A".repeat(43) });
    const outcome = await submitNetwork(BRIDGE, { kind: "add", role: "backup" }, "Phone", PASSWORD, home([...switches, lowOrder]), undefined, subtle);
    expect(outcome).toMatchObject({ ok: true, sealedFor: 2, unusable: ["Hall"] });
    expect(Object.keys(JSON.parse(sent[0].body!).seals).sort()).toEqual(["aabbccddee01", "aabbccddee02"]);
    await checkAll({ role: "backup", ssid: "Phone" });
  });

  it("a key that fails to import is reported for that switch only; the others are still sealed and sent", async () => {
    const bad = await switchKeys();
    const badSwitch = homeSwitch("aabbccddee07", { label: "Hall", wifi_pk: bad.wifiPk });
    let rejected = 0;
    const picky = new Proxy(subtle, {
      get(target, prop) {
        const value = Reflect.get(target, prop) as unknown;
        if (prop === "importKey") {
          return async (format: "raw", key: Uint8Array, algorithm: { name: string }, ...rest: unknown[]) => {
            if (algorithm.name === "X25519" && Buffer.from(key).equals(Buffer.from(bad.raw))) {
              rejected++;
              throw new DOMException("bad key", "DataError");
            }
            return (target.importKey as (...a: unknown[]) => Promise<CryptoKey>)(format, key, algorithm, ...rest);
          };
        }
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    const outcome = await submitNetwork(BRIDGE, { kind: "add", role: "backup" }, "Phone", PASSWORD, home([...switches, badSwitch]), undefined, picky);
    expect(rejected).toBe(1);
    expect(outcome).toMatchObject({ ok: true, sealedFor: 2, unusable: ["Hall"] });
    expect(Object.keys(JSON.parse(sent[0].body!).seals).sort()).toEqual(["aabbccddee01", "aabbccddee02"]);
    await checkAll({ role: "backup", ssid: "Phone" });
  });

  it("sends nothing when every key is unusable", async () => {
    const lowOrder = homeSwitch("aabbccddee07", { wifi_pk: "A".repeat(43) });
    const outcome = await submitNetwork(BRIDGE, { kind: "add", role: "backup" }, "Phone", PASSWORD, home([lowOrder]), undefined, subtle);
    expect(outcome.ok).toBe(false);
    expect("problem" in outcome && outcome.problem).toContain("can't be used");
    expect(sent).toHaveLength(0);
  });

  it("says the browser can't seal when there is no crypto.subtle (plain http), and sends nothing", async () => {
    vi.stubGlobal("crypto", { getRandomValues: (a: Uint8Array) => a });
    const outcome = await submitNetwork(BRIDGE, { kind: "add", role: "backup" }, "Phone", PASSWORD, home());
    expect(outcome).toEqual({ ok: false, problem: CANT_SEAL });
    const reenter = await submitReenter(BRIDGE, { id: "c7", role: "backup", ssid: "Phone" }, PASSWORD, home(), ["aabbccddee02"]);
    expect(reenter).toEqual({ ok: false, problem: CANT_SEAL });
    expect(sent).toHaveLength(0);
  });

  it("says the browser can't seal without X25519, and sends nothing", async () => {
    const noX25519 = { ...subtle, generateKey: async () => { throw new Error("NotSupportedError"); } } as unknown as SubtleCrypto;
    const outcome = await submitNetwork(BRIDGE, { kind: "add", role: "backup" }, "Phone", PASSWORD, home(), undefined, noX25519);
    expect(outcome).toEqual({ ok: false, problem: CANT_SEAL });
    expect(sent).toHaveLength(0);
  });

  it("turns any other sealing failure into a message, and sends nothing", async () => {
    let calls = 0;
    const flaky = new Proxy(subtle, {
      get(target, prop) {
        const value = Reflect.get(target, prop) as unknown;
        if (prop === "encrypt") return async () => { throw new Error("boom"); };
        if (prop === "generateKey") calls++;
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    const outcome = await submitNetwork(BRIDGE, { kind: "add", role: "backup" }, "Phone", PASSWORD, home(), undefined, flaky);
    expect(outcome.ok).toBe(false);
    expect("problem" in outcome && outcome.problem).toContain("Nothing was sent");
    expect(calls).toBeGreaterThan(0);
    expect(sent).toHaveLength(0);
  });

  it("refuses data that belongs to another Bridge", async () => {
    const outcome = await submitNetwork(BRIDGE, { kind: "add", role: "backup" }, "Phone", PASSWORD, home(switches, "0017880000000000"), undefined, subtle);
    expect(outcome.ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it("compares the Bridge id without regard to letter case, and still refuses a different Bridge", async () => {
    const lower = BRIDGE.toLowerCase();
    expect(lower).not.toBe(BRIDGE);
    const fromLower = await submitNetwork(lower, { kind: "add", role: "backup" }, "Phone", PASSWORD, home(), undefined, subtle);
    expect(fromLower.ok).toBe(true);
    const dataLower = await submitNetwork(BRIDGE, { kind: "add", role: "backup" }, "Phone", PASSWORD, home(switches, lower), undefined, subtle);
    expect(dataLower.ok).toBe(true);
    expect(sent).toHaveLength(2);
    const other = await submitNetwork(BRIDGE, { kind: "add", role: "backup" }, "Phone", PASSWORD, home(switches, "001788FFFE654321"), undefined, subtle);
    expect(other).toMatchObject({ ok: false, problem: expect.stringContaining("another Bridge") });
    expect(sent).toHaveLength(2);
  });

  it("the other requests carry no body with secrets", async () => {
    await getHomeNetworks(BRIDGE);
    await syncHomeNetworks(BRIDGE);
    await cancelChange(BRIDGE, "primary");
    await finishChange(BRIDGE, "primary");
    await removeNetwork(BRIDGE, "secondary");
    await blockSwitch("aabbccddee04");
    await dismissKeyAlert("aabbccddee04");
    expect(sent.map((r) => `${r.method} ${r.url}`)).toEqual([
      `GET /api/bridges/${BRIDGE}/networks`,
      `POST /api/bridges/${BRIDGE}/networks/sync`,
      `DELETE /api/bridges/${BRIDGE}/networks/primary/next`,
      `POST /api/bridges/${BRIDGE}/networks/primary/finish`,
      `DELETE /api/bridges/${BRIDGE}/networks/secondary`,
      "POST /api/switches/aabbccddee04/block",
      "POST /api/switches/aabbccddee04/wifi-key/dismiss",
    ]);
    expect(sent.every((r) => r.body === null)).toBe(true);
  });
});

describe("the Wi-Fi page sources", () => {
  // The pages may only reach the network through lib/wifi-api.ts, and keep no password anywhere
  // a browser persists or reports it.
  const roots = ["app/switches/networks", "app/switches/wifi-panel.tsx", "app/switches/wifi-network-form.tsx"];
  function files(path: string): string[] {
    const stat = statSync(path, { throwIfNoEntry: false });
    if (!stat) return [];
    if (stat.isFile()) return [path];
    return readdirSync(path).flatMap((name) => files(join(path, name)));
  }
  const sources = roots.flatMap(files).filter((file) => /\.(tsx?|jsx?)$/.test(file));

  it("exist", () => {
    expect(sources.length).toBeGreaterThanOrEqual(3);
  });

  it.each(sources)("%s sends nothing itself and stores nothing", (file) => {
    const text = readFileSync(file, "utf8");
    expect(text).not.toMatch(/\bfetch\s*\(/);
    expect(text).not.toMatch(/XMLHttpRequest|sendBeacon|localStorage|sessionStorage|indexedDB|document\.cookie/);
    expect(text).not.toMatch(/console\.(log|info|warn|error|debug)/);
  });
});
