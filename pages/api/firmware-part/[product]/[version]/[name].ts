import type { NextApiRequest, NextApiResponse } from "next";
import { isVersion, parsePartName, parseProductId, readPart, readPartMeta } from "@/lib/firmware";

// GET and HEAD /firmware/<product>/<version>/<part>, rewritten here by next.config.ts.
//
// A Pages API route, not an App Router route handler: since Next 16.4 a route handler's
// Content-Length is dropped and the body goes out chunked (FORBIDDEN_HEADERS in
// next/dist/server/send-response.js). Every shipped firmware's OTA requires Content-Length to
// equal the offer's `size` and fails with `size` otherwise (TIN-1353). The body is not streamed,
// so a part must stay under Vercel's 4.5 MB response limit; app images are about 1.3 MB.
//
// A released part never changes, so the CDN keeps it for good and the database is read about once.
export const config = { api: { bodyParser: false, responseLimit: false } };

function param(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    res.status(405).end();
    return;
  }
  const product = parseProductId(param(req.query.product));
  const name = parsePartName(param(req.query.name));
  const version = param(req.query.version);
  if (!product || !name || !isVersion(version)) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  try {
    const part =
      req.method === "GET"
        ? await readPart(product, version, name)
        : await readPartMeta(product, version, name);
    if (!part) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Length", String("data" in part ? part.data.length : part.size));
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.setHeader("ETag", `"${part.sha256}"`);
    res.status(200);
    if ("data" in part) res.end(part.data);
    else res.end();
  } catch (err) {
    // A failed query stays in the server log; the client gets only the code (lib/http.ts).
    console.error(err);
    res.status(500).json({ error: "database_error" });
  }
}
