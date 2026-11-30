import { describe, expect, it } from "vitest";
import { lateUrlConfirmed } from "@/lib/web-setup/hueset";

const TARGET = "https://hue.tineira.com";

describe("lateUrlConfirmed", () => {
  it("confirms a url timeout when HUEGET shows the target console and a token", () => {
    expect(lateUrlConfirmed("url", { url: "https://hue.tineira.com", token: true }, TARGET)).toBe(true);
    expect(lateUrlConfirmed("url", { url: "https://Hue.Tineira.com/", token: true }, TARGET)).toBe(true);
  });

  it("does not confirm another host", () => {
    expect(lateUrlConfirmed("url", { url: "https://hue.example.org", token: true }, TARGET)).toBe(false);
  });

  it("does not confirm an empty url", () => {
    expect(lateUrlConfirmed("url", { url: "", token: true }, TARGET)).toBe(false);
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
