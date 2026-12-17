// Removing a switch or Bridge on Switches (NEW-C): each refusal lane 1's routes answer has its
// own line, and none says "doesn't exist" for a switch that is there.

import { describe, expect, it } from "vitest";
import { removeErrorText } from "@/lib/remove-text";

describe("removeErrorText", () => {
  it("names each refusal", () => {
    expect(removeErrorText("busy", "Kitchen")).toBe("The console is busy with Kitchen. Try again in a moment.");
    expect(removeErrorText("switch_blocked", "Kitchen")).toBe("Kitchen is blocked, so it can't be removed. Link it to the console again in Setup first.");
    expect(removeErrorText("invalid_origin", "Kitchen")).toBe(
      "Could not remove Kitchen: the console didn't accept it from this page. Reload the page.",
    );
    expect(removeErrorText("bridge_has_switches", "Home")).toBe("Home still has switches. Remove them first.");
    expect(removeErrorText(undefined, "Kitchen")).toBe("Could not remove Kitchen. Try again.");
  });
});
