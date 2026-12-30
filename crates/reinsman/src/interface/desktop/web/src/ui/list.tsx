import type { ComponentProps, ReactNode } from "react";
import { cn } from "./utils";

/**
 * A vertical list of rows (`List`) and its row primitive (`ListItem`).
 *
 * Rows carry no borders and no reserved action space — separation is the colour step alone:
 * the selected row is `bg-selected`, hover is `bg-quiet`. Passing `onSelect` turns the row
 * into a full-width button (keyboard + focus ring included); omitting it renders a plain
 * `<li>` for read-only lists (e.g. source paths).
 */

export function List({ className, ...props }: ComponentProps<"ul">) {
  return (
    <ul
      data-slot="list"
      className={cn("flex min-w-0 flex-col gap-0.5", className)}
      {...props}
    />
  );
}

export function ListItem({
  selected = false,
  onSelect,
  className,
  children,
  ...props
}: Omit<ComponentProps<"button">, "type" | "onClick" | "className" | "children"> & {
  selected?: boolean;
  onSelect?: () => void;
  className?: string;
  children: ReactNode;
}) {
  if (!onSelect) {
    return <li className={cn("min-w-0", className)}>{children}</li>;
  }
  return (
    <li className="min-w-0">
      <button
        type="button"
        data-slot="list-item"
        data-selected={selected || undefined}
        aria-current={selected ? "true" : undefined}
        onClick={onSelect}
        className={cn(
          "flex w-full cursor-pointer items-center gap-2 rounded-control px-3 py-2 text-left text-body-sm text-ink transition-interactive hover:bg-quiet focus-visible:ring-2 focus-visible:ring-ink/35 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas focus-visible:outline-none",
          selected && "bg-selected",
          className,
        )}
        {...props}
      >
        {children}
      </button>
    </li>
  );
}
