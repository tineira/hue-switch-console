import { afterEach, describe, expect, it } from "vitest";
import { huePair } from "@/lib/web-setup/huecmd";
import { BytePort } from "@/lib/web-setup/serial";

/**
 * Enough of a Web Serial port to feed `BytePort` in chunks. `open()` is not used:
 * it always watches the port for a few seconds before the first line can be read.
 */
class ScriptedPort {
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  readonly readable = new ReadableStream<Uint8Array>({
    start: (controller) => {
      this.controller = controller;
    },
  });
  onWrite: ((text: string) => void) | null = null;
  readonly writable = new WritableStream<Uint8Array>({
    write: (chunk) => {
      this.onWrite?.(new TextDecoder().decode(chunk));
    },
  });

  addEventListener() {}
  removeEventListener() {}
  async close() {}

  push(text: string) {
    this.controller.enqueue(new TextEncoder().encode(text));
  }
}

function readyPort(): { port: BytePort; hardware: ScriptedPort; push: (text: string) => void } {
  const hardware = new ScriptedPort();
  const port = new BytePort(hardware as unknown as SerialPort);
  const fields = port as unknown as {
    reader: ReadableStreamDefaultReader<Uint8Array> | null;
    writer: WritableStreamDefaultWriter<Uint8Array> | null;
  };
  fields.reader = hardware.readable.getReader();
  fields.writer = hardware.writable.getWriter();
  return { port, hardware, push: (text) => hardware.push(text) };
}

describe("BytePort readLine", () => {
  let open: BytePort | null = null;

  afterEach(async () => {
    await open?.close();
    open = null;
  });

  it("reads a line that arrives in two chunks", async () => {
    const { port, push } = readyPort();
    open = port;
    push("HUEOK");
    push(" pair\n");
    await expect(port.readLine(1_000)).resolves.toBe("HUEOK pair");
  });

  it("drops a fragmented stale HUEERR, then takes HUEOK pair", async () => {
    const { port, hardware, push } = readyPort();
    open = port;
    push("HUEERR");
    push(" no-wifi\n");
    hardware.onWrite = (text) => {
      if (text.startsWith("HUEPAIR")) push("HUEOK pair\n");
    };
    const result = Promise.race([
      huePair(port),
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error("Pair waited too long")), 2_000);
      }),
    ]);
    await expect(result).resolves.toBe("ok");
  });
});
