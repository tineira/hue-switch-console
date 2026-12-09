import { afterEach, describe, expect, it, vi } from "vitest";
import {
  homeFromBody,
  homeNetworksHref,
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

describe("home networks", () => {
  it("takes the SSID most switches hold for each role", () => {
    expect(homeFromBody(DOC_BODY)).toEqual({
      bridgeid: "001788FFFE123456",
      primary: "Casa",
      secondary: null,
      backup: "Tomas’s iPhone",
    });
    expect(homeFromBody({ error: "not_found" })).toBeNull();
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

  it("carries on when the console has no pin route, and reports other failures", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 404 })));
    expect(await pinWifiKey("aabbccddeeff", KEY)).toEqual({ kind: "unavailable" });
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
