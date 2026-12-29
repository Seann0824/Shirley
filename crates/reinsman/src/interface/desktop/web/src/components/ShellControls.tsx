import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/ui/utils";

/**
 * One compact icon button of the window chrome. The window has no title bar, so the few
 * controls that belong to the shell (collapse the sidebar, New session) live on the drag
 * strip instead of in a bar of their own.
 */
export function ShellIconButton({ label, children, active, className, ...props }: {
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

/** The sidebar collapse toggle: the one control that lives on the sidebar's drag strip. */
export function SidebarToggle({ collapsed, onToggle, className }: {
  collapsed: boolean;
  onToggle: () => void;
  className?: string;
}) {
  return (
    <ShellIconButton
      label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
      aria-expanded={!collapsed}
      aria-controls="session-sidebar"
      data-sidebar-toggle
      onClick={onToggle}
      className={className}
    >
      {collapsed ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
    </ShellIconButton>
  );
}
