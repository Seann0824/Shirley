import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "./utils";

/**
 * A compact metadata label (type / status / confidence / domain …).
 *
 * Tags are for *reading*: they are never interactive, never carry a border by default and
 * always take their colour from the design tokens. `default` is the neutral filled step,
 * `muted` recedes (quiet background, muted ink), `accent` marks the live/selected state and
 * `danger` marks something that needs attention.
 */
export const tagVariants = cva(
  "inline-flex w-fit max-w-full shrink-0 items-center gap-1 overflow-hidden rounded-full px-2 py-0.5 font-utility text-label whitespace-nowrap [&_svg]:pointer-events-none [&_svg]:size-3",
  {
    variants: {
      variant: {
        default: "bg-selected text-ink",
        muted: "bg-quiet text-muted",
        accent: "bg-accent/15 text-accent",
        danger: "bg-danger/15 text-danger-ink",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

export function Tag({
  className,
  variant = "default",
  ...props
}: ComponentProps<"span"> & VariantProps<typeof tagVariants>) {
  return (
    <span
      data-slot="tag"
      data-variant={variant}
      className={cn(tagVariants({ variant }), className)}
      {...props}
    />
  );
}
