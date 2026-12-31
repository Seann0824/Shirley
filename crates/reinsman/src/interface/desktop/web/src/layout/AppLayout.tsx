import type { ReactNode } from "react";
import { SquarePen } from "lucide-react";
import { DesktopChrome } from "@/components/DesktopChrome";
import { ShellIconButton, SidebarToggle } from "@/components/ShellControls";
import { cn } from "@/ui/utils";
import { useTrafficLightsInset } from "@/lib/window-chrome";

/**
 * Layout container: the two columns side by side — the sidebar (frame background) and the
 * **swappable page column** (canvas) — with no bar above them.
 *
 * `App.tsx` owns the state and decides which page the content area shows; this container
 * only holds the geometry — the sidebar is a permanent global column (navigation lives
 * there), and `children` is whatever page is current. The page column is
 * never scrolled as a whole: it has no corner radius and no border, so the single visual
 * seam on the left of the window is the frame/canvas color step. The sidebar is resizable
 * (drag handle on its right edge, `components/Sidebar.tsx`); the column is `min-w-0 flex-1`
 * so it simply absorbs whatever width the sidebar takes.
 *
 * There is no navigation history and no URL: the app is a single-window desktop shell with
 * no deep links, so a page switch is a plain state replacement rather than a route push.
 */
export function AppLayout({
  title,
  sidebarCollapsed,
  onToggleSidebar,
  onNewChat,
  viewTabs,
  sidebar,
  children,
}: {
  /** Session/page name — feeds the OS window title only. */
  title: string;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onNewChat: () => void;
  /** The session-level chat / trajectory switch, right after the name while collapsed. */
  viewTabs?: ReactNode;
  /** The sidebar: a global column kept mounted across every page. */
  sidebar: ReactNode;
  /** The current page — swapped, never stacked. */
  children: ReactNode;
}) {
  const trafficLights = useTrafficLightsInset();

  return (
    <DesktopChrome title={title}>
      {sidebar}
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-canvas">
        {children}
        {/* With the sidebar collapsed its drag strip is gone, so the top-left of the page column
            takes over: it drags the window and carries the two controls that would otherwise
            live in the sidebar (expand + New session) **and the session name** — the page's own
            name bar steps aside while collapsed so the row would otherwise lose the one label
            that says which conversation is open. It floats over the page instead of taking a
            row from it, so the page keeps its full height. */}
        {sidebarCollapsed && (
          <div
            className={cn(
              "absolute inset-x-0 top-0 z-20 flex h-12 items-center gap-1 pr-3 select-none",
              trafficLights ? "pl-traffic-inset" : "pl-3",
            )}
            data-tauri-drag-region
          >
            <SidebarToggle collapsed onToggle={onToggleSidebar} />
            <ShellIconButton label="New session" onClick={onNewChat}>
              <SquarePen className="size-4" />
            </ShellIconButton>
            <span data-tauri-drag-region className="min-w-0 truncate pl-2 text-body-sm text-ink">
              {title}
            </span>
            {viewTabs}
          </div>
        )}
      </div>
    </DesktopChrome>
  );
}
