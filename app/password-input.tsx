"use client";

import { useState, type InputHTMLAttributes } from "react";
import { SECONDARY_BUTTON } from "@/app/button-styles";

/**
 * A Wi-Fi password field with a Show / Hide button, the same as on the networks page.
 * Hidden by default; each field keeps its own state.
 */
export function PasswordInput({
  className,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  const [shown, setShown] = useState(false);
  return (
    <div className="flex gap-2">
      <input
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        {...props}
        type={shown ? "text" : "password"}
        className={`min-w-0 flex-1 ${className ?? ""}`}
      />
      <button
        type="button"
        className={SECONDARY_BUTTON}
        disabled={props.disabled}
        aria-label={shown ? "Hide password" : "Show password"}
        onClick={() => setShown((value) => !value)}
      >
        {shown ? "Hide" : "Show"}
      </button>
    </div>
  );
}
