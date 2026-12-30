import { useEffect, useRef, type ReactNode } from "react";
import { cn } from "./utils";

/**
 * The modal shell — the only place a `<dialog>` is spelled.
 *
 * A native `<dialog>` opened with `showModal()` is what puts the surface in the browser's
 * top layer (so a modal Select/Popover inside it keeps painting on top) and gives Esc-to-close
 * and the focus trap for free; this primitive adds the surface skin and the shared entrance
 * motion on top of it.
 *
 * `open` is controlled: the host owns the boolean, this owns the element. Backdrop clicks
 * report through `onClose` too, so "click outside" and "press Esc" are the same door.
 */
export function Dialog({
  open,
  onClose,
  labelledBy,
  className,
  children,
}: {
  open: boolean;
  onClose: () => void;
  labelledBy?: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    else if (!open && element.open) element.close();
  }, [open]);

  // Backdrop click: a click on the `<dialog>` element itself (not its content) closes it.
  // Esc is handled natively by the modal dialog and reported through `onClose`.
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const onClick = (event: MouseEvent) => {
      if (event.target === element) onClose();
    };
    element.addEventListener("click", onClick);
    return () => element.removeEventListener("click", onClick);
  }, [onClose]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={labelledBy}
      onClose={onClose}
      className={cn(
        "m-auto overflow-hidden rounded-sheet border border-line bg-canvas p-0 text-ink shadow-sheet backdrop:bg-scrim",
        "open:animate-dialog-in backdrop:animate-overlay-in",
        className,
      )}
    >
      {children}
    </dialog>
  );
}
