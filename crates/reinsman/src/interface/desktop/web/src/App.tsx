import { useCallback, useEffect, useRef, useState } from "react";
import { AppLayout, type AppPage } from "@/layout/AppLayout";
import {
  AiConversationTranscript,
  type AiTranscriptMessage,
} from "@/components/ai/AiConversationTranscript";
import { AiChatComposer } from "@/components/ai/AiChatComposer";
import { ComposerAttachments, attachmentsFromMessage, restoreUserMessage, splitMessageReferences } from "@/components/ai/ChatAttachments";
import { AssetUrlProvider } from "@/components/ai/RenderParts";
import { ModelSelector } from "@/components/ai/ModelSelector";
import { VoiceInputButton } from "@/components/ai/VoiceInputButton";
import { ComposerAddMenu } from "@/components/ai/ComposerAddMenu";
import { Sidebar } from "@/components/Sidebar";
import { notifySessionsChanged, PROJECTS_CHANGED_EVENT } from "@/lib/session-events";
import { EditProjectDialog } from "@/components/ai/EditProjectDialog";
import { LibraryPage } from "@/pages/library/LibraryPage";
import { ChatPage } from "@/pages/chat/ChatPage";
import { BrandReveal } from "@/components/ai/BrandReveal";
import { FileMentionPopover } from "@/lib/file-mentions/FileMentionPopover";
import {
  MentionEditor,
  type MentionEditorHandle,
} from "@/lib/file-mentions/MentionEditor";
import { useFileMentionSearch } from "@/lib/file-mentions/useFileMentionSearch";
import { useSkillSlashSearch } from "@/lib/slash/useSkillSlashSearch";
import { useVoiceInput } from "@/lib/useVoiceInput";
import { SkillSlashPopover } from "@/lib/slash/SkillSlashPopover";
import { CHIP_TOKEN, stripTokens } from "@/lib/file-mentions/editor-dom";
import type { FileReference } from "@/lib/file-mentions/types";
import {
  agentBridge,
  projectSource,
  splitProject,
  tagProject,
  type DataSource,
  type ProjectEntry,
  type SessionSubscription,
} from "@/lib/bridge";
import type { AgentEventWire, SessionSnapshot, StateSnapshotWire, TaskViewWire, UsageWire } from "@/types/wire";
import type { AiSegment, AiToolExecution } from "@/types/ai";
import { cn } from "@/ui/utils";
import { MOBILE_LAYOUT_QUERY, useMobileLayout } from "@/lib/use-mobile-layout";
import { emptyView, viewKey, type AppMode, type PendingTurn, type SessionView } from "@/lib/session-view";

let messageSeq = 0;
const nextId = () => `m${++messageSeq}`;

/** Index of a message by id; falls back to the end (append) when not found. */
function indexOfMessage(messages: AiTranscriptMessage[], id: string | undefined): number {
  if (id == null) return messages.length;
  const index = messages.findIndex((message) => String(message.id) === String(id));
  return index < 0 ? messages.length : index;
}

/** Sidebar collapse preference (local UI state only; not synced / persisted). */
const SIDEBAR_STORAGE_KEY = "reinsman.desktop.sidebar-collapsed";

function readBool(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? fallback : raw === "1";
  } catch {
    return fallback;
  }
}

function writeBool(key: string, value: boolean) {
  try {
    window.localStorage.setItem(key, value ? "1" : "0");
  } catch {
    // Silently degrade when localStorage is unavailable (private mode, etc.): state is valid for this session only.
  }
}

/** Auto-collapse the sidebar when the viewport is narrower than this (256px sidebar + 760px content no longer fits). */
const SIDEBAR_AUTO_COLLAPSE_PX = 900;

/** Fixed chat-area width (`max-w-190` = 190 x 4px = 760px), used to compute the left gutter available for the minimap. */
const CHAT_MAX_WIDTH_PX = 760;
/** Minimap position: 12px from the `main` left edge (`left-3`). */
const MINIMAP_LEFT_PX = 12;
/** Minimap width: 40px (`w-10`). */
const MINIMAP_WIDTH_PX = 40;

/**
 * Pseudo project id for Chat mode (aligned with Rust `shell.rs::CHAT_PROJECT_ID`).
 *
 * Chat mode is **not associated with any user project**, but reuses the same
 * project-scoped commands: the backend routes this id to the runtime under
 * `<config_dir>/reinsman/chat`, so the frontend needs no separate contract for Chat —
 * session / model / file / skill commands just pass `project = __chat__` as usual.
 */
const CHAT_PROJECT_ID = "__chat__";

/**
 * Does this reference contribute media to the turn (rather than a workspace path)?
 *
 * Two payload shapes are "attachable": a pasted image (`data:` URL, in hand) and an
 * uploaded library entry (an artifact id the harness resolves). Everything else — file /
 * dir / skill — is a path the model reads itself.
 */
const isAttachable = (reference: FileReference): boolean =>
  reference.kind === "image" || reference.kind === "media";

