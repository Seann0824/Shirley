import type { ReactNode } from "react";
import { DesktopChrome } from "@/components/DesktopChrome";

/**
 * Layout container: the frame (title bar + sidebar) plus the **swappable page column**.
 *
 * `App.tsx` owns the state and decides which page the content area shows; this container
 * only holds the geometry — the sidebar is a permanent global column (navigation lives
 * there), and `children` is whatever page is current (chat / library). The page column is
 * never scrolled as a whole and never touches the sidebar's width: it is the only rounded
 * panel in the frame, so the single visual seam on the left is its `rounded-tl-2xl` corner
 * plus the frame/canvas color step (no border lines anywhere).
 *
 * There is no navigation history and no URL: the app is a single-window desktop shell with
 * no deep links, so a page switch is a plain state replacement rather than a route push.
 */
export function AppLayout({
  title,
  projectName,
  sidebarCollapsed,
  onToggleSidebar,
  onNewChat,
  sidebar,
  children,
}: {
  /** Window title + content-area top bar text. */
  title: string;
  projectName?: string;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onNewChat: () => void;
  /** The sidebar: a global column kept mounted across every page. */
  sidebar: ReactNode;
  /** The current page (chat / library) — swapped, never stacked. */
  children: ReactNode;
}) {
  return (
    <DesktopChrome
      title={title}
      projectName={projectName}
      sidebarCollapsed={sidebarCollapsed}
      onToggleSidebar={onToggleSidebar}
      onNewChat={onNewChat}
    >
      {sidebar}
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-canvas md:rounded-tl-2xl">
        {children}
      </div>
    </DesktopChrome>
  );
}

/**
 * The content-area destinations the sidebar switches between. "chat" is the session view
 * (the default and the only one a session needs); "library" is the project's media library.
 */
export type AppPage = "chat" | "library";
