import {
  Archive,
  ChevronDown,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Loader2,
  MoreHorizontal,
  MessageSquarePlus,
  Pencil,
  Pin,
  Moon,
  Settings2,
  Sun,
  PinOff,
  Plus,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/collapsible";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "@/ui/context-menu";
import { ScrollArea } from "@/ui/scroll-area";
import { HoverScrollLabel } from "@/ui/hover-scroll-label";
import { cn } from "@/ui/utils";
import { openSettings } from "@/components/settings/SettingsDialog";
import { SidebarToggle } from "@/components/ShellControls";
import { useTrafficLightsInset } from "@/lib/window-chrome";
import { getThemeMode, resolveTheme, setThemeMode, THEME_CHANGE_EVENT, type ThemeMode } from "@/lib/theme";
import type { ProjectEntry, SessionEntry } from "@/lib/bridge";
import { SESSIONS_CHANGED_EVENT } from "@/lib/session-events";

/**
 * One compact icon button of the sidebar's bottom row (Settings / appearance). The other
 * destinations are rows in the list itself.
 */
function NavButton({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-control transition-interactive focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink",
        active ? "bg-selected text-ink" : "text-muted hover:bg-selected hover:text-ink",
      )}
    >
      {children}
    </button>
  );
}

/**
 * Appearance toggle. Reads the shared theme module the settings dialog writes, so switching
 * here and switching there can never disagree.
 */
function AppearanceButton() {
  const [mode, setMode] = useState<ThemeMode>(() => getThemeMode());
  useEffect(() => {
    const sync = () => setMode(getThemeMode());
    window.addEventListener(THEME_CHANGE_EVENT, sync);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, sync);
  }, []);
  const dark = resolveTheme(mode) === "dark";
  return (
    <NavButton
      label={dark ? "Switch to light appearance" : "Switch to dark appearance"}
      onClick={() => setThemeMode(dark ? "light" : "dark")}
    >
      {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
    </NavButton>
  );
}

/**
 * Left sidebar: multi-project + session navigation.
 *
 * Structure (top to bottom):
 * 1. **NewChat**: always-visible "new session" (acting on the current context: a project
 *    session or a Chat session).
 * 2. **Pinned**: manually pinned sessions, aggregated across projects (local
 *    `localStorage` only; not synced / persisted). Pinned sessions are removed from the
 *    Projects list so they appear exactly once.
 * 4. **Projects**: associated workspace directories — **each project is a collapsible
 *    group**, expanding to its sessions.
 * 5. **Bottom row**: Settings / appearance — two compact icon buttons (not a full-width
 *    navigation bar). There is no Home destination and no separate icon rail; this sidebar is
 *    the only left column.
 *
 * There is no "Recent" aggregation: sessions live under their project (and Pinned), so the
 * same session is never listed twice.
 *
 * **Interaction**: session rows surface common actions as inline icons (hidden by default,
 * shown on hover / focus); everything else still goes through the context menu:
 * - Session row hover: a `pin` icon (pin / unpin, always shown when pinned) and a `more`
 *   (...) icon (opens the same menu as right-click).
 * - Session row right-click: pin / unpin, rename, delete (with in-menu confirmation).
 * - Project row right-click: rename, archive (with in-menu confirmation); the "Projects"
 *   group header row has an always-visible `+` (new project).
 *
 * All data and actions come from the Rust side's `ProjectRegistry` / `SessionCatalog` /
 * `SessionManager` (sharing the same `<root>/.reinsman/sessions` as the TUI); the frontend
 * holds no session state; "pin" and "collapse" are purely frontend position markers
 * (localStorage).
 *
 * "Remove project" = **archive**: no disk data deleted, only a flag set; archived
 * projects are not shown in the sidebar.
 */

const PINNED_STORAGE_KEY = "reinsman.desktop.pinned-sessions";
/** Collapse state (stored per project id, local only). */
const COLLAPSED_STORAGE_KEY = "reinsman.desktop.collapsed-projects";
/** Collapse state of the "Projects" group header (local only). */
const COLLAPSED_PROJECTS_KEY = "reinsman.desktop.collapsed-projects-group";
/**
 * Project session paging: show at most this many rows first, then load another page per
 * "Show more" click. Long-history projects otherwise push every other project out of view.
 */
const PROJECT_SESSION_INITIAL = 5;
const PROJECT_SESSION_PAGE = 10;

