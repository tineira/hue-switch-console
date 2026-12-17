// @vitest-environment jsdom
// Setup's secondary and backup form, rendered (TIN-1533 #4, TIN-1552 #3): what goes to the board
// over USB, and what happens to the typed passwords.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MoreNetworks, type SendOutcome } from "@/app/setup/more-networks";
import { buildHuenetLine, type NetSend } from "@/lib/web-setup/huenet";

afterEach(cleanup);
beforeEach(() => {
  vi.restoreAllMocks();
});

function line(role: "secondary" | "backup", ssid: string, password: string, open = false): string {
  const built = buildHuenetLine(role, ssid, password, { open });
  if (!built.ok) throw new Error(built.message);
  return built.line;
}

function setup(home: { secondary?: string | null; backup?: string | null }, outcome: SendOutcome = { sent: true }) {
  const onSend = vi.fn<(items: NetSend[]) => Promise<SendOutcome>>(async () => outcome);
  render(<MoreNetworks homeSecondary={home.secondary ?? null} homeBackup={home.backup ?? null} busy={false} onSend={onSend} />);
  const secondary = () => screen.getByRole("group", { name: /Secondary network/ });
  const backup = () => screen.getByRole("group", { name: /Backup network/ });
  return { onSend, secondary, backup };
}

const save = () => act(async () => fireEvent.click(screen.getByRole("button", { name: "Save to the switch" })));

describe("MoreNetworks: what is sent", () => {
  it("sends a role only when its password was typed: the typed backup goes, the untouched secondary doesn't", async () => {
    const { onSend, backup } = setup({ secondary: "Casa-2", backup: "Hotspot" });
    fireEvent.change(within(backup()).getByLabelText("Hotspot password"), { target: { value: "hunter22" } });
    await save();
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0][0]).toEqual([{ role: "backup", line: line("backup", "Hotspot", "hunter22"), removes: false }]);
  });

  it("sends an Open network with no password", async () => {
    const { onSend, secondary } = setup({ secondary: "Cafe" });
    fireEvent.click(within(secondary()).getByLabelText("Open network (no password)"));
    await save();
    expect(onSend.mock.calls[0][0]).toEqual([{ role: "secondary", line: line("secondary", "Cafe", "", true), removes: false }]);
  });

  it("sends nothing and says so when no password was typed", async () => {
    const { onSend } = setup({ secondary: "Casa-2", backup: "Hotspot" });
    await save();
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("Nothing to save");
  });

  it("a skipped role is not sent, and its password goes", async () => {
    const { onSend, backup } = setup({ backup: "Hotspot" });
    fireEvent.change(within(backup()).getByLabelText("Hotspot password"), { target: { value: "hunter22" } });
    await act(async () => fireEvent.click(within(backup()).getByRole("button", { name: "Skip the backup" })));
    await save();
    expect(onSend).not.toHaveBeenCalled();
    // Added again: the password typed before the skip is gone.
    await act(async () => fireEvent.click(within(backup()).getByRole("button", { name: "Add a backup network" })));
    expect((within(backup()).getByLabelText("Hotspot password") as HTMLInputElement).value).toBe("");
  });

  it("the secondary starts skipped when the home has none (no device-reported name opens it)", () => {
    const { secondary } = setup({ secondary: null, backup: null });
    expect(within(secondary()).getByRole("button", { name: "Add a secondary network" })).toBeTruthy();
    expect(within(secondary()).queryByLabelText("Password")).toBeNull();
  });
});

describe("MoreNetworks: the typed passwords", () => {
  it("are kept when nothing reached the board, and cleared once it was sent", async () => {
    const kept = setup({ backup: "Hotspot" }, { sent: false, reason: "busy" });
    const field = () => within(kept.backup()).getByLabelText("Hotspot password") as HTMLInputElement;
    fireEvent.change(field(), { target: { value: "hunter22" } });
    await save();
    expect(kept.onSend).toHaveBeenCalledTimes(1);
    expect(field().value).toBe("hunter22");
    expect(screen.getByRole("status").textContent).toBe("Setup is busy, try again.");
    cleanup();

    const sent = setup({ backup: "Hotspot" }, { sent: true });
    const sentField = () => within(sent.backup()).getByLabelText("Hotspot password") as HTMLInputElement;
    fireEvent.change(sentField(), { target: { value: "hunter22" } });
    await save();
    expect(sentField().value).toBe("");
  });

  it("removing one role clears only that role's password; the other's stays for its own save", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const { onSend, secondary, backup } = setup({ secondary: "Casa-2", backup: "Hotspot" });
    fireEvent.change(within(secondary()).getByLabelText("Password"), { target: { value: "secondpw1" } });
    fireEvent.change(within(backup()).getByLabelText("Hotspot password"), { target: { value: "hunter22" } });
    await act(async () =>
      fireEvent.click(within(secondary()).getByRole("button", { name: "Remove this network from the switch" })),
    );
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0][0]).toEqual([{ role: "secondary", line: "HUENET secondary", removes: true }]);
    expect((within(secondary()).getByLabelText("Password") as HTMLInputElement).value).toBe("");
    expect((within(backup()).getByLabelText("Hotspot password") as HTMLInputElement).value).toBe("hunter22");
  });

  it("a remove the person doesn't confirm sends nothing and keeps both", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    const { onSend, backup } = setup({ backup: "Hotspot" });
    fireEvent.change(within(backup()).getByLabelText("Hotspot password"), { target: { value: "hunter22" } });
    await act(async () => fireEvent.click(within(backup()).getByRole("button", { name: "Remove this network from the switch" })));
    expect(onSend).not.toHaveBeenCalled();
    expect((within(backup()).getByLabelText("Hotspot password") as HTMLInputElement).value).toBe("hunter22");
  });
});
