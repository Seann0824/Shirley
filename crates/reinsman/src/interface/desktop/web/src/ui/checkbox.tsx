import type { ReactNode } from "react";
import { cn } from "./utils";

/**
 * A labelled checkbox.
 *
 * The control is a native `<input type="checkbox">` — it keeps the keyboard contract, the
 * indeterminate state and the accessibility tree for free — but it is painted with the
 * theme's accent (`accent-accent`) instead of the browser default, which reads as a foreign
 * control in the dark theme. The label is part of the primitive so a checkbox is never
 * rendered bare.
 */
export function Checkbox({
  checked,
  onChange,
  disabled,
  children,
  className,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label
      className={cn(
        "flex items-center gap-2 text-body-sm text-ink",
        disabled && "cursor-not-allowed opacity-50",
        className,
      )}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="size-4 shrink-0 cursor-pointer accent-accent disabled:cursor-not-allowed"
      />
      <span className="min-w-0">{children}</span>
    </label>
  );
}
