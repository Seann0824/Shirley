import { useEffect, useState, type ReactNode } from "react";
import { Folder, PanelLeftClose, PanelLeftOpen, SquarePen } from "lucide-react";
import { cn } from "@/ui/utils";
import { useMobileLayout } from "@/lib/use-mobile-layout";
import { SettingsDialog } from "@/components/settings/SettingsDialog";

const isDesktop = "__TAURI_INTERNALS__" in window;
const isMacDesktop = isDesktop && /Mac/i.test(navigator.platform);

function IconButton({ label, children, active, className, ...props }: {
  label: string;
  children: ReactNode;
  active?: boolean;
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children">) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-control text-muted transition-colors hover:bg-selected hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:pointer-events-none disabled:opacity-30",
        active && "bg-selected text-ink",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export function DesktopChrome({
  title, projectName, sidebarCollapsed, onToggleSidebar, onNewChat, children,
}: {
  title: string;
  projectName?: string;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onNewChat: () => void;
  children: ReactNode;
}) {
  const mobile = useMobileLayout();
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!mobile || !viewport) return;
    const update = () => {
      // Pinch zoom must not resize the app or fight the user's zoom gesture.
      if (viewport.scale === 1) document.documentElement.style.setProperty("--app-height", `${viewport.height}px`);
    };
    update();
    viewport.addEventListener("resize", update);
    return () => {
      viewport.removeEventListener("resize", update);
      document.documentElement.style.removeProperty("--app-height");
    };
  }, [mobile]);
  useEffect(() => {
    document.title = `${title} — Reinsman`;
  }, [title]);

  // Fullscreen detection: in fullscreen, macOS moves the red/yellow/green traffic
  // lights to the system layer, so the title-bar left area reserved for them becomes
  // blank — collapse that gutter and let the following buttons take its place. Fullscreen
  // toggling comes with a resize (window size change), so re-check `isFullscreen()` in
  // the resize callback; non-mac / non-desktop environments (plain-browser debugging)
  // need no detection.
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    if (!isMacDesktop) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void (async () => {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      const sync = async () => {
        try {
          const next = await win.isFullscreen();
          if (!disposed) setFullscreen(next);
        } catch { /* if unavailable, treat as not fullscreen */ }
      };
      await sync();
      unlisten = await win.onResized(() => void sync());
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  return (
    <div className="app-shell flex h-dvh min-h-0 w-full flex-col overflow-hidden bg-frame">
      {/* The 48px title bar pairs with trafficLightPosition.y=26 in tauri.conf.json;
          the native y is the container inset, not the button center, so 20 would make
          the traffic lights about 6px too high. */}
      <header
        className="app-header flex h-12 shrink-0 items-center bg-frame pr-3 select-none"
        data-tauri-drag-region
      >
        {/* The left area width aligns with the sidebar (w-64 = 16rem) and carries only the
            sidebar toggle (plus New session while collapsed). No back/forward pair: the app has
            no navigation history — the content area swaps pages in place, so a history cursor
            would only ever point at the session the user just left. There is no divider tick at
            the area's right end either (the frame/canvas color step is the only seam).

            On a phone the sidebar is an overlay (no fixed alignment to keep), so the toggle must
            stay reachable even when a full-surface page is foreground — otherwise that page is a
            dead end. Every other header action lives in the sidebar on mobile, which is why the
            row stays at one button. */}
        <div
          className={cn(
            "app-header-navigation flex h-full shrink-0 items-center gap-1 overflow-hidden transition-[width] duration-200 ease-product",
            mobile
              ? "w-auto"
              : [
                  isMacDesktop && !fullscreen ? "pl-[88px]" : "pl-3",
                  sidebarCollapsed
                    ? isMacDesktop && !fullscreen ? "w-[14.25rem]" : "w-[9.5rem]"
                    : "w-64",
                ],
          )}
        >
          <IconButton label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!sidebarCollapsed} aria-controls="session-sidebar" data-sidebar-toggle onClick={onToggleSidebar}>
            {sidebarCollapsed ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
          </IconButton>
          {/* New session: shown here only when the sidebar is collapsed — when expanded, the sidebar already has an entry, avoiding duplication. */}
          {sidebarCollapsed && !mobile && (
            <IconButton label="New session" onClick={onNewChat}><SquarePen className="size-4" /></IconButton>
          )}
        </div>
        {/* Content-area top bar: just the session name (plus the project it belongs to). */}
        <div className="flex min-w-0 flex-1 items-center gap-2 self-stretch px-3" data-tauri-drag-region>
          <Folder className="size-4 shrink-0 text-muted pointer-events-none" />
          <span className="truncate text-body-sm font-medium pointer-events-none">{title}</span>
          {projectName && <span className="hidden truncate text-caption text-muted pointer-events-none md:block">{projectName}</span>}
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        {/* The frame is the title bar plus the sidebar (both `bg-frame`); the content area to
            the sidebar's right is the only rounded panel (`rounded-tl-2xl` on the page column)
            — so the top-left inner corner lets the frame color show through and the sidebar
            needs no border line of its own. Global navigation (Library above "New session",
            Settings + appearance in a compact bottom row) lives inside the sidebar; the page
            column next to it is swapped by the layout container (AppLayout), not scrolled. */}
        <div className="app-content relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
          {children}
        </div>
      </div>
      <SettingsDialog />
    </div>
  );
}
