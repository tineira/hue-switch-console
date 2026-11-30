import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HueOkTimeoutError,
  lateUrlConfirmed,
  PORT_LOST,
  writeConsoleNvs,
} from "@/lib/web-setup/hueset";
import type { BytePort } from "@/lib/web-setup/serial";

const TARGET = "https://hue.tineira.com";

describe("lateUrlConfirmed", () => {
  it("confirms a url timeout when HUEGET shows the origin Setup wrote and a token", () => {
    expect(lateUrlConfirmed("url", { url: "https://hue.tineira.com", token: true }, TARGET)).toBe(true);
    expect(lateUrlConfirmed("url", { url: "https://Hue.Tineira.com/", token: true }, TARGET)).toBe(true);
  });

  it("does not confirm another host", () => {
    expect(lateUrlConfirmed("url", { url: "https://hue.example.org", token: true }, TARGET)).toBe(false);
  });

  it("does not confirm the same host on another scheme or port", () => {
    expect(lateUrlConfirmed("url", { url: "http://nas.local", token: true }, "https://nas.local")).toBe(false);
    expect(lateUrlConfirmed("url", { url: "https://nas.local:8443", token: true }, "https://nas.local")).toBe(
      false,
    );
  });

  it("does not confirm a stored url with a path", () => {
    expect(lateUrlConfirmed("url", { url: "https://hue.tineira.com/old", token: true }, TARGET)).toBe(false);
  });

  it("does not confirm an empty or malformed url", () => {
    expect(lateUrlConfirmed("url", { url: "", token: true }, TARGET)).toBe(false);
    expect(lateUrlConfirmed("url", { url: "hue.tineira.com", token: true }, TARGET)).toBe(false);
    expect(lateUrlConfirmed("url", { url: "https://", token: true }, TARGET)).toBe(false);
  });

  it("does not confirm token=0", () => {
    expect(lateUrlConfirmed("url", { url: TARGET, token: false }, TARGET)).toBe(false);
  });

  it("does not confirm without a card", () => {
    expect(lateUrlConfirmed("url", null, TARGET)).toBe(false);
  });

  it("never confirms a token timeout", () => {
    expect(lateUrlConfirmed("token", { url: TARGET, token: true }, TARGET)).toBe(false);
  });
});

/**
 * Just enough of BytePort for writeConsoleNvs. `buffered` lines are already read from USB (what
 * `peek` sees); `inflight` lines are still on their way and only show up on the next readLine.
 */
class FakePort {
  dead = false;
  written: string[] = [];
  buffered: string[] = [];
  inflight: string[] = [];

  constructor(private readonly answer: (line: string, port: FakePort) => string[]) {}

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
    this.buffered.push(...this.answer(line, this));
  }

  async readLine(timeoutMs: number): Promise<string | null> {
    const next = this.inflight.shift() ?? this.buffered.shift();
    if (next !== undefined) return next;
    if (this.dead) return null;
    await new Promise((resolve) => setTimeout(resolve, timeoutMs));
    return null;
  }
}

function run(port: FakePort) {
  return writeConsoleNvs(port as unknown as BytePort, "hsw_test", TARGET).then(
    () => null,
    (err: unknown) => err,
  );
}

describe("writeConsoleNvs", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("saves the token, then the url", async () => {
    const port = new FakePort((line) =>
      line.startsWith("HUESET token") ? ["HUEOK token"] : line.startsWith("HUESET url") ? ["HUEOK url"] : [],
    );
    const result = run(port);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toBeNull();
    expect(port.written).toEqual(["HUESET token hsw_test", `HUESET url ${TARGET}`]);
  });

  it("throws the url kind when HUEOK url never comes after HUEOK token", async () => {
    const port = new FakePort((line) => (line.startsWith("HUESET token") ? ["HUEOK token"] : []));
    const result = run(port);
    await vi.advanceTimersByTimeAsync(20_000);
    const err = await result;
    expect(err).toBeInstanceOf(HueOkTimeoutError);
    expect((err as HueOkTimeoutError).kind).toBe("url");
  });

  it("throws the token kind when HUEOK token never comes", async () => {
    const port = new FakePort(() => []);
    const result = run(port);
    await vi.advanceTimersByTimeAsync(20_000);
    const err = await result;
    expect(err).toBeInstanceOf(HueOkTimeoutError);
    expect((err as HueOkTimeoutError).kind).toBe("token");
    expect(port.written).toEqual(["HUESET token hsw_test"]);
  });

  it("throws at once when the port dies, without waiting for the deadline", async () => {
    const port = new FakePort((_line, self) => {
      self.dead = true;
      return [];
    });
    let settled = false;
    const result = run(port).finally(() => {
      settled = true;
    });
    // Only the short drain before HUESET token runs; the 8 s HUEOK wait must not.
    await vi.advanceTimersByTimeAsync(500);
    expect(settled).toBe(true);
    const err = await result;
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(HueOkTimeoutError);
    expect((err as Error).message).toBe(PORT_LOST);
  });

  it("drops a stale HUEOK token from an earlier attempt before HUESET token", async () => {
    const port = new FakePort(() => []);
    port.buffered = ["HUEOK token"];
    port.inflight = ["HUEOK token"];
    const result = run(port);
    await vi.advanceTimersByTimeAsync(20_000);
    const err = await result;
    expect(err).toBeInstanceOf(HueOkTimeoutError);
    expect((err as HueOkTimeoutError).kind).toBe("token");
  });
});
