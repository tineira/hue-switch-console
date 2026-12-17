// Switches' sync refreshes (TIN-1363): an answer that arrives after a newer one was applied is
// dropped, so a slow interval refresh can't rewind the next check-in or the config status.

import { describe, expect, it } from "vitest";
import { replyOrder } from "@/lib/reply-order";

type Snapshot = { next_poll_at: string };

/** The page's apply step, as workspace.tsx does it: an answer is shown only if accepted. */
function page() {
  const order = replyOrder();
  let shown: Snapshot | null = null;
  return {
    start: () => order.start(),
    answer: (n: number, snapshot: Snapshot) => {
      if (order.accept(n)) shown = snapshot;
    },
    shown: () => shown,
  };
}

describe("replyOrder", () => {
  it("an interval refresh answered after a newer post-save refresh can't rewind the snapshot", () => {
    const p = page();
    const interval = p.start(); // slow
    const afterSave = p.start();
    p.answer(afterSave, { next_poll_at: "10:30:30" });
    p.answer(interval, { next_poll_at: "10:30:00" });
    expect(p.shown()).toEqual({ next_poll_at: "10:30:30" });
  });

  it("answers in order are all applied", () => {
    const p = page();
    const a = p.start();
    p.answer(a, { next_poll_at: "1" });
    const b = p.start();
    p.answer(b, { next_poll_at: "2" });
    expect(p.shown()).toEqual({ next_poll_at: "2" });
  });

  it("a newer answer still lands after an older one was applied, and a repeat is dropped", () => {
    const order = replyOrder();
    const a = order.start();
    const b = order.start();
    expect(order.accept(a)).toBe(true);
    expect(order.accept(b)).toBe(true);
    expect(order.accept(b)).toBe(false);
    expect(order.accept(a)).toBe(false);
  });
});
