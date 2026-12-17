// Setup's "Save to the switch" for the secondary and backup (TIN-1552 #3): only the session that
// started the save clears the busy flag or shows its error.

import { describe, expect, it, vi } from "vitest";
import { saveNetworkLines, type SaveUi } from "@/lib/web-setup/save-networks";
import type { NetSend } from "@/lib/web-setup/huenet";

const ITEMS: NetSend[] = [
  { role: "secondary", line: "HUENET secondary Casa2 pw1pw1pw1", removes: false },
  { role: "backup", line: "HUENET backup Hotspot pw2pw2pw2", removes: false },
];

function ui(): SaveUi & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    setStatus: vi.fn((text) => calls.push(`status:${text}`)),
    setError: vi.fn((text) => calls.push(`error:${text}`)),
    setBusy: vi.fn((busy) => calls.push(`busy:${busy}`)),
    setBackupSaved: vi.fn((saved) => calls.push(`backup:${saved}`)),
  };
}

describe("saveNetworkLines", () => {
  it("writes every line on its own session, then clears busy", async () => {
    const page = ui();
    const send = vi.fn<(role: string, line: string) => Promise<void>>(async () => {});
    await saveNetworkLines({ items: ITEMS, send, owns: () => true, live: () => true, ui: page, errorText: String });
    expect(send.mock.calls.map((call) => call[0])).toEqual(["secondary", "backup"]);
    expect(page.calls.at(-1)).toBe("busy:false");
    expect(page.setBackupSaved).toHaveBeenCalledWith(true);
  });

  it("a session swapped mid-save leaves busy alone: Detect on the new board owns it", async () => {
    const page = ui();
    let owner = true;
    const send = vi.fn(async () => {
      owner = false; // the person connected another board while the line was out
    });
    await saveNetworkLines({ items: ITEMS, send, owns: () => owner, live: () => owner, ui: page, errorText: String });
    expect(send).toHaveBeenCalledTimes(1);
    expect(page.setBusy).not.toHaveBeenCalled();
    expect(page.setError).not.toHaveBeenCalled();
  });

  it("a failure after the swap shows nothing on the new session", async () => {
    const page = ui();
    let owner = true;
    const send = vi.fn(async () => {
      owner = false;
      throw new Error("Timed out");
    });
    await saveNetworkLines({ items: ITEMS, send, owns: () => owner, live: () => owner, ui: page, errorText: (e) => (e as Error).message });
    expect(page.setBusy).not.toHaveBeenCalled();
    expect(page.setError).not.toHaveBeenCalled();
  });

  it("a port that died mid-save is still this session: busy clears and the error shows", async () => {
    const page = ui();
    let dead = false;
    const send = vi.fn(async () => {
      dead = true;
      throw new Error("Serial port lost");
    });
    await saveNetworkLines({ items: ITEMS, send, owns: () => true, live: () => !dead, ui: page, errorText: (e) => (e as Error).message });
    expect(page.setError).toHaveBeenCalledWith("Serial port lost");
    expect(page.calls.at(-1)).toBe("busy:false");
  });
});