function readStringArray(key: string): string[] {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function writeStringArray(key: string, values: string[]) {
  try {
    window.localStorage.setItem(key, JSON.stringify(values));
  } catch {
    // Silently degrade when localStorage is unavailable (private mode, etc.): state is valid for this session only.
  }
}

function readBool(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeBool(key: string, value: boolean) {
  try {
    window.localStorage.setItem(key, value ? "1" : "0");
  } catch {
    // Silently degrade when localStorage is unavailable (private mode, etc.): state is valid for this session only.
  }
}

/** Sidebar width (px) — the drag handle writes it, the toggle restores it when expanding. */
const SIDEBAR_WIDTH_KEY = "reinsman.desktop.sidebar-width";
/** Default = the old fixed `w-64` (16rem), so an untouched install looks unchanged. */
const SIDEBAR_DEFAULT_WIDTH = 256;
/** Lower bound of the drag / keyboard range: dragging past it clamps here.
 *  A drag never collapses the sidebar — collapsing is the toggle's job only. */
const SIDEBAR_MIN_WIDTH = 208;
/** Hard upper bound; the content column keeps at least `SIDEBAR_RESERVED_CONTENT_PX`. */
const SIDEBAR_MAX_WIDTH = 420;
const SIDEBAR_RESERVED_CONTENT_PX = 360;
/** Arrow-key step on the (focusable) resize handle. */
const SIDEBAR_KEY_STEP = 16;

/** Clamp to the allowed range, and never beyond what leaves the content column usable. */
function clampSidebarWidth(width: number): number {
  const viewportMax = window.innerWidth - SIDEBAR_RESERVED_CONTENT_PX;
  const max = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, viewportMax));
  return Math.min(Math.max(width, SIDEBAR_MIN_WIDTH), max);
}

function readSidebarWidth(): number {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_WIDTH_KEY);
    const parsed = raw === null ? Number.NaN : Number(raw);
    return Number.isFinite(parsed) ? clampSidebarWidth(parsed) : SIDEBAR_DEFAULT_WIDTH;
  } catch {
    return SIDEBAR_DEFAULT_WIDTH;
  }
}

function writeSidebarWidth(width: number) {
  try {
    window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(Math.round(width)));
  } catch {
    // Silently degrade when localStorage is unavailable (private mode, etc.): state is valid for this session only.
  }
}

/**
 * Human-readable session title.
 *
 * `SessionEntry.label` falls back to the session **name** on the Rust side
 * (`read_title(name).unwrap_or(name)`), and the name is a file stem / timestamp id. Showing it
 * verbatim gives a row that reads like `20250612-093015` — i.e. "the pinned session has no
 * name". The first user message (`preview`) is the only reliably meaningful text, so use it
 * as the fallback before degrading to a placeholder.
 */
function sessionDisplayLabel(entry: Pick<SessionEntry, "label" | "preview" | "name">): string {
  const label = entry.label.trim();
  if (label && label !== entry.name) return label;
  const preview = entry.preview.trim().replace(/\s+/g, " ");
  if (preview) return preview;
  if (label) return label; // custom-less but still the identity; better than nothing for a named session
  return "Untitled session";
}

/**
 * Split a pin key into its `(project, name)` parts.
 *
 * The key is `${project}::${name}`. A project id is a filesystem path (which may itself contain
 * `::` only in pathological cases) while a session name is a file stem, so the project/name
 * boundary is the **last** separator.
 */
function splitPinKey(key: string): { project: string; name: string } | null {
  const sep = key.lastIndexOf("::");
  if (sep <= 0) return null;
  const project = key.slice(0, sep);
  const name = key.slice(sep + 2);
  return project && name ? { project, name } : null;
}

/**
 * Drop the old source namespace from a stored project id / pin key.
 *
 * Values written before the multi-source view was removed carry a `local::` or `cloud::`
 * prefix (`local::<id>`, and `local::<id>::<name>` for a pin key). The cloud ones point at a
 * source that no longer exists, so they are dropped; the local prefix is stripped so the id
 * matches the plain project id the Rust side reports today.
 */
function migrateStoredId(value: string): string[] {
  if (value.startsWith("cloud::")) return [];
  return [value.startsWith("local::") ? value.slice("local::".length) : value];
}

/** A project group: project metadata + its sessions (the current project passed from App decides whether to fetch). */
type ProjectGroup = {
  entry: ProjectEntry;
  sessions: SessionEntry[];
};