export function App() {
  // One view per session (background sessions are kept too, so switching back does not lose them), keyed by `project::session`.
  const [views, setViews] = useState<Record<string, SessionView>>({});
  // Project list (active) and current project.
  const [projects, setProjects] = useState<ProjectEntry[]>([]);
  // Project being edited in the "Edit project" dialog (rename + source folders); null = closed.
  const [editingProjectEntry, setEditingProjectEntry] = useState<ProjectEntry | null>(null);
  /** Which page the content area shows. A plain state swap, not a route: the desktop shell
   *  has no URLs and no navigation history. */
  const [page, setPage] = useState<AppPage>("chat");
  const [activeProject, setActiveProject] = useState<string | null>(null);
  const [sessionName, setSessionName] = useState<string | null>(null);
  // Which runtime a NEW send / new chat targets. Existing projects & sessions keep their own
  // source (encoded in the namespaced project id `local::<id>` / `cloud::<id>`); this only seeds
  // the composer's Local/Cloud choice and which `__chat__` pseudo project is foreground.
  const [preferredSource, setPreferredSource] = useState<DataSource>("local");
  // Sources the hybrid bridge can reach (cloud is best-effort; may be local-only).
  const [availableSources, setAvailableSources] = useState<DataSource[]>(["local"]);
  // False until the first `listProjects` round-trip has answered: the sidebar shows a loading
  // mask instead of claiming "No projects yet" while the list is still on its way.
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [input, setInput] = useState("");
  // Dictation appends to the composer's own text: the editor is a controlled component, so a
  // plain state update lands the transcript where the user can still edit it. Speech is
  // free-form prose, so it becomes text -- not a chip / reference.
  const appendDictation = useCallback((text: string) => {
    setInput((prev) => (prev.trim() ? `${prev.replace(/\s+$/, "")} ${text}` : text));
  }, []);
  // Project-scoped: dictation is answered by the runtime that owns the foreground project.
  const voice = useVoiceInput(appendDictation);
  const [references, setReferences] = useState<FileReference[]>([]);
  const [attachments, setAttachments] = useState<FileReference[]>([]);
  const [uploadCount, setUploadCount] = useState(0);
  // Async uploads belong to the draft that started them. Never append them to another chat.
  const draftEpoch = useRef(0);
  const uploadCountRef = useRef(0);
  const draftTarget = useRef({ project: activeProject, session: sessionName });
  if (draftTarget.current.project !== activeProject || draftTarget.current.session !== sessionName) {
    draftTarget.current = { project: activeProject, session: sessionName };
    draftEpoch.current += 1;
    uploadCountRef.current = 0;
  }
  useEffect(() => {
    setAttachments([]);
    setUploadCount(0);
  }, [activeProject, sessionName]);
  // "Edit the last user message and resend" mode: which session view + which message id
  // is being edited. Only the last user message is ever editable (option A, same as TUI).
  const [editingTurn, setEditingTurn] = useState<{ key: string; messageId: string } | null>(null);
  const [model, setModel] = useState("");
  // UI-level error (project / session / model switch failure); runtime errors go into each session view's `error`.
  const [uiError, setUiError] = useState("");
  const [sessionTitles, setSessionTitles] = useState<Record<string, string>>({});
  // Content-free runtime status per session (`project::session`), from the separate
  // `status://event` channel. Kept apart from `views` because it ticks independently of
  // the render stream and carries no content (see docs/agent-status.md §6.1 / P2).
  const [statuses, setStatuses] = useState<Record<string, StateSnapshotWire>>({});
  const updateCurrentTitle = useCallback((title: string) => {
    if (activeProject && sessionName) {
      const key = viewKey(activeProject, sessionName);
      setSessionTitles((prev) => prev[key] === title ? prev : { ...prev, [key]: title });
    }
  }, [activeProject, sessionName]);

  // Sidebar collapse: user's manual preference (persisted). Auto-collapsed when the window is too narrow; can still be manually expanded afterward.
  const mobile = useMobileLayout();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() =>
    window.matchMedia(MOBILE_LAYOUT_QUERY).matches || readBool(SIDEBAR_STORAGE_KEY, false),
  );
  // Task ledger panel: **not resident** — the user opens it from the composer toggle.
  // Resets to closed when switching sessions (keyed by `project::session`), so a new
  // session never inherits a stale "open" state.
  const [taskPanelKey, setTaskPanelKey] = useState<string | null>(null);
  // Hidden `<input type="file">` for picking image files (the paste path is not enough:
  // users also want to choose an image from disk).
  const imageInputRef = useRef<HTMLInputElement>(null);
  // UI mode is derived from "whether the foreground is attached to a project": pseudo
  // project `__chat__` => Chat (no associated project), otherwise => Work. There is no
  // separate mode state — switching projects / switching to Chat switches the mode,
  // avoiding two sources of truth.
  const isChatProject = (id: string | null): boolean =>
    id != null && splitProject(id).rawId === CHAT_PROJECT_ID;
  const mode: AppMode = isChatProject(activeProject) ? "chat" : "work";
  // Chat pseudo project for the preferred source (both runtimes expose `__chat__`; the
  // namespaced id keeps the local and cloud ones distinct in one merged view).
  const chatProjectId = tagProject(preferredSource, CHAT_PROJECT_ID);
  // Source of the foreground context (drives the composer toggle + source badges).
  const activeSource: DataSource = activeProject ? projectSource(activeProject) : preferredSource;

  const closeSidebar = useCallback(() => setSidebarCollapsed(true), []);
  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      if (!mobile) writeBool(SIDEBAR_STORAGE_KEY, next);
      return next;
    });
  }, [mobile]);

  // Auto-collapse when the window cannot fit: folds as soon as a narrow viewport is entered (does not auto-expand, respecting the user's later explicit choice).
  useEffect(() => {
    const query = window.matchMedia(`(max-width: ${SIDEBAR_AUTO_COLLAPSE_PX}px)`);
    const apply = (matches: boolean) => {
      if (matches) setSidebarCollapsed(true);
    };
    apply(query.matches);
    const onChange = (event: MediaQueryListEvent) => apply(event.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  const mentionSearch = useFileMentionSearch(activeProject);
  const slashSearch = useSkillSlashSearch(activeProject);
  const editorRef = useRef<MentionEditorHandle>(null);
  // The minimap attaches to the left edge of the chat area's outermost container (main) and needs to share the scroll viewport.
  const transcriptViewportRef = useRef<HTMLDivElement>(null);
  // The minimap shows only when the left gutter fits it — otherwise it is hidden outright, never overlapping the chat content.
  const mainRef = useRef<HTMLElement>(null);
  const [minimapFits, setMinimapFits] = useState(false);
  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    main.inert = mobile && !sidebarCollapsed;
    return () => { main.inert = false; };
  }, [mobile, sidebarCollapsed]);
  useEffect(() => {
    if (mobile) setSidebarCollapsed(true);
  }, [mobile]);
  useEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    const measure = () => {
      // The section is centered and max 760px: left gutter = (main width - 760) / 2 (0 when main width is under 760).
      const gutter = Math.max(0, (el.clientWidth - CHAT_MAX_WIDTH_PX) / 2);
      setMinimapFits(gutter >= MINIMAP_LEFT_PX + MINIMAP_WIDTH_PX);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // One live subscription **per session** (`project::session`), not a single foreground one: the
  // backend pump is per session (`agent_subscribe`) and a background session must keep receiving
  // events. Switching back therefore reuses a live subscription — no re-subscribe, no new
  // snapshot, no skeleton. Entries are dropped only when the session (or its project) goes away.
  const subsRef = useRef<Map<string, SessionSubscription>>(new Map());
  const openEpochRef = useRef(0);
  // Drop the live subscription(s) of a session / project (session deleted, project archived).
  const releaseSession = (key: string) => {
    subsRef.current.get(key)?.unsubscribe();
    subsRef.current.delete(key);
    readyRef.current.delete(key);
    bufferRef.current.delete(key);
    turnRef.current.delete(key);
    turnStartRef.current.delete(key);
  };
  const releaseProject = (project: string) => {
    for (const key of [...subsRef.current.keys()]) {
      if (!key.startsWith(`${project}::`)) continue;
      subsRef.current.get(key)?.unsubscribe();
      subsRef.current.delete(key);
      readyRef.current.delete(key);
      bufferRef.current.delete(key);
    }
  };
  // Release every subscription on unmount (otherwise the backend pumps keep running).
  useEffect(() => () => {
    for (const sub of subsRef.current.values()) sub.unsubscribe();
    subsRef.current.clear();
  }, []);
  // The assistant turn id currently running for each session (events land on it), keyed by `project::session`.
  const turnRef = useRef<Map<string, string>>(new Map());
  // Start timestamp of this turn for each session (to compute "Worked for Ns"), keyed by `project::session`.
  const turnStartRef = useRef<Map<string, number>>(new Map());
  // Buffer events before the snapshot is applied (deltas arriving between subscribe and snapshot are not lost).
  const readyRef = useRef<Set<string>>(new Set());
  const bufferRef = useRef<Map<string, AgentEventWire[]>>(new Map());

  const reloadProjects = useCallback(async () => {
    try {
      const bridge = await agentBridge();
      // The reachable sources can grow after the first read (the cloud source connects in
      // the background), so they are re-read here rather than only once at startup.
      setAvailableSources(bridge.capabilities().sources ?? ["local"]);
      const active = await bridge.listProjects(false);
      setProjects(active);
      return active;
    } catch (e) {
      setUiError(e instanceof Error ? e.message : String(e));
      return [] as ProjectEntry[];
    } finally {
      // One paint still has to happen, but the empty list must never be read as "no projects".
      setProjectsLoaded(true);
    }
  }, []);

  // Subscribe to the content-free runtime-status stream once for the app's lifetime.
  // Snapshots arrive tagged with `project` + `session`; store them per `project::session`.
  // Kept separate from the render stream: it ticks every second even without an
  // `AgentEvent` (that is what lets the UI tell "long generation" from "actually stuck").
  useEffect(() => {
    let unsubscribe: (() => void) | null = null;
    let disposed = false;
    void (async () => {
      const bridge = await agentBridge();
      const stop = await bridge.subscribeStatus((snapshot) => {
        if (snapshot.project == null || snapshot.session == null) return;
        const key = viewKey(snapshot.project, snapshot.session);
        setStatuses((prev) => ({ ...prev, [key]: snapshot }));
      });
      if (disposed) stop();
      else unsubscribe = stop;
    })().catch(() => {});
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, []);

  // Apply an event to the given session's view (functional update to avoid stale closures).
  const applyEvent = useCallback((key: string, event: AgentEventWire) => {
    // User clicked stop: the backend **keeps** this turn (user message + half-finished
    // streaming reply) for the next turn to reference, instead of rolling back and
    // deleting them (requirement 2), and finishes with `finished(cancelled)`. Here we
    // only mark this turn's assistant from streaming to complete and clear `busy` —
    // **without discarding entries or rolling back input** (matching the TUI
    // `App::complete_turn` interruption semantics).
    if (event.type === "finished" && event.stop_reason === "cancelled") {
      const startedAt = turnStartRef.current.get(key);
      const durationMs = startedAt !== undefined ? Math.max(0, Date.now() - startedAt) : undefined;
      turnRef.current.delete(key);
      turnStartRef.current.delete(key);
      // The turn ended: `turns` / `preview` of this session changed on disk.
      notifySessionsChanged();
      setViews((prev) => {
        const view = prev[key] ?? emptyView();
        return {
          ...prev,
          [key]: {
            ...view,
            messages: view.messages.map((message) =>
              message.status === "streaming" ? { ...message, status: "complete", durationMs, stopReason: "cancelled" } : message,
            ),
            turnSegments: Object.fromEntries(Object.entries(view.turnSegments).map(([id, segments]) => [
              id,
              segments.map((segment) => segment.kind === "tools" ? {
                ...segment,
                executions: segment.executions.map((execution) => execution.status === "running" ? {
                  ...execution, status: "error" as const, error: "Interrupted; execution status needs confirmation",
                } : execution),
              } : segment),
            ])),
            busy: false,
            retryStatus: null,
            compressing: false,
            error: "",
          },
        };
      });
      return;
    }
    const needsTurn =
      event.type === "content_delta" ||
      event.type === "compact" ||
      event.type === "tool_started" ||
      event.type === "tool_finished";
    let assistantId = turnRef.current.get(key) ?? null;
    if (needsTurn && !assistantId) {
      assistantId = nextId();
      turnRef.current.set(key, assistantId);
    }
    const finishing = event.type === "finished" || event.type === "error";
    const startedAt = turnStartRef.current.get(key);
    const durationMs = finishing && startedAt !== undefined ? Math.max(0, Date.now() - startedAt) : undefined;
    if (finishing) {
      turnRef.current.delete(key);
      turnStartRef.current.delete(key);
      notifySessionsChanged();
    }
    setViews((prev) => {
      const view = prev[key] ?? emptyView();
      let next = view;
      if (
        needsTurn &&
        assistantId &&
        !view.messages.some((message) => message.id === assistantId)
      ) {
        next = {
          ...view,
          messages: [
            ...view.messages,
            { id: assistantId, role: "assistant", content: "", status: "streaming" },
          ],
          turnSegments: { ...view.turnSegments, [assistantId]: [] },
        };
      }
      let updated = applyWireEvent(next, event, assistantId);
      // Turn finished (complete / error): write this turn's duration onto the assistant message for the "Worked for Ns" disclosure.
      if (finishing && assistantId) {
        if (durationMs !== undefined) {
          updated = {
            ...updated,
            messages: updated.messages.map((message) =>
              message.id === assistantId ? { ...message, durationMs } : message,
            ),
          };
        }
      }
      return { ...prev, [key]: updated };
    });
  }, []);

  // Respond to interaction first: immediately switch the foreground session and enter
  // the loading state (render a skeleton), without waiting for the backend round trip.
  // Both opening and switching sessions call this **before** fetching the history
  // snapshot — the snapshot needs an `agent_subscribe` round trip, and the user should
  // not be left staring at the old session.
  const beginSessionLoad = useCallback((project: string, session: string, silent = false) => {
    const key = viewKey(project, session);
    setSessionName(session);
    setViews((prev) => {
      const existing = prev[key];
      // Cached content already exists (a background session has run): reuse it without flashing a skeleton; otherwise show a loading placeholder.
      // `silent`: a newly created empty session is known to be empty (lazy session), so
      // no skeleton is needed — it settles into an empty view directly, with no loading
      // flicker when switching Chat/Work.
      // A cached view with content is reused as-is: only a cold open (nothing to show yet) may
      // render the skeleton, otherwise switching back to an already-loaded session flashes one.
      if (existing && existing.messages.length > 0) {
        return { ...prev, [key]: { ...existing, loading: false } };
      }
      const loading = !silent;
      // The pending queue is pure frontend state and is not in the backend snapshot — it
      // must be preserved as-is when rebuilding the view, otherwise switching away and
      // back (or reopening the session) would clear it.
      return { ...prev, [key]: { ...emptyView(), loading, pending: existing?.pending ?? [] } };
    });
  }, []);

  // Subscribe to a session: unsubscribe the old one, rebuild the view from the snapshot, then layer on subsequent events.
  const openSession = useCallback(
    async (project: string, session: string, silent = false) => {
      const key = viewKey(project, session);
      // Already subscribed and settled: the view is kept live by the existing subscription, so
      // switching back is a pure foreground change — no round trip, no skeleton flash.
      if (subsRef.current.has(key) && readyRef.current.has(key)) {
        setSessionName(session);
        return;
      }
      const epoch = ++openEpochRef.current;
      beginSessionLoad(project, session, silent);
      const bridge = await agentBridge().catch((error) => {
        if (epoch === openEpochRef.current) setViews((prev) => ({
          ...prev, [key]: { ...(prev[key] ?? emptyView()), loading: false, error: String(error) },
        }));
        throw error;
      });
      if (epoch !== openEpochRef.current) return;
      // A stale subscription for this same key (e.g. a failed earlier attempt) is replaced.
      subsRef.current.get(key)?.unsubscribe();
      subsRef.current.delete(key);
      readyRef.current.delete(key);
      bufferRef.current.delete(key);
      turnRef.current.delete(key);
      let sub;
      try {
        sub = await bridge.openSession(project, session, (event) => {
          // Snapshot not yet applied: buffer first, then replay in order once it lands (nothing lost or duplicated).
          if (!readyRef.current.has(key)) {
            const buffer = bufferRef.current.get(key) ?? [];
            buffer.push(event);
            bufferRef.current.set(key, buffer);
            return;
          }
          applyEvent(key, event);
        });
      } catch (e) {
        if (epoch !== openEpochRef.current) return;
        // Subscription failed: exit the loading state and report the error truthfully, instead of letting the skeleton spin forever.
        const message = e instanceof Error ? e.message : String(e);
        setViews((prev) => ({
          ...prev,
          [key]: { ...(prev[key] ?? emptyView()), loading: false, error: message },
        }));
        return;
      }
      if (epoch !== openEpochRef.current) { sub.unsubscribe(); return; }
      subsRef.current.set(key, sub);
      const { view, lastAssistantId } = viewFromSnapshot(sub.snapshot);
      if (lastAssistantId) turnRef.current.set(key, lastAssistantId);
      if (!sub.snapshot.running) turnStartRef.current.delete(key);
      setViews((prev) => {
        const cached = prev[key];
        const turnSegments = { ...view.turnSegments };
        const messages = view.messages.map((message, index) => {
          const previous = cached?.messages[index];
          if (message.role !== "assistant" || previous?.role !== "assistant" || !message.content.startsWith(previous.content)) return message;
          const cachedTools = new Map(
            (cached.turnSegments[String(previous.id)] ?? []).flatMap((segment) =>
              segment.kind === "tools" ? segment.executions.map((execution) => [execution.id, execution] as const) : [],
            ),
          );
          turnSegments[String(message.id)] = (turnSegments[String(message.id)] ?? []).map((segment) =>
            segment.kind === "tools" ? {
              ...segment,
              executions: segment.executions.map((execution) => {
                const old = cachedTools.get(execution.id);
                return old && old.tool_name === execution.tool_name && old.status !== "running" && old.status !== "pending"
                  && JSON.stringify(old.input) === JSON.stringify(execution.input) ? old : execution;
              }),
            } : segment,
          );
          return {
            ...message,
            durationMs: previous.durationMs,
            stopReason: previous.stopReason,
          };
        });
        return {
          ...prev,
          [key]: {
            ...view,
            messages,
            turnSegments,
            // The snapshot does not include the pending queue (the backend does not know about it); keep the locally queued items.
            pending: cached?.pending ?? [],
          },
        };
      });
      readyRef.current.add(key);
      const buffered = bufferRef.current.get(key) ?? [];
      bufferRef.current.delete(key);
      for (const event of buffered) applyEvent(key, event);
    },
    [applyEvent, beginSessionLoad],
  );

  // Select a project: switch foreground + open its current session.
  useEffect(() => {
    const recover = (event: Event) => {
      if ((event as CustomEvent<boolean>).detail && activeProject && sessionName) {
        void openSession(activeProject, sessionName);
      }
    };
    window.addEventListener("reinsman-remote-connection", recover);
    return () => window.removeEventListener("reinsman-remote-connection", recover);
  }, [activeProject, sessionName, openSession]);

  // The project list is no longer a one-shot startup read: the cloud source joins late and
  // its cached list is refreshed in the background, both announced by PROJECTS_CHANGED_EVENT.
  useEffect(() => {
    const onProjectsChanged = () => void reloadProjects();
    window.addEventListener(PROJECTS_CHANGED_EVENT, onProjectsChanged);
    return () => window.removeEventListener(PROJECTS_CHANGED_EVENT, onProjectsChanged);
  }, [reloadProjects]);

  const selectProject = useCallback(
    async (project: string) => {
      try {
        setUiError("");
        if (project === activeProject) return;
        const epoch = ++openEpochRef.current;
        const bridge = await agentBridge();
        if (epoch !== openEpochRef.current) return;
        // The previous session keeps its subscription: it stays live in the background.
        // Resolve the target session **before** swapping the foreground: clearing `sessionName`
        // first renders one frame with no active view (`emptyView()`), which flashes the welcome
        // hero before the skeleton. Both setters and `beginSessionLoad` now land in one batch.
        const model = await bridge.modelName(project).catch(() => "");
        if (epoch !== openEpochRef.current) return;
        const name = await bridge.currentSession(project).catch(() => null);
        if (epoch !== openEpochRef.current) return;
        setModel(model);
        setActiveProject(project);
        if (name) await openSession(project, name).catch(() => {});
        else setSessionName(null);
      } catch (e) {
        setUiError(e instanceof Error ? e.message : String(e));
      }
    },
    [activeProject, openSession],
  );

  // Startup: load the project list, open the most recently opened project (Work). Chat
  // is not persistent — clicking Chat in the top bar enters it (reusing the same
  // project-scoped commands, project = pseudo project `__chat__`). Chat sessions still
  // show up as the sidebar's "recent" list loads (independent of whether Chat mode is active).
  useEffect(() => {
    void (async () => {
      const bridge = await agentBridge();
      setAvailableSources(bridge.capabilities().sources ?? ["local"]);
      const active = await reloadProjects();
      const first = active[0]?.id ?? null;
      if (!first) return;
      // Resolve model + current session first, then commit project / session / loading state in a
      // single batch: setting `activeProject` alone would render a frame with an empty view.
      const model = await bridge.modelName(first).catch(() => "");
      const name = await bridge.currentSession(first).catch(() => null);
      setModel(model);
      setActiveProject(first);
      if (name) await openSession(first, name).catch(() => {});
    })();
  }, [reloadProjects, openSession]);

  const addProject = useCallback(async () => {
    try {
      setUiError("");
      const bridge = await agentBridge();
      const caps = bridge.capabilities();
      let entry: ProjectEntry | null;
      if (caps.nativeFolderPicker) {
        entry = await bridge.addProject();
      } else {
        const path = window.prompt("Enter the absolute path of the project directory on the server:");
        if (!path) return; // user cancelled
        entry = await bridge.addProjectByPath(path.trim());
      }
      if (!entry) return; // user cancelled / failed
      await reloadProjects();
      await selectProject(entry.id);
    } catch (e) {
      setUiError(e instanceof Error ? e.message : String(e));
    }
  }, [reloadProjects, selectProject]);

  const renameProject = useCallback(
    async (project: string, name: string) => {
      try {
        setUiError("");
        await (await agentBridge()).renameProject(project, name);
        await reloadProjects();
      } catch (e) {
        setUiError(e instanceof Error ? e.message : String(e));
      }
    },
    [reloadProjects],
  );

  const archiveProject = useCallback(
    async (project: string) => {
      try {
        setUiError("");
        await (await agentBridge()).archiveProject(project);
        // The archived project's sessions are gone from the list: drop their subscriptions.
        releaseProject(project);
        // The archived project is the current one: clear the foreground and switch to the next available project (possibly none).
        if (project === activeProject) {
          setSessionName(null);
          setActiveProject(null);
          const active = await reloadProjects();
          const next = active[0]?.id ?? null;
          if (next) await selectProject(next);
        } else {
          await reloadProjects();
        }
      } catch (e) {
        setUiError(e instanceof Error ? e.message : String(e));
      }
    },
    [activeProject, reloadProjects, selectProject],
  );

  // Save the "Edit project" dialog: rename + replace source folders (one of them primary).
  // If the primary folder changed, the backend rebuilds the runtime and the project's sessions
  // move to the new folder; we reload the project list so the sidebar reflects the new state.
  const updateProject = useCallback(
    async (project: string, changes: { name: string; primary: string; folders: string[] }) => {
      const bridge = await agentBridge();
      const updated = await bridge.updateProject(project, changes);
      await reloadProjects();
      // The active project's working dir may have moved: reopen its current session so the
      // conversation / tool context reflects the new primary folder.
      if (updated.id === activeProject) {
        setActiveProject(updated.id);
      }
    },
    [activeProject, reloadProjects],
  );

  // "Remove local project" = archive (no on-disk data is deleted), reusing the archive flow.
  const removeProjectFromDialog = useCallback(
    async (project: string) => {
      setEditingProjectEntry(null);
      await archiveProject(project);
    },
    [archiveProject],
  );

  const switchSession = useCallback(
    async (project: string, name: string) => {
      try {
        setUiError("");
        // Jump straight to the target session across projects, without opening that project's old session midway.
        setActiveProject(project);
        beginSessionLoad(project, name);
        const bridge = await agentBridge();
        await bridge.switchSession(project, name);
        await openSession(project, name);
        await bridge.modelName(project).then(setModel);
      } catch (e) {
        setUiError(e instanceof Error ? e.message : String(e));
      }
    },
    [openSession, beginSessionLoad],
  );

  // Create a session under the given project (the "+" on a project row can act on any project, not just the foreground).
  const newSession = useCallback(
    async (project: string) => {
      try {
        setUiError("");
        const bridge = await agentBridge();
        // No title: the name is auto-generated by the AI after the first message; the user can rename it manually if desired.
        const entry = await bridge.newSession(project, null);
        // Push instead of poll: the sidebar reloads its list once on this signal.
        notifySessionsChanged({ project });
        setActiveProject(project);
        // silent: a newly created empty session is known to be empty; skip the skeleton (no loading flicker when switching Chat/Work).
        beginSessionLoad(project, entry.name, true);
        await openSession(project, entry.name, true);
        await bridge.modelName(project).then(setModel);
        // Focus the input directly — the intent of creating a session is "start chatting now", not managing first.
        editorRef.current?.focus();
      } catch (e) {
        setUiError(e instanceof Error ? e.message : String(e));
      }
    },
    [openSession, beginSessionLoad],
  );

  // Switching Chat / Work within the new-chat flow: create a lazy empty session in the
  // target context (the Chat pseudo project or the first project), thereby switching the
  // mode along with it. When Work and there is no project, trigger "new project" instead.
  const switchNewChatMode = useCallback(
    async (next: AppMode) => {
      if (next === mode) return;
      if (next === "chat") {
        await newSession(tagProject(preferredSource, CHAT_PROJECT_ID));
        return;
      }
      const first =
        projects.find((entry) => projectSource(entry.id) === preferredSource)?.id ?? projects[0]?.id;
      if (!first) {
        await addProject();
        return;
      }
      await newSession(first);
    },
    [mode, projects, newSession, addProject, preferredSource],
  );

  // Switch the send target between local and cloud. Chat mode jumps to that source's
  // `__chat__`; Work mode jumps to the same-path sibling project when the other runtime has it.
  const switchSource = useCallback(
    async (next: DataSource) => {
      setPreferredSource(next);
      if (!availableSources.includes(next) || !activeProject) return;
      if (splitProject(activeProject).rawId === CHAT_PROJECT_ID) {
        await newSession(tagProject(next, CHAT_PROJECT_ID));
        return;
      }
      const activeEntry = projects.find((entry) => entry.id === activeProject);
      const sibling = activeEntry
        ? projects.find((entry) => projectSource(entry.id) === next && entry.path === activeEntry.path)
        : undefined;
      if (sibling && sibling.id !== activeProject) await selectProject(sibling.id);
    },
    [availableSources, activeProject, projects, newSession, selectProject],
  );

  // Local / Cloud segmented control shown in the composer (only when both are reachable).
  const sourceToggleNode =
    availableSources.length > 1 ? (
      <div className="flex items-center gap-0.5 rounded-control bg-inset p-0.5" role="tablist" aria-label="Send via">
        {(["local", "cloud"] as const).map((s) =>
          availableSources.includes(s) ? (
            <button
              key={s}
              type="button"
              role="tab"
              aria-selected={activeSource === s}
              title={s === "cloud" ? "Send via cloud" : "Send via local"}
              className={cn(
                "rounded-[6px] px-2 py-1 text-caption font-medium transition-colors",
                activeSource === s ? "bg-canvas text-ink shadow-sm" : "text-muted hover:text-ink",
              )}
              onClick={() => void switchSource(s)}
            >
              {s === "cloud" ? "Cloud" : "Local"}
            </button>
          ) : null,
        )}
      </div>
    ) : null;

  const renameSession = useCallback(
    async (project: string, name: string, title: string) => {
      try {
        setUiError("");
        await (await agentBridge()).renameSession(project, name, title);
        notifySessionsChanged({ project });
      } catch (e) {
        setUiError(e instanceof Error ? e.message : String(e));
      }
    },
    [],
  );

  const deleteSession = useCallback(
    async (project: string, name: string) => {
      try {
        setUiError("");
        const bridge = await agentBridge();
        await bridge.deleteSession(project, name);
        notifySessionsChanged({ project });
        releaseSession(viewKey(project, name));
        // The deleted session's cached view would otherwise still resolve for a same-named session.
        setViews((prev) => {
          const next = { ...prev };
          delete next[viewKey(project, name)];
          return next;
        });
        // If the deleted one is the foreground session, reopen the backend-selected session (possibly empty).
        if (project === activeProject && name === sessionName) {
          const current = await bridge.currentSession(project).catch(() => null);
          if (current) await openSession(project, current);
          else setSessionName(null);
        }
      } catch (e) {
        setUiError(e instanceof Error ? e.message : String(e));
      }
    },
    [activeProject, openSession, sessionName],
  );

  // Move a session to another project. **Does not auto-switch to the target session**
  // (to avoid an unexpected jump) — when the moved one is the foreground session, the
  // source project's foreground session has been replaced by the backend, so reopen the
  // source project's current session to align the view.
  const moveSession = useCallback(
    async (project: string, name: string, targetProject: string) => {
      try {
        setUiError("");
        const bridge = await agentBridge();
        await bridge.moveSession(project, name, targetProject);
        // Both projects' lists changed.
        notifySessionsChanged({ project });
        notifySessionsChanged({ project: targetProject });
        releaseSession(viewKey(project, name));
        setViews((prev) => {
          const next = { ...prev };
          delete next[viewKey(project, name)];
          return next;
        });
        if (project === activeProject && name === sessionName) {
          const current = await bridge.currentSession(project).catch(() => null);
          if (current) await openSession(project, current);
          else setSessionName(null);
        }
      } catch (e) {
        setUiError(e instanceof Error ? e.message : String(e));
      }
    },
    [activeProject, openSession, sessionName],
  );

  /** Enqueue an already-parsed message into the pending queue (used while busy). */
  const enqueueTurn = useCallback((turn: PendingTurn) => {
    const key = viewKey(turn.project, turn.session);
    setViews((prev) => {
      const view = prev[key] ?? emptyView();
      return { ...prev, [key]: { ...view, pending: [...view.pending, turn] } };
    });
  }, []);

  /** Remove an item from the pending queue (user undo). */
  const removePending = useCallback((key: string, id: string) => {
    setViews((prev) => {
      const view = prev[key];
      if (!view) return prev;
      return { ...prev, [key]: { ...view, pending: view.pending.filter((turn) => turn.id !== id) } };
    });
  }, []);

  /** Paste, file picker and native drops all ingest into the same media library. */
  const uploadFiles = useCallback(
    async (files: File[]) => {
      const project = activeProject;
      if (!project || !sessionName || files.length === 0) return;
      setUiError("");
      const epoch = draftEpoch.current;
      uploadCountRef.current += files.length;
      setUploadCount(uploadCountRef.current);
      try {
        const bridge = await agentBridge();
        for (const file of files) {
          try {
            const entry = await bridge.ingestBytes(
              project, file.name || "upload", file.type || "application/octet-stream", file,
            );
            if (epoch !== draftEpoch.current) return;
            setAttachments((prev) => [...prev, {
              path: entry.id, name: entry.name, kind: "media", artifactId: entry.id,
              mime: entry.mime, bytes: entry.bytes,
            }]);
          } catch (error) {
            if (epoch === draftEpoch.current) {
              setUiError(`${file.name}: ${error instanceof Error ? error.message : String(error)}`);
            }
          } finally {
            if (epoch === draftEpoch.current) {
              uploadCountRef.current -= 1;
              setUploadCount(uploadCountRef.current);
            }
          }
        }
      } catch (error) {
        if (epoch === draftEpoch.current) {
          uploadCountRef.current -= files.length;
          setUploadCount(uploadCountRef.current);
          setUiError(error instanceof Error ? error.message : String(error));
        }
      }
    },
    [activeProject, sessionName],
  );

  /** Native drops carry paths; Rust copies the files without passing bytes through JS. */
  const uploadPaths = useCallback(
    async (paths: string[]) => {
      const project = activeProject;
      if (!project || !sessionName || paths.length === 0) return;
      setUiError("");
      const epoch = draftEpoch.current;
      uploadCountRef.current += paths.length;
      setUploadCount(uploadCountRef.current);
      try {
        const result = await (await agentBridge()).ingestPaths(project, paths);
        if (epoch !== draftEpoch.current) return;
        setAttachments((prev) => [...prev, ...result.entries.map((entry): FileReference => ({
          path: entry.id, name: entry.name, kind: "media", artifactId: entry.id,
          mime: entry.mime, bytes: entry.bytes,
        }))]);
        if (result.errors.length > 0) setUiError(result.errors.join("; "));
      } catch (error) {
        if (epoch === draftEpoch.current) setUiError(error instanceof Error ? error.message : String(error));
      } finally {
        if (epoch === draftEpoch.current) {
          uploadCountRef.current -= paths.length;
          setUploadCount(uploadCountRef.current);
        }
      }
    },
    [activeProject, sessionName],
  );

  // Desktop: the webview reports dropped **paths**, so the file is copied inside Rust and
  // never crosses the JS boundary. Browsers have no such API — the `onDrop` handler below
  // covers them via `File` blobs.
  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      const { getCurrentWebview } = await import("@tauri-apps/api/webview");
      const off = await getCurrentWebview().onDragDropEvent((event) => {
        if (event.payload.type !== "drop") return;
        void uploadPaths(event.payload.paths);
      });
      if (cancelled) off();
      else unlisten = off;
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [uploadPaths]);

  const dispatchTurn = useCallback(
    async (
      project: string,
      session: string,
      text: string,
      display: string,
      refs: FileReference[],
      sendPaths: string[],
      images: string[],
      options?: { resend?: boolean; editMessageId?: string },
    ) => {
      const key = viewKey(project, session);
      if (views[key]?.busy ?? false) return;
      const assistantId = nextId();
      turnRef.current.set(key, assistantId);
      turnStartRef.current.set(key, Date.now());
      setViews((prev) => {
        const view = prev[key] ?? emptyView();
        // Edit + resend rewrites history: drop the edited user message and every reply
        // after it from the view before appending the new turn. The backend does the same
        // to the Agent + persisted log (`agent_resend`), keeping the three consistent.
        const base = options?.resend
          ? view.messages.slice(0, indexOfMessage(view.messages, options.editMessageId))
          : view.messages;
        return {
          ...prev,
          [key]: {
            ...view,
            messages: [
              ...base,
              {
                id: nextId(),
                role: "user",
                content: display,
                status: "complete",
                references: refs,
                // Echo the attachments immediately. A pasted image is already in hand as a
                // `data:` URL; an uploaded library entry only has an artifact id, which the
                // renderer resolves out-of-band (so no bytes sit in view state).
                parts: refs.filter(isAttachable).map((reference) =>
                  (reference.kind === "image" || (reference.mime ?? "").startsWith("image/"))
                    ? {
                        kind: "image" as const,
                        source: reference.artifactId
                          ? { kind: "artifact" as const, id: reference.artifactId }
                          : { kind: "url" as const, url: reference.dataUrl ?? "" },
                        alt: reference.name,
                        mime: reference.mime ?? null,
                      }
                    : {
                        kind: "file" as const,
                        source: reference.artifactId
                          ? { kind: "artifact" as const, id: reference.artifactId }
                          : undefined,
                        name: reference.name,
                        mime: reference.mime ?? null,
                        bytes: reference.bytes ?? null,
                      },
                ),
              },
              { id: assistantId, role: "assistant", content: "", status: "streaming" },
            ],
            turnSegments: { ...view.turnSegments, [assistantId]: [] },
            busy: true,
            retryStatus: null,
            error: "",
          },
        };
      });

      try {
        const bridge = await agentBridge();
        if (options?.resend) {
          await bridge.resend(project, session, text, sendPaths, images);
        } else {
          await bridge.send(project, session, text, sendPaths, images);
        }
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        applyEvent(key, { type: "error", message, project, session });
      }
    },
    [views, applyEvent],
  );

  /** Submit a turn: send immediately when idle, otherwise enqueue into pending and send automatically once the previous turn ends. */
  const submit = useCallback(
    async (
      project: string,
      session: string,
      text: string,
      display: string,
      refs: FileReference[],
      sendPaths: string[],
      images: string[],
      options?: { resend?: boolean; editMessageId?: string },
    ) => {
      const key = viewKey(project, session);
      if (views[key]?.busy ?? false) {
        enqueueTurn({ id: nextId(), project, session, text, display, refs, sendPaths, images });
        return;
      }
      await dispatchTurn(project, session, text, display, refs, sendPaths, images, options);
    },
    [views, dispatchTurn, enqueueTurn],
  );

  // Auto-flush the pending queue: when a session goes idle (busy true->false) with a non-empty queue, pop the head and send.
  // Use `flushingRef` to prevent the re-render triggered by "removing the head" from popping the queue again before `busy` is set.
  const flushingRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    for (const [key, view] of Object.entries(views)) {
      if (view.busy || view.pending.length === 0) {
        flushingRef.current.delete(key);
        continue;
      }
      if (flushingRef.current.has(key)) continue;
      const [next, ...rest] = view.pending;
      flushingRef.current.add(key);
      setViews((prev) => {
        const current = prev[key];
        if (!current) return prev;
        return { ...prev, [key]: { ...current, pending: rest } };
      });
      void dispatchTurn(next.project, next.session, next.text, next.display, next.refs, next.sendPaths, next.images);
    }
  }, [views, dispatchTurn]);

  const send = useCallback(async () => {
    const project = activeProject;
    const session = sessionName;
    if (!project || !session || uploadCountRef.current > 0) return;
    const key = viewKey(project, session);
    // Edit mode for the last user message: submit rewinds that turn and resends the edited
    // text (the old reply is discarded), instead of appending a new turn.
    const editing = editingTurn && editingTurn.key === key ? editingTurn : null;

    const refs = [...references, ...attachments];
    const display = `${input}${CHIP_TOKEN.repeat(attachments.length)}`;
    // `/` skill entry (same semantics as the TUI): the skill appears as a chip in the
    // input; the text after the chip is args. No args = activate only + a local system
    // notice (not sent to the model); with args = activate + use args as this turn's
    // prompt. Desktop has no local built-in slash commands; only a chip takes this path.
    const skill = refs.find((reference) => reference.kind === "skill");
    if (skill && !editing) {
      try {
        await (await agentBridge()).activateSkill(project, session, skill.name);
      } catch (e) {
        setUiError(e instanceof Error ? e.message : String(e));
        return;
      }
      slashSearch.close();
      setInput("");
      setReferences([]);
      setAttachments([]);
      setUiError("");
      const args = stripTokens(input).trim();
      if (!args && attachments.length === 0) {
        // No args: activate only, don't bother the model, show a local system notice (chip echo preserved).
        setViews((prev) => {
          const view = prev[key] ?? emptyView();
          return {
            ...prev,
            [key]: {
              ...view,
              messages: [
                ...view.messages,
                {
                  id: nextId(),
                  role: "user",
                  content: `${CHIP_TOKEN} Skill activated (its instructions will be injected every turn from now on).`,
                  status: "complete",
                  references: [skill],
                },
              ],
            },
          };
        });
        return;
      }
      // With args: after activating, treat args as this turn's prompt and continue
      // through the normal send flow; display keeps the chip, but **the skill name is not
      // sent to the backend as a reference path** (sendPaths empty). Enqueue if running.
      await submit(project, session, args, display, refs,
        references.filter((reference) => reference.kind === "file" || reference.kind === "dir").map((reference) => reference.path),
        attachments.map((reference) => reference.artifactId ?? reference.dataUrl ?? "").filter(Boolean));
      return;
    }

    // The body sent to the model / checked for emptiness must strip placeholders
    // (placeholders are not user text); but **the echo content must keep the
    // placeholders** — `InlineReferences` places chips back into the body by placeholder
    // position, so stripping them renders not a single tag (a past bug).
    const plain = stripTokens(input).trim();
    // Attachments are a valid payload on their own (no text needed): allow an attach-only
    // turn. A pasted image travels as a `data:` URL, an uploaded library entry as its id —
    // `runtime::user_content` accepts both and resolves them the same way.
    const images = refs
      .filter(isAttachable)
      .map((reference) =>
        reference.artifactId ?? reference.dataUrl ?? "",
      )
      .filter((item) => item.length > 0);
    if (!plain && images.length === 0) return;
    setInput("");
    setReferences([]);
    setAttachments([]);
    setUiError("");
    setEditingTurn(null);
    await submit(
      project,
      session,
      plain,
      display.trim(),
      refs,
      // Only file/dir refs travel as workspace paths; attachments use the media channel.
      refs.filter((reference) => reference.kind === "file" || reference.kind === "dir").map((reference) => reference.path),
      images,
      editing ? { resend: true, editMessageId: editing.messageId } : undefined,
    );
  }, [activeProject, input, references, attachments, sessionName, slashSearch, submit, editingTurn]);

  /** Enter edit mode for a user message: pre-fill the composer; submit will resend. */
  const beginEdit = useCallback(
    (message: AiTranscriptMessage) => {
      if (!activeProject || !sessionName) return;
      const key = viewKey(activeProject, sessionName);
      if (views[key]?.busy) return;
      draftEpoch.current += 1;
      uploadCountRef.current = 0;
      setUploadCount(0);
      setEditingTurn({ key, messageId: String(message.id) });
      const draft = splitMessageReferences(message.content, message.references ?? []);
      setInput(draft.content);
      setReferences(draft.references);
      setAttachments(attachmentsFromMessage(message));
      setUiError("");
      requestAnimationFrame(() => editorRef.current?.focus());
    },
    [activeProject, sessionName, views],
  );

  /** Leave edit mode without resending (Esc / session switch). */
  const cancelEdit = useCallback(() => {
    draftEpoch.current += 1;
    uploadCountRef.current = 0;
    setUploadCount(0);
    setEditingTurn(null);
    setInput("");
    setReferences([]);
    setAttachments([]);
  }, []);

  // Esc cancels edit mode with no side effects (mirrors the TUI's `/rewind` Esc).
  useEffect(() => {
    if (!editingTurn) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cancelEdit();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editingTurn, cancelEdit]);

  // Switching project / session abandons any in-progress edit.
  useEffect(() => {
    setEditingTurn(null);
  }, [activeProject, sessionName]);

  const stop = useCallback(async () => {
    const project = activeProject;
    const session = sessionName;
    if (!project || !session) return;
    // Only send the cancel signal: the real wrap-up (roll back this turn + set `busy`
    // false) is done uniformly by the backend-pushed `finished(cancelled)` event —
    // avoiding setting `busy=false` optimistically here, which would clash with the
    // backend's "agent is currently running" check if the user resends immediately.
    await (await agentBridge()).cancel(project, session).catch(() => {});
  }, [activeProject, sessionName]);

  const switchModel = useCallback(
    async (value: string) => {
      if (!activeProject) return;
      const epoch = openEpochRef.current;
      try {
        const bridge = await agentBridge();
        await bridge.setModel(activeProject, value, sessionName ?? undefined);
        if (epoch === openEpochRef.current) setModel(value);
      } catch (e) {
        if (epoch === openEpochRef.current) setUiError(e instanceof Error ? e.message : String(e));
      }
    },
    [activeProject, sessionName],
  );

  const view =
    activeProject && sessionName
      ? (views[viewKey(activeProject, sessionName)] ?? emptyView())
      : emptyView();
  const busy = view.busy;
  // Content-free runtime status for the foreground session (separate `status://event` channel).
  const status = activeProject && sessionName ? (statuses[viewKey(activeProject, sessionName)] ?? null) : null;
  // The user message currently being edited in place (matches the active session). While set,
  // the composer is rendered at the message's position instead of the bottom, and submit rewinds
  // that turn and resends (see `send` / `beginEdit`).
  const editing =
    editingTurn && activeProject && sessionName && editingTurn.key === viewKey(activeProject, sessionName)
      ? editingTurn
      : null;
  const error = uiError || view.error;
  // New chat (Codex-style empty session): a session is attached but has no messages yet,
  // and is not loading / running. In this state the input is centered with Chat/Work and
  // project switching below — i.e. the standalone "new chat" flow.
  const isNewChat =
    Boolean(activeProject && sessionName) &&
    !view.loading &&
    // A failed load leaves `messages` empty; treating that as a new chat would silently swap the
    // error for the welcome screen (the error banner only renders outside the new-chat layout).
    !view.error &&
    view.messages.length === 0 &&
    !view.busy;

  // Welcome content (empty-session main area): shared by the centered new-chat flow and "switching to a session with no messages".
  // The wordmark reveal replays per session: keying by the view key remounts it when you switch
  // into another empty session, while re-renders of the same session keep the finished state.
  const heroNode = (
    <BrandReveal key={activeProject && sessionName ? viewKey(activeProject, sessionName) : "main"} />
  );

  // Composer (with slash / mention popovers and the model selector). Shared by the
  // centered new-chat flow and normal sessions; the popovers use `absolute bottom-full`
  // positioned relative to this container, so both must reuse the same container structure.
  const composerNode = (
    <div
      className="chat-composer-shell relative w-full shrink-0 px-3 pb-3"
      onDragOver={(event) => {
        // Must preventDefault, otherwise the browser refuses the drop.
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        if (event.dataTransfer.files.length === 0) return;
        event.preventDefault();
        // Tauri already delivered this via `onDragDropEvent` (real paths); a webview drop
        // only carries `File` blobs, so this branch is the browser/cloud path.
        if ("__TAURI_INTERNALS__" in window) return;
        void uploadFiles(Array.from(event.dataTransfer.files));
      }}
    >
      {slashSearch.open && (
        <div className="absolute inset-x-3 bottom-full z-30 mb-1">
          <SkillSlashPopover
            open={slashSearch.open}
            query={slashSearch.query}
            results={slashSearch.results}
            error={slashSearch.error}
            selectedIndex={slashSearch.selectedIndex}
            onSelect={(result) => editorRef.current?.insertSkill(result)}
            onRetry={() => {}}
          />
        </div>
      )}
      {!slashSearch.open && mentionSearch.popoverOpen && (
        <div className="absolute inset-x-3 bottom-full z-30 mb-1">
          <FileMentionPopover
            open={mentionSearch.popoverOpen}
            query={mentionSearch.query}
            results={mentionSearch.results}
            loading={mentionSearch.loading}
            error={mentionSearch.error}
            selectedIndex={mentionSearch.selectedIndex}
            onSelect={(result) => editorRef.current?.insertReference(result)}
            onRetry={mentionSearch.retry}
            showSearch={false}
          />
        </div>
      )}
      {isNewChat && error && (
        <p className="mb-2 px-2 text-body-sm text-danger-ink" role="alert">{error}</p>
      )}
      {/* Dictation feedback: the browser engine streams a partial transcript, the upload
          engines only report errors. One line above the composer, never a modal. */}
      {(voice.interim || voice.error) && (
        <div
          className={cn(
            "mb-1 flex items-center gap-2 px-2 font-utility text-caption",
            voice.error ? "text-danger-ink" : "text-muted",
          )}
        >
          <span className="truncate">{voice.error || voice.interim}</span>
        </div>
      )}
      <AiChatComposer
        id="reinsman-composer"
        label="Send message"
        value={stripTokens(input)}
        placeholder="Message Reinsman… (@ to reference files, / to invoke a skill)"
        busy={busy}
        hasAttachments={attachments.length > 0}
        uploading={uploadCount > 0}
        onValueChange={() => {}}
        onSend={() => void send()}
        onStop={() => void stop()}
        leadingAction={
          <>
            {/* One "+" carries every way of adding content: a picture or file, a workspace
                reference, the task list. The bar stays quiet; the menu explains itself. */}
            <ComposerAddMenu
              onAttachFiles={() => imageInputRef.current?.click()}
              onReference={() => editorRef.current?.openMention()}
              tasks={
                view.todo && activeProject && sessionName
                  ? {
                      completed: view.todo.completed,
                      total: view.todo.total,
                      open: taskPanelKey === viewKey(activeProject, sessionName),
                      onToggle: () =>
                        setTaskPanelKey((prev) =>
                          prev === viewKey(activeProject, sessionName)
                            ? null
                            : viewKey(activeProject, sessionName),
                        ),
                    }
                  : undefined
              }
            />
            <input
              ref={imageInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                // Reset so picking the same file twice still fires `change`.
                event.target.value = "";
                if (files.length > 0) void uploadFiles(files);
              }}
            />
            {isNewChat ? sourceToggleNode : null}
          </>
        }
        trailingAction={
          <div className="flex items-center gap-1.5">
            <ModelSelector project={activeProject ?? ""} current={model} onSelect={(value) => void switchModel(value)} />
            {/* Dictation belongs with the send button, not with the "add content" cluster:
                the right side is "how this turn goes out", the left is "what goes in it". */}
            <VoiceInputButton voice={voice} />
          </div>
        }
        inputSlot={
          <MentionEditor
            ref={editorRef}
            id="reinsman-composer"
            label="Send message"
            value={input}
            references={references}
            placeholder="Message Reinsman… (@ to reference files, / to invoke a skill)"
            autoFocus={!mobile}
            search={mentionSearch}
            slash={slashSearch}
            onChange={(text, refs) => {
              setInput(text);
              setReferences(refs);
            }}
            onAttachFiles={(files) => void uploadFiles(files)}
            onSubmit={() => void send()}
          />
        }
      >
        <AssetUrlProvider project={activeProject}>
          <ComposerAttachments
            attachments={attachments}
            uploading={uploadCount}
            onRemove={(index) => setAttachments((prev) => prev.filter((_, itemIndex) => itemIndex !== index))}
          />
        </AssetUrlProvider>
      </AiChatComposer>
    </div>
  );

  return (
    <>
      <AppLayout
        title={page === "library" ? "Library" : (activeProject && sessionName && sessionTitles[viewKey(activeProject, sessionName)]) || (sessionName ? "New session" : "Reinsman")}
        projectName={
          mode === "chat"
            ? `Chat · ${activeSource === "cloud" ? "Cloud" : "Local"}`
            : `${projects.find((entry) => entry.id === activeProject)?.name ?? ""}${activeSource === "cloud" ? " · Cloud" : ""}`
        }
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={toggleSidebar}
        onNewChat={() => { if (mobile) setSidebarCollapsed(true); activeProject ? void newSession(activeProject) : void addProject(); }}
        sidebar={
          <>
            {/* Mobile: the sidebar is an overlay, so a scrim closes it. */}
            {mobile && !sidebarCollapsed && (
              <button type="button" className="mobile-sidebar-backdrop" aria-label="Close sidebar" onClick={() => setSidebarCollapsed(true)} />
            )}
            {/* Kept mounted on every page: the sidebar is the only navigation surface (it is
                what swaps the content area), so unmounting it would strand the Library page on
                desktop. */}
            <Sidebar
              onClose={closeSidebar}
              collapsed={sidebarCollapsed}
              chatProjectIds={availableSources.map((source) => tagProject(source, CHAT_PROJECT_ID))}
              onCurrentTitleChange={updateCurrentTitle}
              page={page}
              onSelectPage={setPage}
              projects={projects}
              projectsLoading={!projectsLoaded}
              activeProject={activeProject}
              current={sessionName}
              onAddProject={() => void addProject()}
              onEditProject={(entry) => setEditingProjectEntry(entry)}
              onRenameProject={(id, name) => void renameProject(id, name)}
              onArchiveProject={(id) => void archiveProject(id)}
              onSelect={(project, name) => {
                if (mobile) setSidebarCollapsed(true);
                setPage("chat");
                void switchSession(project, name);
              }}
              onNew={(project) => {
                if (mobile) setSidebarCollapsed(true);
                setPage("chat");
                void newSession(project);
              }}
              onRename={(project, name, title) => void renameSession(project, name, title)}
              onDelete={(project, name) => void deleteSession(project, name)}
              onMove={(project, name, targetProject) => void moveSession(project, name, targetProject)}
            />
          </>
        }
      >
        {page === "library" && activeProject ? (
          <LibraryPage
            project={activeProject}
            onReference={(entry) => {
              // A reference carries the artifact id, not bytes: re-sending an old file costs nothing
              // and goes through the same attachment path as a fresh drop.
              setAttachments((prev) => [...prev, {
                path: entry.id,
                name: entry.name,
                kind: "media",
                artifactId: entry.id,
                mime: entry.mime,
                bytes: entry.bytes,
              }]);
              setPage("chat");
              requestAnimationFrame(() => editorRef.current?.focus());
            }}
          />
        ) : (
          <ChatPage
            activeProject={activeProject}
            sessionName={sessionName}
            view={view}
            busy={busy}
            error={error}
            isNewChat={isNewChat}
            editing={editing !== null}
            editingMessageId={editing?.messageId ?? null}
            onEditMessage={beginEdit}
            status={status}
            taskPanelOpen={!!activeProject && !!sessionName && taskPanelKey === viewKey(activeProject, sessionName)}
            onCloseTaskPanel={() => setTaskPanelKey(null)}
            onRemovePending={(id) => {
              if (activeProject && sessionName) removePending(viewKey(activeProject, sessionName), id);
            }}
            mode={mode}
            projects={projects}
            onSelectMode={(next) => void switchNewChatMode(next)}
            onSelectProject={(project) => void newSession(project)}
            onAddProject={() => void addProject()}
            hero={heroNode}
            composer={composerNode}
            mainRef={mainRef}
            transcriptViewportRef={transcriptViewportRef}
            minimapFits={minimapFits}
          />
        )}
      </AppLayout>
      {editingProjectEntry && (
        <EditProjectDialog
          project={editingProjectEntry}
          onCancel={() => setEditingProjectEntry(null)}
          onPickFolder={() => agentBridge().then((bridge) => bridge.pickFolder())}
          onSave={async (changes) => {
            await updateProject(editingProjectEntry.id, changes);
            setEditingProjectEntry(null);
          }}
          onRemove={() => void removeProjectFromDialog(editingProjectEntry.id)}
        />
      )}
    </>
  );
}

