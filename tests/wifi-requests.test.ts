import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { referenceOpen, subtle, switchKeys } from "./wifi-reference-opener";
import { submitNetwork, submitReenter } from "@/lib/wifi-actions";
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
    wifi_pk: keys[mac]?.wifiPk ?? null,
    conflict: null,
    blocked: false,
    net_in_use: { id: "u1", role: "primary", next: false, ssid: "Casa" },
    net_in_use_since: null,
    networks: [{ id: "u1", role: "primary", next: false, ssid: "Casa", delivered: true }],
    reenter: [],
    ...extra,
  };
}

let switches: HomeSwitch[] = [];

beforeEach(async () => {
  sent = [];
  keys = { aabbccddee01: await switchKeys(), aabbccddee02: await switchKeys() };
  switches = [
    homeSwitch("aabbccddee01", { key: "confirmed" }),
    homeSwitch("aabbccddee02", { key: "trusted", reenter: [{ id: "c7", role: "backup", ssid: "Tomas’s iPhone" }] }),
    homeSwitch("aabbccddee03", { wifi_capable: false, key: "none", firmware: "0.8.1", wifi_pk: null }),
    homeSwitch("aabbccddee04", { key: "confirmed", conflict: "key", wifi_pk: null }),
    homeSwitch("aabbccddee05", { key: "pending", wifi_pk: null }),
    homeSwitch("aabbccddee06", { blocked: true, wifi_pk: null }),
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
    const outcome = await submitNetwork(BRIDGE, { kind: "add", role: "secondary" }, "Casa-Arriba", PASSWORD, switches, undefined, subtle);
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
    const outcome = await submitNetwork(BRIDGE, { kind: "change", role: "primary" }, ssid, PASSWORD, switches, undefined, subtle);
    expect(outcome.ok).toBe(true);
    expect(JSON.parse(sent[0].body!).ssid).toBe(ssid);
    await checkAll({ role: "primary", ssid });
  });

  it("replaces the backup", async () => {
    const outcome = await submitNetwork(BRIDGE, { kind: "replace", role: "backup" }, "Phone", PASSWORD, switches, undefined, subtle);
    expect(outcome.ok).toBe(true);
    expect(sent[0].method).toBe("PUT");
    expect(sent[0].url).toBe(`/api/bridges/${BRIDGE}/networks/backup`);
    await checkAll({ role: "backup", ssid: "Phone" });
  });

  it("re-enters a password for one item, with that item's role and SSID", async () => {
    const outcome = await submitReenter(BRIDGE, { id: "c7", role: "backup", ssid: "Tomas’s iPhone" }, PASSWORD, switches.slice(1, 2), undefined, subtle);
    expect(outcome.ok).toBe(true);
    expect(sent[0].url).toBe(`/api/bridges/${BRIDGE}/networks/c7/seals`);
    expect(Object.keys(JSON.parse(sent[0].body!).seals)).toEqual(["aabbccddee02"]);
    await checkAll({ role: "backup", ssid: "Tomas’s iPhone" });
  });

  it("sends nothing for a bad password or when no switch can take it", async () => {
    expect((await submitNetwork(BRIDGE, { kind: "add", role: "backup" }, "Phone", "x".repeat(65), switches, undefined, subtle)).ok).toBe(false);
    expect((await submitNetwork(BRIDGE, { kind: "add", role: "backup" }, "Phone", "short", switches, undefined, subtle)).ok).toBe(false);
    expect((await submitNetwork(BRIDGE, { kind: "add", role: "backup" }, "", PASSWORD, switches, undefined, subtle)).ok).toBe(false);
    expect((await submitNetwork(BRIDGE, { kind: "add", role: "backup" }, "Phone", PASSWORD, switches.slice(2), undefined, subtle)).ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it("sends nothing when the form changed while sealing", async () => {
    let epoch = 0;
    const started = epoch;
    const pending = submitNetwork(BRIDGE, { kind: "add", role: "backup" }, "Phone", PASSWORD, switches, () => epoch === started, subtle);
    epoch++; // the person edits the form, or leaves the page, while the seal runs
    expect(await pending).toEqual({ ok: false, stale: true });
    const reenter = submitReenter(BRIDGE, { id: "c7", role: "backup", ssid: "Phone" }, PASSWORD, switches, () => false, subtle);
    expect(await reenter).toEqual({ ok: false, stale: true });
    expect(sent).toHaveLength(0);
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
