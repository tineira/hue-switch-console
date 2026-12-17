import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLEAR_NVS_FAILED, hueClear, huePair } from "@/lib/web-setup/huecmd";
import type { BytePort } from "@/lib/web-setup/serial";

/** `inflight` lines arrive during the drain window. `buffered` lines are already read from USB. */
class FakePort {
  dead = false;
  written: string[] = [];
  buffered: string[] = [];
  inflight: string[] = [];

  constructor(private readonly answer: (line: string) => string[]) {}

  peek(): Uint8Array {
    return new TextEncoder().encode(this.buffered.map((line) => `${line}\n`).join(""));
  }

  consume(n: number): Uint8Array {
    this.buffered = [];
    return new Uint8Array(n);
  }

  async writeLine(line: string): Promise<void> {
    if (this.dead) throw new Error("Serial port is not open");
    this.written.push(line);
    this.buffered.push(...this.answer(line));
  }

  async readLine(timeoutMs: number): Promise<string | null> {
    const next = this.inflight.shift() ?? this.buffered.shift();
    if (next !== undefined) return next;
    if (this.dead) return null;
    await new Promise((resolve) => setTimeout(resolve, timeoutMs));
    return null;
  }
}

describe("Pair and Clear drain a stale HUEERR", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not take a late HUEERR as HUEPAIR's answer", async () => {
    const port = new FakePort((line) => (line.startsWith("HUEPAIR") ? ["HUEOK pair"] : []));
    port.inflight.push("HUEERR no-wifi");
    const result = huePair(port as unknown as BytePort);
    await vi.advanceTimersByTimeAsync(500);
    expect(await result).toBe("ok");
    expect(port.written).toEqual(["HUEPAIR"]);
  });

  it("still reports no-wifi when that is the answer to HUEPAIR", async () => {
    const port = new FakePort((line) => (line.startsWith("HUEPAIR") ? ["HUEERR no-wifi"] : []));
    const result = huePair(port as unknown as BytePort);
    await vi.advanceTimersByTimeAsync(500);
    expect(await result).toBe("no-wifi");
  });

  it("does not take a late HUEERR as HUECLR's answer", async () => {
    const port = new FakePort((line) => (line.startsWith("HUECLR") ? ["HUEOK clear"] : []));
    port.inflight.push("HUEERR unknown");
    const result = hueClear(port as unknown as BytePort).then(
      () => null,
      (err: unknown) => err,
    );
    await vi.advanceTimersByTimeAsync(500);
    expect(await result).toBeNull();
    expect(port.written).toEqual(["HUECLR"]);
  });

  it("HUECLR's HUEERR nvs is a failed clear, in words (TIN-1536 item 10)", async () => {
    const port = new FakePort((line) => (line.startsWith("HUECLR") ? ["HUEERR nvs"] : []));
    const result = hueClear(port as unknown as BytePort).then(
      () => null,
      (err: unknown) => err,
    );
    await vi.advanceTimersByTimeAsync(500);
    expect(((await result) as Error).message).toBe(CLEAR_NVS_FAILED);
  });
});