/**
 * Apply an event to the view (pure function).
 *
 * Merge rule mirrors the TUI `append_streaming_delta`: consecutive deltas of the same
 * kind merge into one segment, and a change of kind starts a new segment — so the render
 * order is naturally reasoning -> content -> tools -> content -> reasoning -> tools ...
 */
function applyWireEvent(
  view: SessionView,
  event: AgentEventWire,
  assistantId: string | null,
): SessionView {
  if (event.type !== "retrying") view = { ...view, retryStatus: null };
  switch (event.type) {
    case "retrying":
      return { ...view, retryStatus: `Connection interrupted · retrying (${event.attempt})` };
    case "compact": {
      if (!assistantId) return view;
      return {
        ...view,
        turnSegments: appendSegment(view.turnSegments, assistantId, {
          kind: "compact", text: event.content,
        }),
      };
    }
    case "content_delta": {
      if (!assistantId) return view;
      return {
        ...view,
        messages: view.messages.map((message) =>
          message.id === assistantId
            ? { ...message, content: message.content + event.text, status: "streaming" }
            : message,
        ),
        turnSegments: appendSegment(view.turnSegments, assistantId, {
          kind: "content",
          text: event.text,
        }),
      };
    }
    case "tool_started": {
      if (!assistantId) return view;
      return {
        ...view,
        turnSegments: appendSegment(view.turnSegments, assistantId, {
          kind: "tools",
          executions: [
            {
              id: event.call_id,
              call_id: event.call_id,
              tool_name: event.name,
              status: "running",
              summary: "",
              input: safeParseArgs(event.arguments),
            },
          ],
        }),
      };
    }
    case "tool_finished": {
      if (!assistantId) return view;
      return {
        ...view,
        turnSegments: updateTool(view.turnSegments, assistantId, event),
      };
    }
    case "todo_updated": {
      // Task-ledger change: update only the structured view, not the message stream — the
      // task card is a "current progress" indicator independent of the transcript, and
      // every `todo` tool call by the model refreshes it.
      return { ...view, todo: event.todo };
    }
    case "compression_started": {
      // Give the status line an explicit signal during compression (mirrors the TUI's "Compressing context").
      return { ...view, compressing: true };
    }
    case "compression_finished": {
      return { ...view, compressing: false };
    }
    case "usage": {
      return { ...view, usage: event.usage };
    }
    case "context_usage": {
      return {
        ...view,
        contextUsage: { used: event.used_tokens, limit: event.limit_tokens },
      };
    }
    case "error": {
      return {
        ...view,
        error: event.message,
        turnSegments: Object.fromEntries(Object.entries(view.turnSegments).map(([id, segments]) => [
          id,
          segments.map((segment) => segment.kind === "tools" ? {
            ...segment,
            executions: segment.executions.map((execution) => execution.status === "running" ? {
              ...execution, status: "error" as const, error: "Task ended; execution status needs confirmation",
            } : execution),
          } : segment),
        ])),
        busy: false,
        compressing: false,
        messages: view.messages.map((message) =>
          message.id === assistantId ? { ...message, status: "error" } : message,
        ),
      };
    }
    case "notice": {
      // Neutral inline hint (e.g. images dropped, continuing). Appended as its own content
      // segment so it survives the turn without being mistaken for model output.
      if (!assistantId) return view;
      return {
        ...view,
        turnSegments: appendSegment(view.turnSegments, assistantId, {
          kind: "content",
          text: event.text,
        }),
      };
    }
    case "finished": {
      return {
        ...view,
        busy: false,
        compressing: false,
        messages: view.messages.map((message) =>
          message.id === assistantId ? { ...message, status: "complete", stopReason: event.stop_reason } : message,
        ),
      };
    }
    default:
      return view;
  }
}

