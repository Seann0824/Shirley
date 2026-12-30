import { forwardRef, type Ref, type TextareaHTMLAttributes } from "react";
import { cn } from "./utils";

function TextareaImpl(
  { className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>,
  ref: Ref<HTMLTextAreaElement>,
) {
  return (
    <textarea
      ref={ref}
      className={cn(
        "w-full resize-y rounded-control border border-transparent bg-inset p-field text-body leading-relaxed text-ink outline-none transition-[background-color,border-color,box-shadow] duration-quick ease-product placeholder:text-muted hover:bg-selected focus:bg-surface focus:ring-2 focus:ring-line-focus aria-invalid:border-danger aria-invalid:focus:ring-danger aria-invalid:bg-danger-soft disabled:cursor-not-allowed disabled:opacity-45",
        className,
      )}
      {...props}
    />
  );
}

export const Textarea = forwardRef(TextareaImpl);
Textarea.displayName = "Textarea";
