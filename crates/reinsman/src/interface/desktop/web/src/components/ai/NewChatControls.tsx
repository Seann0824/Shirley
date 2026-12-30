import { Check, ChevronDown, FolderKanban, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ScrollArea } from "@/ui/scroll-area";
import type { ProjectEntry } from "@/lib/bridge";
import { Button } from "@/ui/button";

/**
 * The project selector bar directly **above** the input, in the new-chat (codex-style empty
 * session) flow.
 *
 * There is no Chat / Work mode any more: Reinsman is a project-bound agent, so every session
 * belongs to a project and the selector is always present. Picking a project switches to a new
 * empty session under that project (same semantics as "new session").
 *
 * Used only in the empty-session state; this control disappears after the first message is
 * sent. All switching goes through the caller (`onSelectProject`) down to `newSession`; this
 * component holds no session state.
 */
export function NewChatControls({
  projects,
  activeProject,
  onSelectProject,
  onAddProject,
}: {
  projects: ProjectEntry[];
  activeProject: string | null;
  onSelectProject: (project: string) => void;
  onAddProject: () => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const activeName = projects.find((entry) => entry.id === activeProject)?.name ?? "Select a project";

  // Close the project dropdown on click outside / Esc.
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="new-chat-controls mb-1.5 flex w-full max-w-full items-center justify-start gap-2 px-6">
      {/* The linked-project switcher sits above the input; the menu opens downward. */}
      <div ref={rootRef} className="relative">
        <Button variant="ghost" size="xs" type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          className="flex max-w-[220px] items-center gap-1.5 rounded-control border border-line bg-surface px-field py-1.5 text-caption text-ink transition-colors hover:bg-quiet"
          onClick={() => setOpen((prev) => !prev)}>
          <FolderKanban className="size-3.5 shrink-0 text-muted" />
          <span className="min-w-0 truncate">{activeName}</span>
          <ChevronDown className="size-3.5 shrink-0 text-muted" />
        </Button>
        {open && (
          <ScrollArea
            role="menu"
            className="absolute top-full left-0 z-30 mt-1 w-56 rounded-card border border-line bg-overlay shadow-overlay"
            // The max height belongs on the **viewport**: Radix's viewport is `h-full`, so a
            // cap on the Root (auto height) would never overflow. Same as `ModelSelector`.
            viewportClassName="max-h-72 overscroll-contain p-1"
            // Radix's Root injects an inline `position: relative` that outranks the `absolute`
            // class; restore absolute positioning explicitly or the menu falls into flow.
            style={{ position: "absolute" }}
          >
            {projects.length === 0 && (
              <p className="px-2 py-1.5 text-caption text-muted">No projects yet.</p>
            )}
            {projects.map((entry) => (
              <Button variant="ghost" size="xs"  key={entry.id}
                type="button"
                role="menuitem"
                className="h-auto min-h-0 justify-start whitespace-normal active:scale-100 flex w-full items-center gap-2 rounded-control px-row-x py-row-y text-left text-body-sm text-ink transition-colors hover:bg-quiet"
                onClick={() => {
                  setOpen(false);
                  if (entry.id !== activeProject) onSelectProject(entry.id);
                }}>
                <FolderKanban className="size-3.5 shrink-0 text-muted" />
                <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                {entry.id === activeProject && <Check className="size-3.5 shrink-0 text-ink" />}
              </Button>
            ))}
            <div className="my-1 h-px bg-line" role="separator" />
            <Button variant="ghost" size="xs"  type="button"
              role="menuitem"
              className="h-auto min-h-0 justify-start whitespace-normal active:scale-100 flex w-full items-center gap-2 rounded-control px-row-x py-row-y text-left text-body-sm text-ink transition-colors hover:bg-quiet"
              onClick={() => {
                setOpen(false);
                onAddProject();
              }}>
              <Plus className="size-3.5 shrink-0 text-muted" />
              New project
            </Button>
          </ScrollArea>
        )}
      </div>
    </div>
  );
}
