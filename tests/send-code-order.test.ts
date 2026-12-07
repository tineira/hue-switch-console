import { beforeEach, describe, expect, it, vi } from "vitest";

// sendCode with every dependency faked, to check the order of its steps.
const m = vi.hoisted(() => ({
  steps: [] as string[],
  outcome: "allowed" as "allowed" | "limited" | "failed",
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, delete: () => {} }),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/account-config", () => ({
  githubConfigured: () => false,
  googleConfigured: () => false,
  isEmailConfigured: () => true,
}));
vi.mock("@/lib/env", () => ({ isDbConfigured: () => true }));
vi.mock("@/lib/ensure-schema", () => ({ ensureSchema: async () => {} }));
vi.mock("@/lib/turnstile", () => ({ verifyTurnstile: async () => true }));
vi.mock("@/lib/email", () => ({ emailCapReached: async () => false }));
vi.mock("@/lib/auth-limits", () => ({
  clientIp: () => "203.0.113.1",
  codeCheckAllowed: async () => true,
  inviteRequestAllowed: async () => true,
  recordCodeFailed: async () => {},
  recordCodeRequest: async () => {
    m.steps.push("record");
    return m.outcome;
  },
}));
vi.mock("@/lib/signup", () => ({
  INVITE_COOKIE: "invite",
  accountStatus: async () => {
    m.steps.push("lookup");
    return "active";
  },
  isDisposableEmail: () => false,
  isValidEmail: () => true,
  normalizeEmail: (e: string) => e.trim().toLowerCase(),
  signupDecision: async () => ({ allowed: false }),
}));
vi.mock("@/lib/better-auth", () => ({
  auth: () => ({
    api: {
      sendVerificationOTP: async () => {
        m.steps.push("send");
      },
    },
  }),
}));
vi.mock("@/lib/auth", () => ({ ensureSeedUser: async () => {} }));
vi.mock("@/lib/console-settings", () => ({ currentSignupMode: async () => "invite" }));
vi.mock("@/lib/waitlist", () => ({ joinWaitlist: async () => {} }));
vi.mock("@/lib/return-path", () => ({ loginHref: () => "/login", safeReturnPath: () => "/" }));

import { sendCode } from "@/app/login/actions";

function form(email: string) {
  const f = new FormData();
  f.set("email", email);
  return f;
}

describe("sendCode (TIN-1451)", () => {
  beforeEach(() => {
    m.steps = [];
    m.outcome = "allowed";
  });

  it("records the request before looking up the account", async () => {
    const out = await sendCode({ step: "email" }, form("a@example.com"));
    expect(out).toEqual({ step: "code", email: "a@example.com" });
    expect(m.steps).toEqual(["record", "lookup", "send"]);
  });

  it("refuses a limited request without looking up the account", async () => {
    m.outcome = "limited";
    const out = await sendCode({ step: "email" }, form("a@example.com"));
    expect(out.error).toBe("Too many codes requested. Try again later.");
    expect(m.steps).toEqual(["record"]);
  });

  it("refuses with a different message when the request could not be recorded", async () => {
    m.outcome = "failed";
    const out = await sendCode({ step: "email" }, form("a@example.com"));
    expect(out.error).not.toBe("Too many codes requested. Try again later.");
    expect(out.error).toMatch(/unavailable/);
    expect(m.steps).toEqual(["record"]);
  });
});
