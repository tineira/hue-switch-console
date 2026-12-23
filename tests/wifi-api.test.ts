import { afterEach, describe, expect, it, vi } from "vitest";
import {
  homeFromBody,
  homeNetworksHref,
  linkStopReason,
  loadHomeNetworks,
  pickHomeBridge,
  pinWifiKey,
} from "@/lib/web-setup/wifi-api";

const KEY = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";

// The `GET /api/bridges/{bridgeid}/networks` example in docs/device-api.md (TIN-1525).
const DOC_BODY = {
  bridgeid: "001788FFFE123456",
  roles: {
    primary: {
      current: [
        { ssid: "Casa", switches: 12, delivered: 9 },
        { ssid: "Casa-old", switches: 1, delivered: 1 },
      ],
      next: { id: "c4", ssid: "Casa", sealed_for: 12, received: 9, moved: 0, can_cancel: true, not_moved: [] },
    },
    secondary: { current: [], next: null },
    backup: { current: [{ ssid: "Tomas’s iPhone", switches: 12, delivered: 12 }], next: null },
  },
  switches: [],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

type Row = { id: string; role: string; next: boolean; ssid: string };
const swWith = (...networks: Row[]) => ({ mac: "aabbccddee01", networks });
const row = (id: string, role: string, ssid: string, next = false): Row => ({ id, role, next, ssid });

describe("home networks", () => {
  it("takes the console-named SSID most switches hold for each role", () => {
    const body = {
      ...DOC_BODY,
      switches: [
        swWith(row("c1", "primary", "Casa"), row("c2", "backup", "Tomas’s iPhone")),
        swWith(row("c1", "primary", "Casa"), row("c2", "backup", "Tomas’s iPhone")),
        swWith(row("c3", "primary", "Casa-old")),
      ],
    };
    expect(homeFromBody(body)).toEqual({
      bridgeid: "001788FFFE123456",
      primary: "Casa",
      secondary: null,
      backup: "Tomas’s iPhone",
    });
    expect(homeFromBody({ error: "not_found" })).toBeNull();
  });

  it("never names an SSID only boards reported (u rows): a stolen device key could choose it", () => {
    // The roles summary lists the u names too; Setup must not read them from there.
    const body = {
      ...DOC_BODY,
      switches: [
        swWith(row("u1", "primary", "Casa"), row("u2", "secondary", "Evil\u202Ename"), row("u3", "backup", "Hotspot")),
        swWith(row("u1", "primary", "Casa")),
      ],
    };
    expect(homeFromBody(body)).toEqual({ bridgeid: "001788FFFE123456", primary: null, secondary: null, backup: null });
  });

  it("a console item wins over boards' own rows, and a prepared change (next) is not a name", () => {
    const body = {
      ...DOC_BODY,
      switches: [
        swWith(row("u1", "primary", "Board"), row("c9", "primary", "Nuevo", true)),
        swWith(row("u1", "primary", "Board")),
        swWith(row("c4", "primary", "Casa"), row("c9", "primary", "Nuevo", true)),
      ],
    };
    expect(homeFromBody(body)?.primary).toBe("Casa");
  });

  it("a body without switches (or with odd entries) names nothing, and does not throw", () => {
    const { switches: _omit, ...noSwitches } = DOC_BODY;
    void _omit;
    expect(homeFromBody(noSwitches)).toEqual({ bridgeid: "001788FFFE123456", primary: null, secondary: null, backup: null });
    expect(homeFromBody({ ...DOC_BODY, switches: [null, 3, { networks: "x" }, { networks: [null, { id: 4 }] }] })?.primary).toBeNull();
  });

  it("picks the board's own Bridge; the account's only one only for an unpaired board", () => {
    expect(pickHomeBridge(["001788FFFE123456", "ECB5FAFFFE000001"], "001788fffe123456")).toBe(
      "001788FFFE123456",
    );
    expect(pickHomeBridge(["001788FFFE123456", "ECB5FAFFFE000001"], "")).toBeNull();
    expect(pickHomeBridge(["001788FFFE123456"], "")).toBe("001788FFFE123456");
    // Paired with a Bridge this account doesn't have: not the account's only one.
    expect(pickHomeBridge(["001788FFFE123456"], "ecb5fafffe000001")).toBeNull();
    expect(pickHomeBridge([], "001788fffe123456")).toBeNull();
  });

  it("links the networks page of that Bridge", () => {
    expect(homeNetworksHref("001788FFFE123456")).toBe("/switches/networks/001788FFFE123456");
  });

  it("reads nothing when the console has no networks route yet", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url === "/api/bridges"
        ? new Response(JSON.stringify({ bridges: [{ bridgeid: "001788FFFE123456" }] }))
        : new Response(JSON.stringify({ error: "not_found" }), { status: 404 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    expect(await loadHomeNetworks("001788fffe123456")).toBeNull();
    expect(fetchMock).toHaveBeenLastCalledWith("/api/bridges/001788FFFE123456/networks", {
      cache: "no-store",
    });
  });
});

describe("pinWifiKey", () => {
  it("PUTs only the key, for that MAC; `link` only when Link to console asks", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: "confirmed" })));
    vi.stubGlobal("fetch", fetchMock);
    expect(await pinWifiKey("aabbccddeeff", KEY)).toEqual({ kind: "pinned" });
    expect(await pinWifiKey("aabbccddeeff", KEY, { link: true })).toEqual({ kind: "pinned" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/switches/aabbccddeeff/wifi-key");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({ wifi_pk: KEY });
    const [, linkInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(JSON.parse(linkInit.body as string)).toEqual({ wifi_pk: KEY, link: true });
  });

  it("counts as pinned only an answer of status confirmed", async () => {
    for (const body of ["{}", JSON.stringify({ status: "pending" }), "not json", ""]) {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 200 })));
      expect((await pinWifiKey("aabbccddeeff", KEY)).kind).toBe("failed");
    }
  });

  it("a missing pin route is a failure like any other (TIN-1783)", async () => {
    for (const status of [404, 405]) {
      vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status })));
      expect((await pinWifiKey("aabbccddeeff", KEY)).kind).toBe("failed");
    }
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "validation_error" }), { status: 400 })),
    );
    const failed = await pinWifiKey("aabbccddeeff", KEY);
    expect(failed.kind).toBe("failed");
    if (failed.kind === "failed") expect(failed.message).toContain("validation_error");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("network");
      }),
    );
    expect((await pinWifiKey("aabbccddeeff", KEY)).kind).toBe("failed");
  });
});

