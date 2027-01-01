/**
 * Drag-to-resize for the two docked side panels — the left `Sidebar` and the right file preview
 * sidebar (`components/ai/FilePreviewSidebar.tsx`). One implementation so both resize the same way.
 *
 * The interaction contract (identical for both panels):
 * - the seam is a focusable `role="slider"` strip whose short pill is the only thing that lights
 *   up, on hover / drag / keyboard focus — there is no permanent border, the surface colour step
 *   stays the seam;
 * - pointer capture keeps the drag alive when the pointer leaves the strip, and the body carries
 *   `col-resize` + `user-select: none` for the duration so the cursor does not flicker and text
 *   does not get selected;
 * - the width clamps into `[minWidth, max(minWidth, min(maxWidth, viewport - reservedContent))]`,
 *   so the content column can never be squeezed out, and a drag never closes the panel;
 * - ArrowLeft / ArrowRight nudge the width by `keyStep` (the handle is keyboard reachable);
 * - the width is persisted in `localStorage` and a stored width is re-clamped when the window
 *   shrinks;
 * - `resizing` lets the panel drop its width transition so the edge tracks the pointer instead of
 *   easing behind it.
 */
import * as React from "react";
import { useEffect, useRef, useState } from "react";
import { cn } from "./utils";

/**
 * Which edge of the panel the seam sits on: a right-edge seam widens the panel as the pointer
 * moves right, a left-edge seam (a right-docked panel) widens it as the pointer moves left.
 */
export type ResizeEdge = "left" | "right";

export type ResizablePanelOptions = {
  /** `localStorage` key the width survives in. */
  storageKey: string;
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
  /** Width the clamp must leave to the content column. `0` = the panel may use the whole window. */
  reservedContentPx?: number;
  /** Default `"right"`: the panel grows rightward (a left-docked panel). */
  edge?: ResizeEdge;
  /** Arrow-key step in px. */
  keyStep?: number;
};

export type ResizablePanel = {
  width: number;
  /** True while a drag is in flight — drives the pill's lit state and drops width transitions. */
  resizing: boolean;
  /** Spread onto the handle element (role / aria + pointer / keyboard handlers). */
  handleProps: React.ComponentProps<"div">;
};

const DEFAULT_KEY_STEP = 16;

/** Clamp to the allowed range, and never past what leaves the content column usable. */
function clampWidth(value: number, minWidth: number, maxWidth: number, reservedContentPx: number): number {
  const viewportMax = window.innerWidth - reservedContentPx;
  const max = Math.max(minWidth, Math.min(maxWidth, viewportMax));
  return Math.min(Math.max(value, minWidth), max);
}

/** The width state + the handle behaviour: everything a resizable panel needs but its layout. */
export function useResizablePanel({
  storageKey,
  defaultWidth,
  minWidth,
  maxWidth,
  reservedContentPx = 0,
  edge = "right",
  keyStep = DEFAULT_KEY_STEP,
}: ResizablePanelOptions): ResizablePanel {
  const readWidth = (): number => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      const parsed = raw === null ? Number.NaN : Number(raw);
      return Number.isFinite(parsed)
        ? clampWidth(parsed, minWidth, maxWidth, reservedContentPx)
        : defaultWidth;
    } catch {
      // Private mode / no storage: the width is valid for this session only.
      return defaultWidth;
    }
  };

  const [width, setWidth] = useState(readWidth);
  const [resizing, setResizing] = useState(false);
  const widthRef = useRef(width);
  useEffect(() => {
    widthRef.current = width;
  }, [width]);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  // A stored width is re-clamped whenever the window shrinks, so the panel can never eat the
  // content column (the clamp depends on the viewport).
  useEffect(() => {
    const onResize = () => {
      const clamped = clampWidth(widthRef.current, minWidth, maxWidth, reservedContentPx);
      widthRef.current = clamped;
      setWidth(clamped);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [minWidth, maxWidth, reservedContentPx]);

  const writeWidth = (value: number) => {
    try {
      window.localStorage.setItem(storageKey, String(Math.round(value)));
    } catch {
      // Private mode / no storage: the width simply does not survive the session.
    }
  };

  const commitWidth = (next: number) => {
    const clamped = clampWidth(next, minWidth, maxWidth, reservedContentPx);
    widthRef.current = clamped;
    setWidth(clamped);
    writeWidth(clamped);
  };

  const endResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setResizing(false);
    document.body.style.removeProperty("user-select");
    document.body.style.removeProperty("cursor");
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    writeWidth(widthRef.current);
  };

  const handleProps: React.ComponentProps<"div"> = {
    role: "slider",
    "aria-orientation": "vertical",
    "aria-valuenow": Math.round(width),
    "aria-valuemin": minWidth,
    "aria-valuemax": maxWidth,
    tabIndex: 0,
    onPointerDown: (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      dragRef.current = { startX: event.clientX, startWidth: widthRef.current };
      setResizing(true);
      // Suppress text selection / keep the resize cursor over the whole window while dragging.
      document.body.style.userSelect = "none";
      document.body.style.cursor = "col-resize";
    },
    onPointerMove: (event) => {
      const drag = dragRef.current;
      if (!drag) return;
      // Past the minimum the width clamps instead of collapsing, so the panel can never snap shut
      // mid-drag.
      const delta = edge === "left" ? drag.startX - event.clientX : event.clientX - drag.startX;
      commitWidth(drag.startWidth + delta);
    },
    onPointerUp: endResize,
    onPointerCancel: endResize,
    onKeyDown: (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      commitWidth(widthRef.current + (event.key === "ArrowRight" ? keyStep : -keyStep));
    },
  };

  return { width, resizing, handleProps };
}

/**
 * The seam: a transparent strip with a short pill whose centre line sits exactly on the panel
 * edge — it straddles the seam, so it has to be rendered as a sibling of the panel (the panel
 * clips its own content with `overflow-hidden`, which would cut the pill in half).
 *
 * Positioning stays with the caller (`className` / `style`); this owns the cursor, the touch
 * handling, the focus ring target and the pill.
 */
export function ResizeHandle({
  label,
  resizing,
  edge = "right",
  handleProps,
  className,
  style,
  ...rest
}: {
  label: string;
  resizing: boolean;
  edge?: ResizeEdge;
  handleProps: React.ComponentProps<"div">;
  className?: string;
  style?: React.CSSProperties;
} & Omit<React.ComponentProps<"div">, "style" | "className">) {
  return (
    <div
      {...rest}
      {...handleProps}
      aria-label={label}
      style={style}
      className={cn(
        "group absolute inset-y-0 z-30 w-2 cursor-col-resize touch-none outline-none",
        className,
      )}
    >
      {/* The pill is 4px wide and centred on the seam, so it bleeds 2px into each column. It grows
          out of its own vertical centre instead of fading in at full height, matching the
          sidebar's active-session marker. */}
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute top-1/2 h-12 w-1 -translate-y-1/2 rounded-full bg-ink/40 transition-[opacity,scale] duration-quick ease-product",
          edge === "right" ? "right-0 translate-x-1/2" : "left-0 -translate-x-1/2",
          resizing
            ? "scale-y-100 bg-ink/60 opacity-100"
            : "scale-y-50 opacity-0 group-hover:scale-y-100 group-hover:opacity-100 group-focus-visible:scale-y-100 group-focus-visible:opacity-100",
        )}
      />
    </div>
  );
}