function appendSegment(
  segments: Record<string, AiSegment[]>,
  assistantId: string,
  segment: AiSegment,
): Record<string, AiSegment[]> {
  const current = segments[assistantId] ?? [];
  const last = current.at(-1);
  if (segment.kind === "content" && last?.kind === "content") {
    return {
      ...segments,
      [assistantId]: [...current.slice(0, -1), { ...last, text: last.text + segment.text }],
    };
  }
  if (segment.kind === "tools" && last?.kind === "tools") {
    return {
      ...segments,
      [assistantId]: [
        ...current.slice(0, -1),
        { ...last, executions: [...last.executions, ...segment.executions] },
      ],
    };
  }
  return { ...segments, [assistantId]: [...current, segment] };
}

function updateTool(
  segments: Record<string, AiSegment[]>,
  assistantId: string,
  event: Extract<AgentEventWire, { type: "tool_finished" }>,
): Record<string, AiSegment[]> {
  const current = segments[assistantId] ?? [];
  const next = [...current];
  let fallback: { segmentIndex: number; executionIndex: number } | null = null;
  for (let segmentIndex = next.length - 1; segmentIndex >= 0; segmentIndex -= 1) {
    const segment = next[segmentIndex];
    if (segment.kind !== "tools") continue;
    let executionIndex = segment.executions.length - 1;
    while (executionIndex >= 0 && segment.executions[executionIndex].call_id !== event.call_id) {
      executionIndex -= 1;
    }
    if (executionIndex < 0) continue;
    if (segment.executions[executionIndex].status !== "running") {
      fallback ??= { segmentIndex, executionIndex };
      continue;
    }
    fallback = { segmentIndex, executionIndex };
    break;
  }
  if (fallback) {
    const { segmentIndex, executionIndex } = fallback;
    const segment = next[segmentIndex];
    if (segment.kind !== "tools") return segments;
    const executions = [...segment.executions];
    executions[executionIndex] = {
      ...executions[executionIndex],
      status: event.ok ? "complete" : "error",
      summary: event.output.slice(0, 200),
      result_json: event.output,
      // Rich render parts (docs/render-parts.md). Empty = the card renders `result_json` as text.
      parts: event.parts ?? [],
      error: event.ok ? null : event.output,
      error_kind: event.error_kind,
    };
    next[segmentIndex] = { ...segment, executions };
  }
  return {
    ...segments,
    [assistantId]: next,
  };
}

