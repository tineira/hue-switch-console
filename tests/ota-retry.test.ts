import { describe, expect, it } from "vitest";
import { otaRetryText } from "@/lib/ota";

// Must match both firmwares' ota.h: otaFail(..., block=true) for sha and a wrong length (TIN-1356).
describe("otaRetryText", () => {
  it("says a restart is needed after a corrupted image", () => {
    expect(otaRetryText("sha")).toBe("tries again after it restarts (turn its power off and on)");
  });

  it("names both cases for size, which the code alone cannot tell apart", () => {
    expect(otaRetryText("size")).toBe(
      "tries again after it restarts, or within about 90 minutes if the download was cut off",
    );
  });

  it("says about 90 minutes for failures the switch retries on its own", () => {
    for (const code of ["heap", "connect", "http", "write", "boot", "other", null]) {
      expect(otaRetryText(code)).toBe("tries again within about 90 minutes");
    }
  });
});