export function Sidebar({
  projects,
  activeProject,
  current,
  onAddProject,
  onEditProject,
  onRenameProject,
  onArchiveProject,
  onSelect,
  onNew,
  onRename,
  onDelete,
  onMove,
  collapsed = false,
  chatProjectIds = [],
  projectsLoading = false,
  onCurrentTitleChange,
  onSetCollapsed,
  className,
}: {
  /** Active projects (non-archived), most recently opened first. */
  projects: ProjectEntry[];
  /** Current foreground project id (null if none). */
  activeProject: string | null;
  /** Current session name (null if none). */
  current: string | null;
  onAddProject: () => void;
  /** Open the "Edit project" dialog (rename + manage source folders). */
  onEditProject: (entry: ProjectEntry) => void;
  onRenameProject: (id: string, name: string) => void;
  onArchiveProject: (id: string) => void;
  /** Select a session: session names are unique only within a project, so `project` is included. */
  onSelect: (project: string, name: string) => void;
  onNew: (project: string) => void;
  /** Rename a session (located by project + name). */
  onRename: (project: string, name: string, title: string) => void;
  /** Delete a session (located by project + name). */
  onDelete: (project: string, name: string) => void;
  /** Move a session to another project (located by project + name). */
  onMove: (project: string, name: string, targetProject: string) => void;
  /** Collapsed: hidden entirely (width zero), expanded via the top toolbar. */
  collapsed?: boolean;
  /** Pseudo project id hosting the "no associated project" Chat sessions (`__chat__`). */
  chatProjectIds?: string[];
  /** True until the first `listProjects` round-trip has answered. The list area is masked
   *  while it is true, so an empty list is never mistaken for "you have no projects yet". */
  projectsLoading?: boolean;
  onCurrentTitleChange: (title: string) => void;
  /** Collapse / expand the sidebar — the toggle lives on the sidebar's own drag strip. */
  onSetCollapsed: (collapsed: boolean) => void;
  className?: string;
}) {
  const trafficLights = useTrafficLightsInset();
  // Resizable width (persisted locally, like the collapse flag). `resizing` turns the collapse
  // transition off so the edge tracks the pointer instead of easing behind it.
  const [width, setWidth] = useState(() => readSidebarWidth());
  const [resizing, setResizing] = useState(false);
  const widthRef = useRef(width);
  widthRef.current = width;
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  // A stored width is re-clamped whenever the window shrinks, so the sidebar can never eat the
  // content column (the clamp in `clampSidebarWidth` depends on the viewport).
  useEffect(() => {
    const onResize = () => setWidth(clampSidebarWidth(widthRef.current));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const commitWidth = (next: number) => {
    const clamped = clampSidebarWidth(next);
    widthRef.current = clamped;
    setWidth(clamped);
    writeSidebarWidth(clamped);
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
    writeSidebarWidth(widthRef.current);
  };
  // Session list per project (cached by project id; App does not hold it). All loaded projects share one poll.
  const [sessionsByProject, setSessionsByProject] = useState<Record<string, SessionEntry[]>>({});
  const aliveRef = useRef(true);
  const [pinned, setPinned] = useState<string[]>(() => readStringArray(PINNED_STORAGE_KEY).flatMap(migrateStoredId));
  // Collapsed project ids (all expanded by default).
  const [collapsedProjects, setCollapsedProjects] = useState<string[]>(() => readStringArray(COLLAPSED_STORAGE_KEY).flatMap(migrateStoredId));
  // Collapse state of group headers (expanded by default).
  const [projectsCollapsed, setProjectsCollapsed] = useState(() => readBool(COLLAPSED_PROJECTS_KEY));
  // Rename target (project id or session name) and draft value.
  const [editingProject, setEditingProject] = useState<string | null>(null);
  const [editingSession, setEditingSession] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  // Session name awaiting delete confirmation (in-menu confirmation to avoid accidental deletion).
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  // Key of the session whose "move to project" submenu is open (`project::name`).
  const [movingSession, setMovingSession] = useState<string | null>(null);
  // Project id awaiting archive confirmation (in-menu confirmation).
  const [confirmingArchive, setConfirmingArchive] = useState<string | null>(null);
  // Per-project visible session count (by project id; absent = PROJECT_SESSION_INITIAL).
  const [sessionLimits, setSessionLimits] = useState<Record<string, number>>({});

  // Each project shows its own sessions (session names are unique only within a project).
  const groups: ProjectGroup[] = projects.map((entry) => ({
    entry,
    sessions: sessionsByProject[entry.id] ?? [],
  }));
  const currentTitle =
    (() => {
      const entry = (sessionsByProject[activeProject ?? ""] ?? []).find((item) => item.name === current);
      return entry ? sessionDisplayLabel(entry) : "";
    })();
  useEffect(() => onCurrentTitleChange(currentTitle), [currentTitle, onCurrentTitleChange]);

  // Unified list: chat pseudo project + all projects (session names are unique only within a project).
  // **Pinned projects are included even when they are no longer in the active project list** (archived /
  // deleted): a pinned row must stay resolvable, otherwise the
  // session disappears entirely (it is filtered out of the Projects group and never rendered in Pinned).
  const pinnedProjectIds = pinned.map((key) => splitPinKey(key)?.project ?? "");
  const projectIdsKey = [...new Set([...chatProjectIds, ...projects.map((entry) => entry.id), ...pinnedProjectIds])]
    .filter((id): id is string => Boolean(id))
    .join("\n");
  useEffect(() => {
    aliveRef.current = true;
    const ids = projectIdsKey ? projectIdsKey.split("\n") : [];
    if (ids.length === 0) {
      return () => {
        aliveRef.current = false;
      };
    }
    const load = async () => {
      let bridge: Awaited<ReturnType<typeof import("@/lib/bridge").agentBridge>>;
      try {
        const { agentBridge } = await import("@/lib/bridge");
        bridge = await agentBridge();
      } catch {
        return; // bridge unavailable: keep the previous result.
      }
      // Per-project tolerance: one unreachable project (archived / deleted project) must not
      // blank out **every** project's session list. A failed project keeps its previous cached
      // list instead of being dropped.
      //
      // Each project commits as soon as its own answer arrives (never `Promise.allSettled` +
      // one setState): the slowest project used to hold the whole column hostage.
      await Promise.all(
        ids.map(async (id) => {
          try {
            const list = await bridge.listSessions(id);
            if (!aliveRef.current) return;
            setSessionsByProject((prev) =>
              JSON.stringify(prev[id]) === JSON.stringify(list) ? prev : { ...prev, [id]: list },
            );
          } catch {
            // keep the previous cached list for this project
          }
        }),
      );
    };
    void load();
    // Push instead of poll: reload when something changed (see `session-events.ts`), plus a
    // throttled refresh when the window regains focus (another interface may have written).
    let timer: number | undefined;
    const schedule = () => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        if (aliveRef.current) void load();
      }, 150);
    };
    const onChanged = () => schedule();
    const onFocus = () => schedule();
    window.addEventListener(SESSIONS_CHANGED_EVENT, onChanged);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      aliveRef.current = false;
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener(SESSIONS_CHANGED_EVENT, onChanged);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [projectIdsKey]);

  // Pin key = `project::name`: session names are unique only within a project, so a bare
  // name would collide across projects (and make pinned entries unfindable).
  const togglePin = (key: string) => {
    setPinned((prev) => {
      const next = prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key];
      writeStringArray(PINNED_STORAGE_KEY, next);
      return next;
    });
  };

  const toggleCollapsed = (project: string) => {
    setCollapsedProjects((prev) => {
      const next = prev.includes(project)
        ? prev.filter((item) => item !== project)
        : [...prev, project];
      writeStringArray(COLLAPSED_STORAGE_KEY, next);
      return next;
    });
  };

  const toggleProjectsCollapsed = () => {
    setProjectsCollapsed((prev) => {
      writeBool(COLLAPSED_PROJECTS_KEY, !prev);
      return !prev;
    });
  };

  const submitSessionRename = (project: string, name: string) => {
    const title = editValue.trim();
    if (title) onRename(project, name, title);
    setEditingSession(null);
  };

  const submitProjectRename = (id: string) => {
    const name = editValue.trim();
    if (name) onRenameProject(id, name);
    setEditingProject(null);
  };

  const removeEntry = (project: string, name: string) => {
    onDelete(project, name);
    setConfirmingDelete(null);
  };

  const moveEntry = (project: string, name: string, targetProject: string) => {
    onMove(project, name, targetProject);
    setMovingSession(null);
    setConfirmingDelete(null);
  };

  // Pinned: aggregate across every loaded project (and Chat) — a pinned session may live in
  // any project. Order follows the pin insertion order; keys are `project::name`.
  //
  // A pinned row must never silently vanish: when its project's session list has not been
  // loaded yet (archived project, a list that failed to refresh) the
  // row is rendered with a placeholder entry so unpinning / re-opening stays possible instead
  // of the session disappearing into nothing (the Projects group already filters it out).
  const pinnedEntries = pinned
    .map((key) => {
      const parsed = splitPinKey(key);
      if (!parsed) return null;
      const { project, name } = parsed;
      const entry = (sessionsByProject[project] ?? []).find((item) => item.name === name);
      return { project, name, entry: entry ?? null };
    })
    .filter((item): item is { project: string; name: string; entry: SessionEntry | null } => item !== null)
    .map(({ project, name, entry }) => ({
      project,
      entry: entry ?? {
        name,
        // Deliberately empty: `sessionDisplayLabel` then falls through to the placeholder
        // instead of printing the raw session id as if it were a title.
        label: "",
        preview: "",
        modified_ms: 0,
        turns: 0,
        running: false,
      },
    }));
  const projectNameById: Record<string, string> = Object.fromEntries(
    projects.map((entry) => [entry.id, entry.name]),
  );

  // Candidates for "move to project": the Chat pseudo project + all projects (excluding the source project).
  const moveTargets = [
    ...chatProjectIds.map((id) => ({ id, name: "Chat" })),
    ...projects.map((entry) => ({ id: entry.id, name: entry.name })),
  ];

  /** Session row context menu: pin / rename / move to project / delete (with confirmation). */
  const sessionMenu = (entry: SessionEntry, group: "pinned" | "project", project: string) => {
    // Edit state / delete confirmation are located by `project::name` — session names are unique only within a project.
    const key = `${project}::${entry.name}`;
    const isPinned = group === "pinned" || pinned.includes(`${project}::${entry.name}`);
    const isConfirming = confirmingDelete === key;
    return (
      <>
        <ContextMenuItem
          icon={isPinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
          onSelect={() => togglePin(`${project}::${entry.name}`)}
        >
          {isPinned ? "Unpin" : "Pin"}
        </ContextMenuItem>
        <ContextMenuItem
          icon={<Pencil className="size-3.5" />}
          onSelect={() => {
            setEditingSession(key);
            setEditValue(entry.label);
          }}
        >
          Rename
        </ContextMenuItem>
        {moveTargets.some((target) => target.id !== project) && (
          <>
            <ContextMenuItem
              icon={<FolderInput className="size-3.5" />}
              closeOnSelect={false}
              onSelect={() => setMovingSession(movingSession === key ? null : key)}
            >
              Move to project…
            </ContextMenuItem>
            {movingSession === key &&
              moveTargets
                .filter((target) => target.id !== project)
                .map((target) => (
                  <ContextMenuItem
                    key={target.id}
                    icon={<Folder className="size-3.5" />}
                    onSelect={() => moveEntry(project, entry.name, target.id)}
                  >
                    {target.name}
                  </ContextMenuItem>
                ))}
          </>
        )}
        <ContextMenuSeparator />
        {isConfirming ? (
          <ContextMenuItem
            icon={<Trash2 className="size-3.5" />}
            tone="danger"
            onSelect={() => removeEntry(project, entry.name)}
          >
            Confirm delete?
          </ContextMenuItem>
        ) : (
          <ContextMenuItem
            icon={<Trash2 className="size-3.5" />}
            tone="danger"
            closeOnSelect={false}
            onSelect={() => setConfirmingDelete(key)}
          >
            Delete
          </ContextMenuItem>
        )}
      </>
    );
  };

  const renderRow = (
    entry: SessionEntry,
    group: "pinned" | "project",
    project: string,
    projectName?: string,
  ) => {
    // The active state requires the same project and session name — session names are unique only within a project.
    const active = project === activeProject && entry.name === current;
    const isEditing = editingSession === `${project}::${entry.name}`;
    const isPinned = group === "pinned" || pinned.includes(`${project}::${entry.name}`);
    const displayLabel = sessionDisplayLabel(entry);
    // Inline actions: pin (pin/unpin) and more (same menu as right-click, housing
    // rename/delete). Hidden by default, shown on hover or focus; a pinned pin stays
    // visible to indicate the state.
    const actions = (open: (event: React.MouseEvent) => void) => (
      // Absolutely positioned + faded in: while the actions were `hidden`, revealing them
      // on hover shrank the label and re-wrapped the title. The overlay keeps the row
      // geometry fixed; the actions stay an overlay revealed on hover / focus.
      <div
        data-session-actions
        className="pointer-events-none absolute inset-y-0 right-1.5 flex translate-x-1 items-center gap-0.5 opacity-0 transition-interactive group-hover:pointer-events-auto group-hover:translate-x-0 group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:translate-x-0 group-focus-within:opacity-100"
      >
        <button
          type="button"
          aria-label="More actions"
          title="More actions"
          className="flex size-6 shrink-0 items-center justify-center rounded-control text-muted transition-interactive hover:bg-selected hover:text-ink"
          onClick={(event) => {
            event.stopPropagation();
            open(event);
          }}
        >
          <MoreHorizontal className="size-3.5" />
        </button>
        <button
          type="button"
          aria-label={isPinned ? "Unpin" : "Pin"}
          title={isPinned ? "Unpin" : "Pin"}
          className="flex size-6 shrink-0 items-center justify-center rounded-control text-muted transition-interactive hover:bg-selected hover:text-ink"
          onClick={(event) => {
            event.stopPropagation();
            togglePin(`${project}::${entry.name}`);
          }}
        >
          {/* Pinned uses the solid Pin (same position); unpinned uses PinOff to hint that pinning is available. */}
          {isPinned ? <Pin className="size-3.5" /> : <PinOff className="size-3.5" />}
        </button>
      </div>
    );
    return (
      <ContextMenu
        key={`${project}::${entry.name}`}
        menu={sessionMenu(entry, group, project)}
        className={cn(
          "group relative flex h-8 animate-row-in items-center gap-1.5 rounded-control pr-2 pl-rail-indent transition-interactive",
          active ? "bg-selected" : "hover:bg-quiet active:bg-selected",
        )}
      >
        {(open) => (
          <>
            {/* Active marker: grows out of the row's vertical centre instead of appearing at
                full height, so moving between sessions reads as motion rather than a repaint. */}
            <span
              aria-hidden
              className={cn(
                "pointer-events-none absolute top-1/2 left-1.5 h-4 w-0.5 -translate-y-1/2 rounded-full bg-ink/40 transition-[opacity,scale] duration-quick ease-product",
                active ? "scale-y-100 opacity-100" : "scale-y-50 opacity-0",
              )}
            />
            {isEditing ? (
              <input
                autoFocus
                value={editValue}
                className="min-w-0 flex-1 animate-field-in rounded-control bg-inset px-2 py-1 text-body-sm text-ink outline-none"
                onChange={(event) => setEditValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") submitSessionRename(project, entry.name);
                  if (event.key === "Escape") {
                    event.stopPropagation();
                    setEditingSession(null);
                  }
                }}
                onBlur={() => setEditingSession(null)}
              />
            ) : (
              <>
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  onClick={() => {
                    if (!active) onSelect(project, entry.name);
                  }}
                >
                  <HoverScrollLabel
                    text={displayLabel}
                    className={cn("session-row-label flex-1 text-body-sm text-ink", active && "font-medium")}
                  />
                  {projectName && (
                    <span className="max-w-[72px] shrink-0 truncate text-caption text-muted">
                      {projectName}
                    </span>
                  )}
                  {entry.running && (
                    <Loader2 className="size-3.5 shrink-0 animate-spin text-muted" aria-label="Running" />
                  )}
                </button>
                {actions(open)}
              </>
            )}
          </>
        )}
      </ContextMenu>
    );
  };

  return (
    <>
    <aside
      id="session-sidebar"
      aria-label="Projects and sessions"
      data-session-sidebar
      aria-hidden={collapsed || undefined}
      className={cn(
        // `visibility` is transitioned on purpose: it flips discretely, so the panel stays
        // painted until the width collapse finishes, and turns visible immediately on expand.
        // The width itself is inline (`width` state) so the drag handle can drive it; the
        // transition is dropped while resizing, otherwise the edge would ease behind the pointer.
        // The sidebar sits on the frame background and carries no border line: the page column
        // has no corner radius either, so the only seam is the frame/canvas color step.
        "session-sidebar relative flex h-full shrink-0 flex-col overflow-hidden bg-frame",
        !resizing && "transition-[width,opacity,visibility] duration-slow ease-product",
        collapsed ? "pointer-events-none invisible opacity-0" : "opacity-100",
        className,
      )}
      style={{ width: collapsed ? 0 : width }}
    >
      {/* Window drag strip: the window has no title bar of its own (`titleBarStyle: "Overlay"`),
          so this row does both jobs — it reserves the gutter the macOS traffic lights float over
          (`pl-traffic-inset`) and it drags the window everywhere else. The collapse toggle is the only
          control that lives here, and it sits at the row's right end (the traffic-light gutter is
          the left end, so the strip reads as a two-ended `justify-between` row — the gutter is a
          padding, not a child, so `justify-between` alone would leave the toggle at the start). */}
      <div
        data-tauri-drag-region
        className={cn(
          "flex h-12 shrink-0 items-center justify-end pr-2 select-none",
          trafficLights ? "pl-traffic-inset" : "pl-3",
        )}
      >
        <SidebarToggle collapsed={collapsed} onToggle={() => onSetCollapsed(!collapsed)} />
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
      <ScrollArea type="scroll" className="min-h-0 flex-1" viewportClassName="px-2 pt-2 pb-3">
        <div className="mb-2 flex flex-col gap-0.5">
          <button
            type="button"
            className="flex h-9 w-full items-center gap-2 rounded-control px-2 text-body-sm hover:bg-selected"
            onClick={() => {
              // New Chat = Codex-style empty session: create a lazy empty session in the current context (project or Chat).
              if (activeProject) onNew(activeProject);
              else if (chatProjectIds.length) onNew(chatProjectIds[0]);
              else onAddProject();
            }}
          >
            <MessageSquarePlus className="size-4 text-muted" />New session
          </button>
        </div>
        {/* Pinned: manually pinned sessions, aggregated across projects (ChatGPT-Work-style
            "Pinned" block above Projects). Order follows pin insertion order. */}
        {pinnedEntries.length > 0 && (
          <section className="mb-3">
            <div className="flex h-7 items-center px-2">
              <span className="min-w-0 truncate text-[0.875rem] font-normal text-muted">Pinned</span>
            </div>
            <div role="listbox" aria-label="Pinned sessions" className="flex flex-col gap-0.5">
              {pinnedEntries.map(({ project, entry }) =>
                renderRow(
                  entry,
                  "pinned",
                  project,
                  chatProjectIds.includes(project) ? undefined : projectNameById[project],
                ),
              )}
            </div>
          </section>
        )}
        {/* Projects: associated directories. **Group header collapsible**, and each project is collapsible too. */}
        <section className="mb-3">
          <Collapsible open={!projectsCollapsed} onOpenChange={toggleProjectsCollapsed}>
            <ContextMenu
              menu={
                <ContextMenuItem
                  icon={<FolderPlus className="size-3.5" />}
                  onSelect={onAddProject}
                >
                  New project
                </ContextMenuItem>
              }
            >
              <div className="group flex h-7 items-center gap-1 px-2">
                <CollapsibleTrigger className="flex min-w-0 flex-1 items-center gap-1 text-left">
                  <span className="min-w-0 truncate text-[0.875rem] font-normal text-muted transition-interactive group-hover:text-ink">
                    Projects
                  </span>
                  {/* One chevron rotated by state: swapping two icons pops, a rotation reads
                      as "the group opened". */}
                  <ChevronDown
                    className={cn(
                      "size-3.5 shrink-0 text-muted transition-transform duration-base ease-product",
                      projectsCollapsed && "-rotate-90",
                    )}
                  />
                </CollapsibleTrigger>
                <button
                  type="button"
                  aria-label="New project"
                  title="New project"
                  data-session-reveal
                  className="flex size-6 shrink-0 items-center justify-center rounded-control text-muted opacity-0 transition-interactive group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-selected hover:text-ink"
                  onClick={onAddProject}
                >
                  <Plus className="size-3.5" />
                </button>
              </div>
            </ContextMenu>
            <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-disclosure-close data-[state=open]:animate-disclosure-open">
              <div className="flex flex-col gap-1">
                {groups.length === 0 && !projectsLoading && (
                  <p className="px-2 py-1.5 text-caption text-muted">No projects yet. Right-click "Projects" to create one.</p>
                )}
                {groups.map(({ entry }) => {
                  const isCollapsed = collapsedProjects.includes(entry.id);
                  const isEditing = editingProject === entry.id;
                  // Unpinned sessions first paginated to `PROJECT_SESSION_INITIAL`, growing by
                  // `PROJECT_SESSION_PAGE` per "Show more"; the pinned ones are hidden here anyway.
                  const projectSessions = (groups.find((group) => group.entry.id === entry.id)?.sessions ?? [])
                    .filter((session) => !pinned.includes(`${entry.id}::${session.name}`));
                  const visibleProjectSessions = projectSessions.slice(
                    0,
                    sessionLimits[entry.id] ?? PROJECT_SESSION_INITIAL,
                  );
                  const isConfirming = confirmingArchive === entry.id;
                  const projectMenu = (
                    <>
                      <ContextMenuItem
                        icon={<Settings2 className="size-3.5" />}
                        onSelect={() => onEditProject(entry)}
                      >
                        Edit project
                      </ContextMenuItem>
                      <ContextMenuItem
                        icon={<Pencil className="size-3.5" />}
                        onSelect={() => {
                          setEditingProject(entry.id);
                          setEditValue(entry.name);
                        }}
                      >
                        Rename
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                      {isConfirming ? (
                        <ContextMenuItem
                          icon={<Archive className="size-3.5" />}
                          tone="danger"
                          onSelect={() => {
                            onArchiveProject(entry.id);
                            setConfirmingArchive(null);
                          }}
                        >
                          Confirm archive?
                        </ContextMenuItem>
                      ) : (
                        <ContextMenuItem
                          icon={<Archive className="size-3.5" />}
                          tone="danger"
                          closeOnSelect={false}
                          onSelect={() => setConfirmingArchive(entry.id)}
                        >
                          Archive
                        </ContextMenuItem>
                      )}
                    </>
                  );
                  return (
                    <Collapsible
                      key={entry.id}
                      open={!isCollapsed}
                      onOpenChange={() => toggleCollapsed(entry.id)}
                    >
                      <ContextMenu menu={projectMenu}>
                        <div className="group flex h-8 items-center gap-1 rounded-control px-2 transition-interactive hover:bg-quiet">
                          {isEditing ? (
                            <input
                              autoFocus
                              value={editValue}
                              className="min-w-0 flex-1 animate-field-in rounded-control bg-inset px-2 py-1 text-body-sm text-ink outline-none"
                              onChange={(event) => setEditValue(event.target.value)}
                              onKeyDown={(event) => {
                                if (event.key === "Enter") submitProjectRename(entry.id);
                                if (event.key === "Escape") {
                                  event.stopPropagation();
                                  setEditingProject(null);
                                }
                              }}
                              onBlur={() => setEditingProject(null)}
                            />
                          ) : (
                            <CollapsibleTrigger
                              className="flex min-w-0 flex-1 items-center gap-1 text-left"
                              title={entry.path}
                            >
                              {/* Expand/collapse share the same folder icon position, switching with state (no arrow). */}
                              <span className="relative flex size-3.5 shrink-0 items-center justify-center text-muted">
                                <Folder
                                  className={cn(
                                    "absolute size-3.5 transition-interactive",
                                    isCollapsed ? "scale-100 opacity-100" : "scale-75 opacity-0",
                                  )}
                                />
                                <FolderOpen
                                  className={cn(
                                    "absolute size-3.5 transition-interactive",
                                    isCollapsed ? "scale-75 opacity-0" : "scale-100 opacity-100",
                                  )}
                                />
                              </span>
                              <span className="min-w-0 flex-1 truncate text-body-sm text-ink">
                                {entry.name}
                              </span>
                            </CollapsibleTrigger>
                          )}
                          {!isEditing && (
                            <button
                              type="button"
                              aria-label={`New session in "${entry.name}"`}
                              title="New session"
                              data-session-reveal
                              className="flex size-6 shrink-0 items-center justify-center rounded-control text-muted opacity-0 transition-interactive group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-selected hover:text-ink"
                              onClick={(event) => {
                                event.stopPropagation();
                                onNew(entry.id);
                              }}
                            >
                              <Plus className="size-3.5" />
                            </button>
                          )}
                        </div>
                      </ContextMenu>
                      <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-disclosure-close data-[state=open]:animate-disclosure-open">
                        <div
                          role="listbox"
                          aria-label={`Sessions of ${entry.name}`}
                          className="mt-0.5 flex flex-col gap-0.5"
                        >
                          {visibleProjectSessions.length === 0 ? (
                            <p className="px-2 py-1.5 text-caption text-muted">No sessions yet.</p>
                          ) : (
                            <>
                              {visibleProjectSessions.map((session) => renderRow(session, "project", entry.id))}
                              {visibleProjectSessions.length < projectSessions.length && (
                                <button
                                  type="button"
                                  className="flex h-8 animate-row-in items-center rounded-control pr-2 pl-rail-indent text-left text-body-sm text-muted transition-interactive hover:bg-quiet hover:text-ink"
                                  onClick={() =>
                                    setSessionLimits((prev) => ({
                                      ...prev,
                                      [entry.id]: (prev[entry.id] ?? PROJECT_SESSION_INITIAL) + PROJECT_SESSION_PAGE,
                                    }))
                                  }
                                >
                                  Show more
                                  <span className="ml-1 text-caption">
                                    ({projectSessions.length - visibleProjectSessions.length})
                                  </span>
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </CollapsibleContent>
                    </Collapsible>
                  );
                })}
              </div>
            </CollapsibleContent>
          </Collapsible>
        </section>

      </ScrollArea>
      {/* First-load mask: the project list read is still on its way. Covering the list keeps
          the placeholder honest -- before this the sidebar rendered "No projects yet" for the
          whole first-load window. */}
      {projectsLoading && (
        <div
          className="pointer-events-none absolute inset-0 flex flex-col items-center gap-2 bg-surface/70 pt-16 backdrop-blur-[1px]"
          aria-live="polite"
          aria-busy="true"
        >
          <Loader2 className="size-4 animate-spin text-muted" />
          <span className="text-caption text-muted">Loading projects…</span>
        </div>
      )}
      </div>
      {/* Bottom row: Settings and the appearance toggle — two compact icon buttons, not a
          full-width navigation bar. */}
      <div className="flex shrink-0 items-center gap-1 px-2 pb-2 pt-1">
        <NavButton
          label="Settings"
          onClick={() => openSettings("general")}
        >
          <Settings2 className="size-4" />
        </NavButton>
        <AppearanceButton />
      </div>
    </aside>
    {/* Resize handle: an invisible strip filling the sidebar's last 8px, plus a short vertical
        pill whose centre line sits exactly on the sidebar's right edge — it straddles the seam,
        so the handle is rendered as a sibling of the aside (the aside clips its own content with
        `overflow-hidden`, which would cut the pill in half). The pill is the only thing that
        lights up on hover / drag / keyboard focus; there is no permanent border, the frame /
        canvas color step remains the seam. Pointer capture keeps the drag alive when the pointer
        leaves the strip; dragging narrower than SIDEBAR_MIN_WIDTH clamps at that width (it no
        longer collapses the sidebar). */}
    {!collapsed && (
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        aria-valuenow={Math.round(width)}
        aria-valuemin={SIDEBAR_MIN_WIDTH}
        aria-valuemax={SIDEBAR_MAX_WIDTH}
        tabIndex={0}
        data-sidebar-resizer
        style={{ left: width }}
        className="group absolute inset-y-0 z-30 w-2 -translate-x-full cursor-col-resize touch-none outline-none"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          dragRef.current = { startX: event.clientX, startWidth: widthRef.current };
          setResizing(true);
          // Suppress text selection / keep the resize cursor over the whole window while dragging.
          document.body.style.userSelect = "none";
          document.body.style.cursor = "col-resize";
        }}
        onPointerMove={(event) => {
          const drag = dragRef.current;
          if (!drag) return;
          // Past the minimum the width clamps (`clampSidebarWidth`) instead of collapsing, so
          // the sidebar can never snap shut mid-drag.
          commitWidth(drag.startWidth + (event.clientX - drag.startX));
        }}
        onPointerUp={endResize}
        onPointerCancel={endResize}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          commitWidth(
            widthRef.current + (event.key === "ArrowRight" ? SIDEBAR_KEY_STEP : -SIDEBAR_KEY_STEP),
          );
        }}
      >
        {/* The pill is 4px wide and centred on the strip's right edge (= the sidebar edge), so it
            bleeds 2px into each column. It grows out of its own vertical centre instead of
            fading in at full height, matching the sidebar's active-session marker. */}
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute top-1/2 right-0 h-12 w-1 translate-x-1/2 -translate-y-1/2 rounded-full bg-ink/40 transition-[opacity,scale] duration-quick ease-product",
            resizing
              ? "scale-y-100 bg-ink/60 opacity-100"
              : "scale-y-50 opacity-0 group-hover:scale-y-100 group-hover:opacity-100 group-focus-visible:scale-y-100 group-focus-visible:opacity-100",
          )}
        />
      </div>
    )}
    </>
  );
}
