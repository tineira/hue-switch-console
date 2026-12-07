import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A recording database: each statement is logged with its values, and `fake.answer` decides
// what it returns (or throws).
type Call = { text: string; values: unknown[] };
const fake = vi.hoisted(() => ({
  calls: [] as Call[],
  answer: (() => []) as (c: Call) => unknown[],
}));
vi.mock("@/lib/sql", () => ({
  sql: () => async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const call = { text: strings.join("?").replace(/\s+/g, " ").trim(), values };
    fake.calls.push(call);
    return fake.answer(call);
  },
}));

import { codeRequestWithinLimits, recordCodeRequest } from "@/lib/auth-limits";

// Counts include the request being decided (it is recorded before the counts are read).
const first = { email15m: 1, ipHour: 1, accountDay: 0 };

describe("codeRequestWithinLimits (sign-in and change-email codes)", () => {
  it("allows a first request", () => {
    expect(codeRequestWithinLimits(first)).toBe(true);
  });

  it("allows the third request for an address in 15 minutes and refuses the fourth", () => {
    expect(codeRequestWithinLimits({ ...first, email15m: 3, ipHour: 3 })).toBe(true);
    expect(codeRequestWithinLimits({ ...first, email15m: 4, ipHour: 4 })).toBe(false);
  });

  it("refuses the eleventh request from an IP in an hour", () => {
    expect(codeRequestWithinLimits({ ...first, ipHour: 10 })).toBe(true);
    expect(codeRequestWithinLimits({ ...first, ipHour: 11 })).toBe(false);
  });

  it("refuses the sixth new-address request from one account in 24 hours", () => {
    expect(codeRequestWithinLimits({ ...first, accountDay: 5 })).toBe(true);
    expect(codeRequestWithinLimits({ ...first, accountDay: 6 })).toBe(false);
  });
});

const kind = (c: Call) => c.text.split(" ")[0];

/** Answers like a database holding `counts` rows (this request included); `fail` throws on that statement. */
function database(counts: { email15m: number; ip_hour: number; account_day: number }, fail?: string) {
  fake.answer = (c) => {
    if (kind(c) === fail) throw new Error(`${fail} failed`);
    if (kind(c) === "insert") return [{ id: "42" }];
    if (kind(c) === "select") return [counts];
    return [];
  };
}

describe("recordCodeRequest", () => {
  beforeEach(() => {
    fake.calls = [];
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("records the request before counting, and keeps an allowed request", async () => {
    database({ email15m: 1, ip_hour: 1, account_day: 0 });
    await expect(recordCodeRequest("a@example.com", "203.0.113.1")).resolves.toBe("allowed");
    expect(fake.calls.map(kind)).toEqual(["insert", "select"]);
    expect(fake.calls[0]!.text).toContain("insert into code_requests");
    expect(fake.calls[0]!.text).toContain("returning id");
    expect(fake.calls[0]!.values).toEqual(["a@example.com", "203.0.113.1", null]);
    expect(fake.calls[1]!.text).toContain("from code_requests");
  });

  it("deletes the row it inserted when a limit refuses the request", async () => {
    database({ email15m: 4, ip_hour: 4, account_day: 0 });
    await expect(recordCodeRequest("a@example.com", "203.0.113.1")).resolves.toBe("limited");
    expect(fake.calls.map(kind)).toEqual(["insert", "select", "delete"]);
    expect(fake.calls[2]!.text).toContain("delete from code_requests where id = ?");
    expect(fake.calls[2]!.values).toEqual(["42"]);
  });

  it("refuses with the failure outcome when the insert throws, and deletes nothing", async () => {
    database({ email15m: 1, ip_hour: 1, account_day: 0 }, "insert");
    await expect(recordCodeRequest("a@example.com", "203.0.113.1")).resolves.toBe("failed");
    expect(fake.calls.map(kind)).toEqual(["insert"]);
  });

  it("refuses with the failure outcome when the count throws, and deletes the row", async () => {
    database({ email15m: 1, ip_hour: 1, account_day: 0 }, "select");
    await expect(recordCodeRequest("a@example.com", "203.0.113.1")).resolves.toBe("failed");
    expect(fake.calls.map(kind)).toEqual(["insert", "select", "delete"]);
    expect(fake.calls[2]!.values).toEqual(["42"]);
  });

  it("refuses with the failure outcome when deleting a refused request throws", async () => {
    database({ email15m: 4, ip_hour: 1, account_day: 0 }, "delete");
    await expect(recordCodeRequest("a@example.com", "203.0.113.1")).resolves.toBe("failed");
    expect(fake.calls.map(kind)).toEqual(["insert", "select", "delete"]);
  });

  it("works without an IP or an account", async () => {
    database({ email15m: 1, ip_hour: 0, account_day: 0 });
    await expect(recordCodeRequest("a@example.com", null)).resolves.toBe("allowed");
    expect(fake.calls[0]!.values).toEqual(["a@example.com", null, null]);
  });

  it("records the account and applies its daily limit", async () => {
    database({ email15m: 1, ip_hour: 1, account_day: 6 });
    await expect(recordCodeRequest("new@example.com", null, "user-1")).resolves.toBe("limited");
    expect(fake.calls[0]!.values).toEqual(["new@example.com", null, "user-1"]);
    expect(fake.calls[1]!.values).toContain("user-1");
    expect(fake.calls.map(kind)).toEqual(["insert", "select", "delete"]);
  });
});
