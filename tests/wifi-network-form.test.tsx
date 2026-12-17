// @vitest-environment jsdom
// The Wi-Fi password form's lifecycle (TIN-1534 #8): the password lives only in the input, is
// cleared after a send that succeeded, kept after one that failed, and a seal that finishes after
// the form changed or closed can't touch it.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WifiNetworkForm } from "@/app/switches/wifi-network-form";

afterEach(cleanup);

type Submit = (ssid: string, password: string, isCurrent: () => boolean) => Promise<string | null>;

function renderForm(onSubmit: Submit, extra: { confirmPassword?: boolean } = {}) {
  const onCancel = vi.fn();
  const view = render(
    <WifiNetworkForm
      heading="Add a backup network"
      intro={<p>Your phone&apos;s hotspot.</p>}
      ssid="Casa"
      ssidEditable={false}
      newSsidOption={false}
      confirmPassword={extra.confirmPassword}
      submitLabel="Send to 2 switches"
      canSubmit
      onSubmit={onSubmit}
      onCancel={onCancel}
    />,
  );
  const password = screen.getByLabelText("Password for Casa") as HTMLInputElement;
  const repeat = extra.confirmPassword ? (screen.getByLabelText("Type it again") as HTMLInputElement) : null;
  return { ...view, password, repeat, onCancel };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe("WifiNetworkForm: the password field", () => {
  it("hands the typed password to onSubmit and clears it after a send that succeeded", async () => {
    const onSubmit = vi.fn<Submit>(async () => null);
    const { password } = renderForm(onSubmit);
    fireEvent.change(password, { target: { value: "hunter22" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send to 2 switches" }));
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toBe("Casa");
    expect(onSubmit.mock.calls[0][1]).toBe("hunter22");
    expect(password.value).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the password and shows the problem when the send failed", async () => {
    const onSubmit = vi.fn<Submit>(async () => "Couldn't send it");
    const { password } = renderForm(onSubmit);
    fireEvent.change(password, { target: { value: "hunter22" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send to 2 switches" }));
    });
    expect(password.value).toBe("hunter22");
    expect(screen.getByRole("alert").textContent).toBe("Couldn't send it");
  });

  it("clears both fields when the two passwords don't match, and sends nothing", async () => {
    const onSubmit = vi.fn<Submit>(async () => null);
    const { password, repeat } = renderForm(onSubmit, { confirmPassword: true });
    fireEvent.change(password, { target: { value: "hunter22" } });
    fireEvent.change(repeat!, { target: { value: "hunter23" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send to 2 switches" }));
    });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(password.value).toBe("");
    expect(repeat!.value).toBe("");
    expect(screen.getByRole("alert").textContent).toContain("don't match");
  });

  it("leaves the detached input empty once the form unmounts", () => {
    const { password, unmount } = renderForm(vi.fn<Submit>(async () => null));
    fireEvent.change(password, { target: { value: "hunter22" } });
    unmount();
    expect(password.value).toBe("");
  });

  it("a seal that finishes after Cancel sees isCurrent() false and changes nothing on the form", async () => {
    const reply = deferred<string | null>();
    let isCurrent: (() => boolean) | null = null;
    const onSubmit = vi.fn<Submit>((_ssid, _password, current) => {
      isCurrent = current;
      return reply.promise;
    });
    const { password, onCancel } = renderForm(onSubmit);
    fireEvent.change(password, { target: { value: "hunter22" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send to 2 switches" }));
    });
    expect(screen.getByRole("button", { name: "Sealing and sending…" })).toBeTruthy();
    expect(isCurrent!()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalled();
    expect(isCurrent!()).toBe(false);
    expect(password.value).toBe("");
    // The late answer is an error: had it applied, the form would show it and stop being busy.
    await act(async () => {
      reply.resolve("Couldn't send it");
      await reply.promise;
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Sealing and sending…" })).toBeTruthy();
  });

  it("typing while a seal runs makes that seal stale", async () => {
    const reply = deferred<string | null>();
    let isCurrent: (() => boolean) | null = null;
    const { password } = renderForm((_s, _p, current) => {
      isCurrent = current;
      return reply.promise;
    });
    fireEvent.change(password, { target: { value: "hunter22" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send to 2 switches" }));
    });
    fireEvent.change(password, { target: { value: "hunter222" } });
    expect(isCurrent!()).toBe(false);
    await act(async () => {
      reply.resolve(null);
      await reply.promise;
    });
    // A stale success does not clear what the person typed since.
    expect(password.value).toBe("hunter222");
  });
});
