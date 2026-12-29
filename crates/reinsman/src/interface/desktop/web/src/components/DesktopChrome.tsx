import { useEffect, type ReactNode } from "react";
import { SettingsDialog } from "@/components/settings/SettingsDialog";

/**
 * The window shell: a plain left/right layout — the sidebar column on the left, the page
 * column on the right, both full height. There is **no persistent top bar**: the window has
 * no global title/command row, and nothing is rendered above the two columns.
 *
 * What the window still needs from its chrome moved into the columns themselves: the
 * `data-tauri-drag-region` strip lives on the sidebar's own top row (and, while the sidebar
 * is collapsed, floats at the top-left of the page column), and the macOS traffic lights
 * float over the sidebar's top gutter. `document.title` is the only place left where a
 * session/page name is shown (the OS-level window title).
 */
export function DesktopChrome({ title, children }: {
  /** Session or page name — feeds the OS window title only, nothing is rendered from it here. */
  title: string;
  children: ReactNode;
}) {
  useEffect(() => {
    document.title = `${title} — Reinsman`;
  }, [title]);

  return (
    <div className="app-shell relative flex h-dvh min-h-0 w-full overflow-hidden bg-frame">
      {children}
      <SettingsDialog />
    </div>
  );
}
