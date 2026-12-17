// The "Confirm with Setup" and "Set up over USB" links (TIN-1534 #7): the `mac` they carry is the
// one Setup reads back (app/setup/page.tsx: normalizeMac of `?mac=`), so Setup opens on that switch.

import { describe, expect, it } from "vitest";
import { formatMac, normalizeMac, setupHref } from "@/lib/mac";

function macSetupReads(href: string): string | null {
  const url = new URL(href, "https://hue.example");
  expect(url.pathname).toBe("/setup");
  const raw = url.searchParams.get("mac");
  return raw === null ? null : normalizeMac(raw);
}

describe("setupHref", () => {
  it("round-trips a switch's stored mac through Setup's own parser", () => {
    for (const mac of ["aabbccddee01", "0123456789ab"]) {
      expect(setupHref(mac)).toBe(`/setup?mac=${mac}`);
      expect(macSetupReads(setupHref(mac))).toBe(mac);
    }
  });

  it("a formatted mac still names the same switch", () => {
    expect(macSetupReads(setupHref(formatMac("aabbccddee01")))).toBe("aabbccddee01");
  });
});