/**
 * Rebuild the view from a session snapshot (used when subscribing to a session with
 * accumulated history).
 *
 * The snapshot is an `ItemWire` sequence (message / tools); all assistant / tool entries
 * between two user messages are merged into the **same turn** assistant (consistent with
 * the live stream's "one assistantId per turn"). Returns the view + the last assistant
 * turn id (as the landing spot for subsequent deltas).
 */
function viewFromSnapshot(snapshot: SessionSnapshot): {
  view: SessionView;
  lastAssistantId: string | null;
} {
  const messages: AiTranscriptMessage[] = [];
  const turnSegments: Record<string, AiSegment[]> = {};
  let currentAssistantId: string | null = null;

  const ensureAssistant = (): string => {
    if (!currentAssistantId) {
      const id = nextId();
      currentAssistantId = id;
      messages.push({ id, role: "assistant", content: "", status: "complete" });
      turnSegments[id] = [];
    }
    return currentAssistantId;
  };

  // Preserve order + merge adjacent same-kind: consecutive content / tools segments merge
  // into one, consistent with the live stream (appendSegment). No cross-kind merging; time order preserved.
  const pushSegment = (id: string, segment: AiSegment): void => {
    const list = turnSegments[id];
    const last = list.at(-1);
    if (segment.kind === "content" && last?.kind === "content") {
      list[list.length - 1] = { ...last, text: last.text + segment.text };
      return;
    }
    if (segment.kind === "tools" && last?.kind === "tools") {
      list[list.length - 1] = { ...last, executions: [...last.executions, ...segment.executions] };
      return;
    }
    list.push(segment);
  };

  for (const item of snapshot.items) {
    if (item.kind === "compact" || (item.kind === "message" && item.role === "summary")) {
      // Same projection as the live compact event; also compatible with old summary snapshots.
      const id = ensureAssistant();
      pushSegment(id, { kind: "compact", text: item.content });
      continue;
    }
    if (item.kind === "message") {
      if (item.role === "user") {
        messages.push({
          id: nextId(),
          role: "user",
          status: "complete",
          ...restoreUserMessage(item.content, item.parts),
        });
        currentAssistantId = null;
        continue;
      }
      // assistant / system / error land on the assistant turn.
      const id = ensureAssistant();
      pushSegment(id, { kind: "content", text: item.content });
      const message = messages.find((m) => m.id === id);
      if (message) message.content += item.content;
      if (message && item.role === "error") message.status = "error";
    } else {
      const id = ensureAssistant();
      pushSegment(id, {
        kind: "tools",
        executions: item.calls.map(
          (call): AiToolExecution => ({
            id: call.id,
            call_id: call.id,
            tool_name: call.name,
            // Restored from the snapshot: the result now lives in the view (it used to be lost on
            // session switch / restart because tool results only existed in live events).
            status: call.ok === false ? "error" : "complete",
            summary: (call.output ?? "").slice(0, 200),
            result_json: call.output ?? undefined,
            parts: call.parts ?? [],
            input: safeParseArgs(call.arguments),
          }),
        ),
      });
    }
  }

  if (snapshot.running) {
    const id = ensureAssistant();
    const current = messages.find((message) => message.id === id);
    if (current) current.status = "streaming";
  }

  return {
    view: {
      messages,
      turnSegments,
      busy: snapshot.running,
      retryStatus: null,
      error: "",
      loading: false,
      todo: snapshot.todo,
      compressing: false,
      contextUsage: null,
      usage: null,
      pending: [],
    },
    lastAssistantId: currentAssistantId,
  };
}

function safeParseArgs(args: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(args);
    return typeof parsed === "object" && parsed ? parsed : undefined;
  } catch {
    return undefined;
  }
}
