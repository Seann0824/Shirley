import { cn } from "./utils";

/**
 * Pill switch: neutral track off, brand accent on. The thumb is a filled dot that slides on
 * the shared motion scale — the same duration the rest of the product uses for a state flip.
 */
export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-6 w-10 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-quick ease-product",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink",
        checked ? "bg-accent" : "bg-line-strong",
        disabled && "pointer-events-none opacity-40",
      )}
    >
      <span
        className={cn(
          "pointer-events-none block size-4 rounded-full bg-ink shadow-card transition-transform duration-quick ease-product",
          checked ? "translate-x-5" : "translate-x-1",
        )}
      />
    </button>
  );
}
