import { beforeEach, describe, expect, it, vi } from "vitest";

const updateBridgeLabel = vi.fn();

vi.mock("@/lib/env", () => ({ isDbConfigured: () => true }));
vi.mock("@/lib/auth", () => ({ getSessionUser: async () => ({ id: "u1" }) }));
vi.mock("@/lib/db", () => ({
  getBridge: vi.fn(),
  removeBridge: vi.fn(),
  updateBridgeLabel: (...args: unknown[]) => updateBridgeLabel(...args),
}));

const { PATCH } = await import("@/app/api/bridges/[bridgeid]/route");

function patch(body: unknown, bridgeid = "C42996FFFECA6703") {
  const req = new Request(`http://test/api/bridges/${bridgeid}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return PATCH(req, { params: Promise.resolve({ bridgeid }) });
}

describe("PATCH /api/bridges/{bridgeid}: console-only name (TIN-1581)", () => {
  beforeEach(() => {
    updateBridgeLabel.mockReset();
    updateBridgeLabel.mockImplementation(async (_user: string, bridgeid: string, label: string | null) => ({
      bridgeid,
      label,
    }));
  });

  it("trims the name and saves it for the signed-in account only", async () => {
    const res = await patch({ label: "  Home  " });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ bridgeid: "C42996FFFECA6703", label: "Home" });
    expect(updateBridgeLabel).toHaveBeenCalledWith("u1", "C42996FFFECA6703", "Home");
  });

  it("clears the name when it is empty or null", async () => {
    await patch({ label: "   " });
    await patch({ label: null });
    expect(updateBridgeLabel.mock.calls.map((call) => call[2])).toEqual([null, null]);
  });

  it("refuses a name that is too long or not a string", async () => {
    expect((await patch({ label: "x".repeat(41) })).status).toBe(400);
    expect((await patch({ label: 5 })).status).toBe(400);
    expect((await patch({})).status).toBe(400);
    expect((await patch("{")).status).toBe(400);
    expect(updateBridgeLabel).not.toHaveBeenCalled();
  });

  it("answers 404 for a Bridge that is not in the account", async () => {
    updateBridgeLabel.mockResolvedValue(null);
    expect((await patch({ label: "Home" }, "OTHER")).status).toBe(404);
  });
});
