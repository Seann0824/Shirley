import { forwardRef, type InputHTMLAttributes, type Ref } from "react";
import { cn } from "./utils";
import { FIELD_CONTROL } from "./field";

/**
 * The single text input. One field language for the whole product: the shell comes from
 * `FIELD_CONTROL`, callers only add size / layout (`className`), never a second look.
 */
function InputImpl(
  { className, type = "text", ...props }: InputHTMLAttributes<HTMLInputElement>,
  ref: Ref<HTMLInputElement>,
) {
  return (
    <input
      ref={ref}
      type={type}
      className={cn(FIELD_CONTROL, "h-9 py-2", className)}
      {...props}
    />
  );
}

export const Input = forwardRef(InputImpl);
Input.displayName = "Input";
