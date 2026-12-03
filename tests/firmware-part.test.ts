import type { NextApiRequest, NextApiResponse } from "next";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ readPart: vi.fn(), readPartMeta: vi.fn() }));
vi.mock("@/lib/firmware", async (original) => ({
  ...(await original<typeof import("@/lib/firmware")>()),
  readPart: db.readPart,
  readPartMeta: db.readPartMeta,
}));

import handler from "@/pages/api/firmware-part/[product]/[version]/[name]";

function call(method: string, query: Record<string, string>) {
  const out = { status: 0, headers: {} as Record<string, string>, body: undefined as unknown, ended: false };
  const res = {
    setHeader(name: string, value: string) {
      out.headers[name.toLowerCase()] = value;
      return res;
    },
    status(code: number) {
      out.status = code;
      return res;
    },
    json(body: unknown) {
      out.body = body;
      out.ended = true;
    },
    end(body?: unknown) {
      out.body = body;
      out.ended = true;
    },
  };
  const req = { method, query } as unknown as NextApiRequest;
  return handler(req, res as unknown as NextApiResponse).then(() => out);
}

const query = { product: "simple", version: "0.8.1", name: "firmware.bin" };

describe("firmware part route (TIN-1353)", () => {
  beforeEach(() => {
    db.readPart.mockReset();
    db.readPartMeta.mockReset();
  });

  it("GET sends the bytes with Content-Length equal to their size", async () => {
    const data = Buffer.alloc(1285232, 7);
    db.readPart.mockResolvedValue({ sha256: "ab12", data });
    const out = await call("GET", query);
    expect(out.status).toBe(200);
    expect(out.headers["content-length"]).toBe("1285232");
    expect(out.headers["content-type"]).toBe("application/octet-stream");
    expect(out.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(out.headers.etag).toBe('"ab12"');
    expect(out.body).toBe(data);
    expect(db.readPart).toHaveBeenCalledWith("simple", "0.8.1", "firmware.bin");
  });

  it("HEAD answers the stored size without reading the bytes", async () => {
    db.readPartMeta.mockResolvedValue({ sha256: "ab12", size: 1285232 });
    const out = await call("HEAD", query);
    expect(out.status).toBe(200);
    expect(out.headers["content-length"]).toBe("1285232");
    expect(out.body).toBeUndefined();
    expect(db.readPart).not.toHaveBeenCalled();
  });

  it("answers 404 for an unknown product, part or version, and a part not released", async () => {
    for (const bad of [
      { ...query, product: "dial" },
      { ...query, name: "notes" },
      { ...query, version: "0.8" },
    ]) {
      expect((await call("GET", bad)).status).toBe(404);
    }
    expect(db.readPart).not.toHaveBeenCalled();
    db.readPart.mockResolvedValue(null);
    const out = await call("GET", query);
    expect(out.status).toBe(404);
    expect(out.body).toEqual({ error: "not_found" });
  });

  it("answers 500 with only the code when the database fails", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    db.readPart.mockRejectedValue(new Error("relation firmware_parts does not exist"));
    const out = await call("GET", query);
    expect(out.status).toBe(500);
    expect(out.body).toEqual({ error: "database_error" });
    quiet.mockRestore();
  });

  it("answers 405 to other methods", async () => {
    const out = await call("POST", query);
    expect(out.status).toBe(405);
    expect(out.headers.allow).toBe("GET, HEAD");
  });
});
