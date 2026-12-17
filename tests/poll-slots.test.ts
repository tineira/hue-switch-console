import { describe, expect, it } from "vitest";
import {
  POLL_FAST_SEC,
  POLL_MIN_SEC,
  POLL_SLOT_SEC,
  POLL_SPREAD_SEC,
  alignedPollSec,
  pollSecFor,
  slotOffsetSec,
} from "@/lib/config-sync";

const MAC = "AA:BB:CC:DD:EE:01";
const at = (iso: string) => Date.parse(iso);
const nextPollMs = (nowMs: number, mac: string) => nowMs + alignedPollSec(nowMs, mac) * 1000;

describe("slotOffsetSec", () => {
  it("is fixed per MAC and inside the spread", () => {
    expect(slotOffsetSec(MAC)).toBe(slotOffsetSec(MAC));
    for (let i = 0; i < 500; i++) {
      const mac = `AA:BB:CC:DD:${(i >> 8).toString(16).padStart(2, "0")}:${(i & 255).toString(16).padStart(2, "0")}`.toUpperCase();
      const offset = slotOffsetSec(mac);
      expect(Number.isInteger(offset)).toBe(true);
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(offset).toBeLessThan(POLL_SPREAD_SEC);
    }
  });

  it("spreads switches across the minute", () => {
    const offsets = new Set<number>();
    for (let i = 0; i < 200; i++) offsets.add(slotOffsetSec(`AA:BB:CC:DD:EE:${i.toString(16).padStart(2, "0")}`));
    expect(offsets.size).toBeGreaterThan(40);
  });
});

describe("alignedPollSec", () => {
  it("lands on the next :00 or :30 plus the switch's offset", () => {
    const offset = slotOffsetSec(MAC);
    // Whole seconds round up, so a fractional now lands under 1 s after the target.
    const now = at("2026-12-03T10:07:13.400Z");
    const target = at("2026-12-03T10:30:00Z") + offset * 1000;
    expect(nextPollMs(now, MAC)).toBeGreaterThanOrEqual(target);
    expect(nextPollMs(now, MAC)).toBeLessThan(target + 1000);
    const later = at("2026-12-03T10:41:00Z");
    expect(nextPollMs(later, MAC)).toBe(at("2026-12-03T11:00:00Z") + offset * 1000);
  });

  it("skips a slot closer than the firmware's minimum", () => {
    const offset = slotOffsetSec(MAC);
    const slot = at("2026-12-03T10:30:00Z") + offset * 1000;
    const justBefore = slot - 10_000;
    expect(nextPollMs(justBefore, MAC)).toBe(slot + POLL_SLOT_SEC * 1000);
    expect(alignedPollSec(justBefore, MAC)).toBe(POLL_SLOT_SEC + 10);
    // Polling right at its slot (the normal case) waits a whole slot.
    expect(alignedPollSec(slot, MAC)).toBe(POLL_SLOT_SEC);
  });

  it("is never exactly the fast poll: a slot exactly 30 s away waits 31 s", () => {
    const slot = at("2026-12-03T10:30:00Z") + slotOffsetSec(MAC) * 1000;
    expect(alignedPollSec(slot - 30_000, MAC)).toBe(POLL_FAST_SEC + 1);
    expect(alignedPollSec(slot - 30_001, MAC)).toBe(31);
    expect(alignedPollSec(slot - 29_999, MAC)).toBe(POLL_SLOT_SEC + 30);
  });

  it("always answers a whole number the firmware accepts (30–3600 s)", () => {
    const start = at("2026-12-03T00:00:00Z");
    for (let s = 0; s < 2 * POLL_SLOT_SEC; s += 7) {
      for (const ms of [0, 1, 999]) {
        const sec = alignedPollSec(start + s * 1000 + ms, MAC);
        expect(Number.isInteger(sec)).toBe(true);
        expect(sec).toBeGreaterThanOrEqual(POLL_MIN_SEC);
        expect(sec).toBeLessThanOrEqual(POLL_SLOT_SEC + POLL_MIN_SEC);
      }
    }
  });

  it("puts every switch in the same minute of the slot", () => {
    const now = at("2026-12-03T10:07:13Z");
    const slot = at("2026-12-03T10:30:00Z");
    for (let i = 0; i < 100; i++) {
      const mac = `AA:BB:CC:DD:EE:${i.toString(16).padStart(2, "0")}`.toUpperCase();
      const next = nextPollMs(now, mac);
      expect(next).toBeGreaterThanOrEqual(slot);
      expect(next).toBeLessThan(slot + POLL_SPREAD_SEC * 1000);
    }
  });

  it("realigns a switch whose timer ran early or late", () => {
    const slot = at("2026-12-03T10:30:00Z") + slotOffsetSec(MAC) * 1000;
    const next = slot + POLL_SLOT_SEC * 1000;
    expect(nextPollMs(slot - 3_000, MAC)).toBe(next);
    expect(nextPollMs(slot + 4_000, MAC)).toBe(next);
  });
});

describe("pollSecFor", () => {
  const idle = { hasConfig: true, editingUntil: null, behind: false, mac: MAC };
  const now = at("2026-12-03T10:07:13Z");

  it("polls fast without a config, while editing, and while behind", () => {
    expect(pollSecFor({ ...idle, hasConfig: false, now })).toBe(POLL_FAST_SEC);
    expect(pollSecFor({ ...idle, editingUntil: "2026-12-03T10:20:00Z", now })).toBe(POLL_FAST_SEC);
    expect(pollSecFor({ ...idle, behind: true, now })).toBe(POLL_FAST_SEC);
  });

  it("uses the aligned slot when idle, including after the editing window ends", () => {
    expect(pollSecFor({ ...idle, now })).toBe(alignedPollSec(now, MAC));
    expect(pollSecFor({ ...idle, editingUntil: "2026-12-03T10:00:00Z", now })).toBe(alignedPollSec(now, MAC));
  });
});
