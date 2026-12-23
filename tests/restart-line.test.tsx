// @vitest-environment jsdom
// What Switches says about a restart (contract #125), and which switches it offers it for.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RestartConfirm, RestartLine } from "@/app/switches/restart-line";
import { restartCapable } from "@/lib/restart";

afterEach(cleanup);

const AT = "2026-12-23T13:00:00.000Z";
const MS = Date.parse(AT);

function line(props: { requestedAt?: string | null; restartedAt?: string | null; until?: string | null; now?: number }) {
  const onCancel = vi.fn();
  const { container } = render(
    <RestartLine
      requestedAt={props.requestedAt ?? null}
      restartedAt={props.restartedAt ?? null}
      checkInUntil={props.until ?? null}
      nowMs={props.now ?? MS}
      busy={false}
      cancelling={false}
      onCancel={onCancel}
    />,
  );
  return { text: container.textContent, onCancel };
}

describe("RestartLine", () => {
  it("waits for the next check-in, with Cancel", () => {
    const { text, onCancel } = line({ requestedAt: AT, until: "in about 18 min" });
    expect(text).toContain("Restarts at its next check-in (in about 18 min).");
    fireEvent.click(screen.getByRole("button", { name: "Cancel restart" }));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("says it restarted for an hour, then nothing", () => {
    expect(line({ restartedAt: AT, now: MS + 5 * 60_000 }).text).toBe("Restarted 5 min ago.");
    cleanup();
    expect(line({ restartedAt: AT, now: MS + 60 * 60_000 }).text).toBe("");
    cleanup();
    expect(line({}).text).toBe("");
  });
});

describe("RestartConfirm", () => {
  it("says when it happens", () => {
    const confirm = (until: string | null) =>
      render(<RestartConfirm name="Terraza" checkInUntil={until} busy={false} onCancel={() => {}} onConfirm={() => {}} />)
        .container.textContent;
    expect(confirm("in about 18 min")).toContain("Restart Terraza? It restarts at its next check-in, in about 18 min,");
    cleanup();
    expect(confirm(null)).toContain("up to an hour away");
  });
});

describe("restartCapable", () => {
  it("needs firmware that takes it and a known start", () => {
    const row = (product: string, firmware: string | null, boot: string | null = "9f2c01ab") => ({ product, firmware, boot });
    expect(restartCapable(row("round", "0.20.0"))).toBe(true);
    expect(restartCapable(row("simple", "0.12.0"))).toBe(true);
    expect(restartCapable(row("round", "0.19.1"))).toBe(false);
    expect(restartCapable(row("simple", "0.11.0"))).toBe(false);
    expect(restartCapable(row("round", null))).toBe(false);
    expect(restartCapable(row("other", "9.0.0"))).toBe(false);
    expect(restartCapable(row("round", "0.20.0", null))).toBe(false);
  });
});