describe("linkStopReason (TIN-1783): before Link to console makes a device key", () => {
  const key = (pin: "pinning" | "pinned" | { failed: string }) => ({ kind: "key" as const, pin });

  it("stops when a key read now is not confirmed, also when Detect got no answer", () => {
    for (const hasKeys of [true, false]) {
      expect(linkStopReason(hasKeys, key({ failed: "HTTP 503." }))).toContain("HTTP 503. Linking needs it");
      expect(linkStopReason(hasKeys, key("pinning"))).toContain("did not confirm");
    }
  });

  it("a board that gave its key once stops on every try that goes unanswered", () => {
    for (let i = 0; i < 2; i++) {
      expect(linkStopReason(true, { kind: "silent" })).toContain("did not give its Wi-Fi key again");
    }
  });

  it("stops when the board can't give its key, or is gone", () => {
    const failed = { kind: "failed" as const, message: "The switch could not create its Wi-Fi key." };
    expect(linkStopReason(false, failed)).toContain("could not create its Wi-Fi key. Linking needs it");
    expect(linkStopReason(false, null)).toContain("was disconnected");
  });

  it("goes on with a confirmed key, and for a board that never gave one (older firmware)", () => {
    expect(linkStopReason(true, key("pinned"))).toBeNull();
    expect(linkStopReason(false, key("pinned"))).toBeNull();
    expect(linkStopReason(false, { kind: "silent" })).toBeNull();
    expect(linkStopReason(false, { kind: "unsupported" })).toBeNull();
  });
});
