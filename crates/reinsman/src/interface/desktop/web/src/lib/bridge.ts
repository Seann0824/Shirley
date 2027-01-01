// SDK bridge: Tauri command/event <-> AgentEventWire.
//
// Design principles (see docs/desktop-interface.md, docs/multi-session.md, docs/projects.md):
// The frontend does not reimplement the agent; it only consumes the AgentEvent produced
// by the Rust side's run_stream() (mapped via to_wire).
//
// Multi-project multi-session: every event carries its source `project` + `session`. The
// frontend opens one subscription **per session** (`openSession`): first take that
// session's view snapshot to rebuild the transcript, then layer on subsequent events;
// `unsubscribe` on switching away. A project is an "associated workspace directory" —
// one project hosts multiple sessions.

import type {
  AgentEventWire,
  SessionSnapshot,
  StateSnapshotWire,
  TrajectoryWindowWire,
} from "@/types/wire";
import { providerBridge, mockProviderBridge, selectionKey, type ProviderBridge } from "@/lib/model-providers";

/**
 * An artifact served as **text** rather than as a URL.
 *
 * HTML artifacts must be fetched as source and injected with `srcDoc`: loading them as a document
 * would run generated code on the page's own origin (see `docs/render-parts.md`).
 */
export type AssetTextResult = { text: string; mime: string; truncated: boolean };

/** One candidate path resolved against a project's workspace roots (mirrors Rust `ResolvedPathWire`). */
export type ResolvedPath = {
  /** The spelling the page asked about, echoed so a batch's answers line up. */
  input: string;
  /** Workspace-relative path of the file that was found (`null` = nothing there). */
  path: string | null;
  /** File name only -- the label the chat chip shows. */
  name: string | null;
  /** Why nothing was found, already phrased for a human. */
  error: string | null;
};

/** One workspace file read as text for the preview sidebar (mirrors Rust `FileTextWire`). */
export type FileText = {
  /** Workspace-relative path (the sidebar's key, never an absolute path). */
  path: string;
  name: string;
  /** The requested window of the document. */
  text: string;
  mime: string;
  /** Total lines in the (byte-capped) document, so a viewer can page. */
  total_lines: number;
  /** First line of this window, 1-based. */
  start_line: number;
  /** Whether anything was left out (byte cap or line cap). */
  truncated: boolean;
};

/**
 * One entry in the media library (mirrors Rust's `LibraryEntry`).
 *
 * The library is the *only* way media reaches the model: the composer uploads bytes into it and
 * then references `id` in the prompt, so the transcript and the session log carry a short
 * reference instead of base64. `id` is what `media`/`assetUrl`/`assetText` take.
 */
export type LibraryEntry = { id: string; name: string; mime: string; bytes: number; addedMs: number };

/** Result of ingesting local files: per-path failures do not fail the whole batch. */
export type IngestResult = { entries: LibraryEntry[]; errors: string[] };

/** Subscription handle for one session: snapshot + unsubscribe. */
export type SessionSubscription = {
  snapshot: SessionSnapshot;
  unsubscribe: () => void;
};

/** A selectable model (aligned with Rust's `ModelEntryWire`). */
export type ModelEntry = {
  label: string;
  value: string;
  provider: string;
};

/** Entry selectable for `@` references (aligned with Rust's `FileEntryWire`). */
export type FileEntry = {
  path: string;
  name: string;
  kind: "file" | "dir";
};

/** `/` skill candidate entry (aligned with Rust's `SkillEntryWire`). */
export type SkillEntry = {
  /** Skill name (matched by the `/<name>` entry). */
  name: string;
  /** Skill description (candidate subtitle). */
  description: string;
};

/** One saved memory entry (aligned with Rust's `MemoryEntryWire`, read-only P0). */
export type MemoryEntry = {
  /** Stable entry id (also the markdown file's stem). */
  id: string;
  /** Which curator section the entry lives in. */
  entry_type: "preference" | "fact" | "event" | "procedure";
  /** Personal memory or scoped to a project. */
  domain: "personal" | "project";
  subject: string;
  /** ISO timestamp when the entry was written. */
  created_at: string;
  /** ISO timestamp when the fact became true (optional). */
  valid_from: string | null;
  /** Id of the entry this one replaces (version chain). */
  supersedes: string | null;
  status: "active" | "superseded" | "unconfirmed";
  confidence: "high" | "medium" | "low";
  /** When the entry applies (e.g. a project or topic). */
  scope: string | null;
  utility: number | null;
  usage_count: number | null;
  /** Provenance strings (session ids, file paths, URLs). */
  source: string[];
  /** Markdown body. */
  body: string;
  /** Path relative to the memory root that holds the entry. */
  path: string;
};

/** A project = an associated workspace directory (aligned with Rust's `ProjectEntryWire`). */
export type ProjectEntry = {
  /** Project id (canonical path string) — used for rename / archive / restore. */
  id: string;
  /** Display name (renameable). */
  name: string;
  /** Display path of the primary workspace root (agent working dir + session-storage key). */
  path: string;
  /**
   * Additional source folders attached to this project (primary excluded). A project may span
   * several local checkouts; file tools / `@` search resolve paths against the primary root first,
   * then these. Session storage stays keyed on the primary `path`.
   */
  extra_paths?: string[];
  /** Whether archived (archived projects are hidden by default and can be restored from the archive list). */
  archived: boolean;
  /** Last opened time (Unix ms) — the list is sorted by it descending. */
  last_opened_ms: number;
};

/** A session (aligned with Rust's `SessionEntryWire`). */
export type SessionEntry = {
  /** Unique id (file stem), used for switch / rename / delete. */
  name: string;
  /** Display title: custom title first, otherwise falls back to `name`. */
  label: string;
  /** First user message excerpt (empty string for an empty session). */
  preview: string;
  /** Last modified time (Unix ms, 0 = unknown). */
  modified_ms: number;
  /** Number of user turns. */
  turns: number;
  /** Whether this session is currently running a turn (active in the background) — the list shows a loading spinner based on this. */
  running: boolean;
};

/** A history message replayed when restoring a session (aligned with Rust's `HistoryMessageWire`). */
export type HistoryMessage = {
  role: "user" | "assistant";
  content: string;
};

/** A subagent summary (aligned with Rust's `SubagentSummaryWire`). */
export type SubagentSummary = {
  /** Subagent id (file stem of `<id>.jsonl`). */
  id: string;
  /** `spawn` (fresh child) or `fork` (inherits the parent transcript). */
  kind: "spawn" | "fork";
  /** The task the child was given. */
  task: string;
  /** Lifecycle status: running / completed / failed / cancelled. */
  status: "running" | "completed" | "failed" | "cancelled";
  started_ms: number;
  /** Terminal time; `null` while running. */
  finished_ms: number | null;
  elapsed_ms: number;
  /** Conclusion (empty while running). */
  summary: string;
  /** Terminal stop reason (empty while running). */
  stop_reason: string;
};

/** Bridge capability description (lets the UI adapt to native vs. demo transports). */
export type BridgeCapabilities = {
  configurationScope: "local" | "demo";
  /** Whether a native folder picker exists (Tauri desktop = true; the mock bridge = false). */
  nativeFolderPicker: boolean;
};

export type AgentBridge = {
  providers: ProviderBridge;
  /** List projects. `archived = true` includes archived projects (for the archive list). */
  listProjects: (archived?: boolean) => Promise<ProjectEntry[]>;
  /**
   * Open the native folder picker to create a new project (already-registered
   * directories are deduplicated by path / restored if archived). Returns `null` if the
   * user cancels.
   */
  addProject: () => Promise<ProjectEntry | null>;
  /** Describe this bridge's capabilities (native folder picker availability etc.). */
  capabilities: () => BridgeCapabilities;
  /** Rename a project: display name only; path / session data untouched. */
  renameProject: (project: string, name: string) => Promise<void>;
  /** Archive a project: only sets the flag, no disk data deleted (restorable from the archive). */
  archiveProject: (project: string) => Promise<void>;
  /** Restore a project from the archive. */
  restoreProject: (project: string) => Promise<void>;
  /**
   * Edit a project (the "Edit project" dialog): rename and/or replace its source-folder set.
   * `folders` is a whole replacement; `primary` (when given) must be one of them. Changing the
   * primary folder moves the agent working dir + session storage, so the runtime is rebuilt.
   * Returns the updated entry (with `extra_paths` recomputed).
   */
  updateProject: (
    project: string,
    changes: { name?: string; primary?: string; folders?: string[] },
  ) => Promise<ProjectEntry>;
  /**
   * Open the native folder picker and return the chosen absolute path **without registering it**
   * (used by the "Add folder" button inside the Edit-project dialog). Returns `null` if cancelled
   * or when no native picker is available (mock mode).
   */
  pickFolder: () => Promise<string | null>;

  /**
   * Start a turn for the given session. Events are pushed back via that session's
   * subscription (`openSession`), not through a direct send callback.
   *
   * `references` are the workspace paths from `@` references; the Rust side composes
   * them into this turn's prompt. `images` are pasted images as `data:` URLs; they are
   * sent as structured `ContentPart::Image` parts (not folded into the prompt text).
   */
  send: (
    project: string,
    session: string,
    text: string,
    references: string[],
    images: string[],
  ) => Promise<void>;
  /**
   * Edit the **last user message** and resend: rewinds that turn (drops the old user
   * message and every reply after it, in memory and on disk) and sends `text` as a new
   * turn. Same "option A" semantic as the TUI's `/rewind`.
   */
  resend: (
    project: string,
    session: string,
    text: string,
    references: string[],
    images: string[],
  ) => Promise<void>;
  /** Request cancellation of the given session's current turn. */
  cancel: (project: string, session: string) => Promise<void>;
  /**
   * Subscribe to the **content-free** runtime-status stream (`status://event`). Separate
   * from `openSession`: the status channel ticks
   * even when no `AgentEvent` arrives (that is what makes stall detection possible), and it
   * carries no prompt / output / tool-argument text. Returns an unsubscribe handle.
   */
  subscribeStatus: (onStatus: (snapshot: StateSnapshotWire) => void) => Promise<() => void>;
  /**
   * Subscribe to a session: returns a view snapshot (to rebuild the transcript) + an
   * unsubscribe handle. Subsequent events for that session are pushed back via
   * `onEvent` (including background sessions — the `project` / `session` fields mark
   * the source).
   */
  openSession: (
    project: string,
    session: string,
    onEvent: (event: AgentEventWire) => void,
  ) => Promise<SessionSubscription>;
  /** Model name of the given project's current session, for footer display. */
  modelName: (project: string) => Promise<string>;
  /** List the models available from the current project's endpoint. */
  listModels: (project: string) => Promise<ModelEntry[]>;
  /** Hot-swap the model: no Agent rebuild, only `ModelConfig::model`. */
  setModel: (project: string, value: string, session?: string) => Promise<void>;
  /**
   * Mint a URL for an artifact id (`docs/render-parts.md` P1).
   *
   * The id is an opaque, project-scoped artifact reference; what comes back is a URL the webview
   * can load (`reinsman-asset://` on desktop). The render layer never
   * sees a filesystem path, and a handle that no longer resolves simply 404s.
   */
  assetUrl: (project: string, id: string) => Promise<string>;
  /**
   * Read an artifact as text (interactive HTML artifacts). Rejects when the artifact is not
   * textual; callers degrade to the file card instead of showing an empty frame.
   */
  assetText: (project: string, id: string) => Promise<AssetTextResult>;
  /**
   * Put local files into the media library by **path** (desktop only: the frontend can only
   * learn a path through the native picker or a desktop drop event). Bytes never cross the
   * bridge, so a 500MB video costs nothing here.
   */
  ingestPaths: (project: string, paths: string[]) => Promise<IngestResult>;
  /**
   * Put one file's **bytes** into the media library (a browser drop reveals no path).
   */
  ingestBytes: (project: string, name: string, mime: string, file: Blob) => Promise<LibraryEntry>;
  /** Search workspace files by keyword (for `@` references, pure application layer). */
  searchFiles: (project: string, query: string) => Promise<FileEntry[]>;
  /**
   * Resolve file references found in a message into real workspace files
   * (`docs/file-preview-sidebar.html`).
   *
   * The page extracts candidate spellings (a relative path, a `reinsman-file:` link, a `file://`
   * URL); the answer says what exists and — crucially — **where**, spelled relative to the
   * workspace. Nothing absolute ever comes back.
   */
  resolvePaths: (project: string, paths: string[]) => Promise<ResolvedPath[]>;
  /**
   * Read a workspace file as text for the preview sidebar.
   *
   * Same boundary as the `read` tool: roots-constrained resolution, suspected secrets refused,
   * payload capped (`truncated` tells the viewer to say so).
   */
  fileText: (project: string, path: string, startLine?: number, lineCount?: number) => Promise<FileText>;
  /** Mint a loadable URL for a workspace file — the bytes channel (pictures, PDFs, media). */
  fileUrl: (project: string, path: string) => Promise<string>;
  /** List the skills visible to a project's current session (for `/` candidates). */
  listSkills: (project: string) => Promise<SkillEntry[]>;
  /** Read every saved memory entry (global + workspace roots, merged; read-only). */
  listMemory: (project: string) => Promise<MemoryEntry[]>;
  /** Read the always-on `core.md` layer, or null when no core file exists. */
  memoryCore: (project: string) => Promise<string | null>;
  /** Activate a skill in a given session of a project (the `/<skill-name>` entry, same semantics as the TUI). */
  activateSkill: (project: string, session: string, name: string) => Promise<void>;
  /** List all sessions of a project (most recently modified first). */
  listSessions: (project: string) => Promise<SessionEntry[]>;
  /** A project's current session name (null if none). */
  currentSession: (project: string) => Promise<string | null>;
  /** Create a session, optionally named (empty title = anonymous), and switch to it. */
  newSession: (project: string, title: string | null) => Promise<SessionEntry>;
  /** Switch to the given session. */
  switchSession: (project: string, name: string) => Promise<void>;
  /** Rename a session: title only, not the identity / content. */
  renameSession: (project: string, name: string, title: string) => Promise<void>;
  /** Delete a session (log and title included). */
  deleteSession: (project: string, name: string) => Promise<void>;
  /** Move a session to another project (cross-project log and title migration). Does not auto-switch to the target session. */
  moveSession: (project: string, name: string, targetProject: string) => Promise<void>;
  /** Replay a project's current session history (used to rebuild the transcript after switching / startup). */
  loadHistory: (project: string) => Promise<HistoryMessage[]>;

  /** List a session's subagents (from the in-memory registry, seeded from `index.jsonl`). */
  listSubagents: (project: string, session: string) => Promise<SubagentSummary[]>;
  /** Replay a subagent's transcript (`<id>.jsonl`) — the same `HistoryMessage` shape as `loadHistory`. */
  loadSubagent: (project: string, session: string, id: string) => Promise<HistoryMessage[]>;
  /** Cancel a running subagent (idempotent no-op once terminal / unknown). */
  cancelSubagent: (project: string, session: string, id: string) => Promise<void>;

  /**
   * Read a window of a session's **raw append-only log** (the trajectory view).
   *
   * Deliberately not `loadHistory`: that reads the SDK's in-memory working set, which compaction
   * has already rewritten. `fromIndex = null` asks for the tail window; the caller pages upward
   * with `fromIndex = firstIndex - count`.
   */
  loadTrajectory: (
    project: string,
    session: string,
    fromIndex: number | null,
    count: number | null,
  ) => Promise<TrajectoryWindowWire>;
};

const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>);

/** Route key: unique across projects (session names unique within a project, project ids globally). */
function routeKey(project: string, session: string): string {
  return `${project}::${session}`;
}

/** Buffer until the snapshot arrives, then discard events already included in its cursor. */
function eventRouter() {
  type Route = { onEvent: (event: AgentEventWire) => void; buffer: AgentEventWire[] | null; sequence: number };
  const routes = new Map<string, Route>();
  const deliver = (route: Route, event: AgentEventWire) => {
    const sequence = (event as AgentEventWire & { sequence?: number }).sequence;
    if (sequence !== undefined) {
      if (sequence <= route.sequence) return;
      route.sequence = sequence;
    }
    route.onEvent(event);
  };
  return {
    push(event: AgentEventWire) {
      if (event.project == null || event.session == null) return;
      const route = routes.get(routeKey(event.project, event.session));
      if (!route) return;
      if (route.buffer) route.buffer.push(event);
      else deliver(route, event);
    },
    begin(project: string, session: string, onEvent: Route["onEvent"]) {
      const key = routeKey(project, session);
      const route: Route = { onEvent, buffer: [], sequence: 0 };
      routes.set(key, route);
      return {
        finish(snapshot: SessionSnapshot) {
          if (routes.get(key) !== route) return;
          route.sequence = (snapshot as SessionSnapshot & { sequence?: number }).sequence ?? 0;
          const buffer = route.buffer ?? [];
          route.buffer = null;
          for (const event of buffer) deliver(route, event);
        },
        remove() { if (routes.get(key) !== route) return false; routes.delete(key); return true; },
      };
    },
  };
}

async function createTauriBridge(): Promise<AgentBridge> {
  const { invoke } = await import("@tauri-apps/api/core");
  const { listen } = await import("@tauri-apps/api/event");
  // One handler per session, routed by the event's `project` + `session`. `listen` is
  // registered only once — registering a new listener every turn would leave old ones
  // un-unregistered and consume events multiple times (a past bug).
  const router = eventRouter();
  // The shared listeners stay registered for the app's lifetime (see the note in
  // `subscribeStatus`).
  void (await listen<AgentEventWire>("agent://event", (event) => router.push(event.payload)));
  // Content-free status channel: a single global listener; App routes snapshots by
  // `project::session`.
  const statusListeners: Array<(snapshot: StateSnapshotWire) => void> = [];
  void (await listen<StateSnapshotWire>("status://event", (event) => {
    for (const listener of statusListeners) listener(event.payload);
  }));
  return {
    providers: providerBridge(invoke),
    async listProjects(archived) {
      return invoke<ProjectEntry[]>("agent_list_projects", { archived: archived ?? false });
    },
    async addProject() {
      return invoke<ProjectEntry | null>("agent_add_project");
    },
    capabilities() {
      return { nativeFolderPicker: true, configurationScope: "local" };
    },
    async renameProject(project, name) {
      await invoke("agent_rename_project", { project, name });
    },
    async archiveProject(project) {
      await invoke("agent_archive_project", { project });
    },
    async restoreProject(project) {
      await invoke("agent_restore_project", { project });
    },
    async updateProject(project, changes) {
      return invoke<ProjectEntry>("agent_update_project", {
        project,
        name: changes.name ?? null,
        primary: changes.primary ?? null,
        folders: changes.folders ?? null,
      });
    },
    async pickFolder() {
      return invoke<string | null>("agent_pick_folder");
    },
    async send(project, session, text, references, images) {
      await invoke("agent_send", { project, text, references, images, session });
    },
    async resend(project, session, text, references, images) {
      await invoke("agent_resend", { project, text, references, images, session });
    },
    async cancel(project, session) {
      await invoke("agent_cancel", { project, session });
    },
    async subscribeStatus(onStatus) {
      statusListeners.push(onStatus);
      return () => {
        const index = statusListeners.indexOf(onStatus);
        if (index >= 0) statusListeners.splice(index, 1);
        // The shared `listen` stays registered for the app's lifetime (like `unlisten`
        // above); only the per-callback subscription is dropped here.
      };
    },
    async openSession(project, session, onEvent) {
      const route = router.begin(project, session, onEvent);
      let snapshot: SessionSnapshot;
      try { snapshot = await invoke<SessionSnapshot>("agent_subscribe", { project, session }); }
      catch (error) { route.remove(); throw error; }
      route.finish(snapshot);
      return {
        snapshot,
        unsubscribe: () => {
          if (route.remove()) void invoke("agent_unsubscribe", { project, session }).catch(() => {});
        },
      };
    },
    async modelName(project) {
      return invoke<string>("agent_model_name", { project });
    },
    async listModels(project) {
      return invoke<ModelEntry[]>("agent_list_models", { project });
    },
    async setModel(project, value, session) {
      await invoke("agent_set_model", { project, model: value, session });
    },
    async assetUrl(project, id) {
      return invoke<string>("agent_asset_url", { project, id });
    },
    async assetText(project, id) {
      return invoke<AssetTextResult>("agent_asset_text", { project, id });
    },
    async ingestPaths(project, paths) {
      return invoke<IngestResult>("agent_ingest_paths", { project, paths });
    },
    async ingestBytes(project, name, mime, file) {
      // The native Tauri command takes `bytes: Vec<u8>`; a data URL in `text`
      // does not satisfy that contract.
      const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
      return invoke<LibraryEntry>("agent_ingest_bytes", { project, name, mime, bytes });
    },
    async searchFiles(project, query) {
      return invoke<FileEntry[]>("agent_search_files", { project, query });
    },
    async resolvePaths(project, paths) {
      return invoke<ResolvedPath[]>("agent_resolve_paths", { project, paths });
    },
    async fileText(project, path, startLine, lineCount) {
      return invoke<FileText>("agent_file_text", {
        project,
        path,
        startLine: startLine ?? null,
        lineCount: lineCount ?? null,
      });
    },
    async fileUrl(project, path) {
      return invoke<string>("agent_file_url", { project, path });
    },
    async listSkills(project) {
      return invoke<SkillEntry[]>("agent_list_skills", { project });
    },
    async listMemory(project) {
      return invoke<MemoryEntry[]>("agent_memory_list", { project });
    },
    async memoryCore(project) {
      return invoke<string | null>("agent_memory_core", { project });
    },
    async activateSkill(project, session, name) {
      await invoke("agent_activate_skill", { project, session, name });
    },
    async listSessions(project) {
      return invoke<SessionEntry[]>("agent_list_sessions", { project });
    },
    async currentSession(project) {
      return invoke<string | null>("agent_current_session", { project });
    },
    async newSession(project, title) {
      return invoke<SessionEntry>("agent_new_session", { project, title });
    },
    async switchSession(project, name) {
      await invoke("agent_switch_session", { project, name });
    },
    async renameSession(project, name, title) {
      await invoke("agent_rename_session", { project, name, title });
    },
    async deleteSession(project, name) {
      await invoke("agent_delete_session", { project, name });
    },
    async moveSession(project, name, targetProject) {
      await invoke("agent_move_session", { project, name, targetProject });
    },
    async loadHistory(project) {
      return invoke<HistoryMessage[]>("agent_load_history", { project });
    },
    async listSubagents(project, session) {
      return invoke<SubagentSummary[]>("agent_list_subagents", { project, session });
    },
    async loadSubagent(project, session, id) {
      return invoke<HistoryMessage[]>("agent_load_subagent", { project, session, id });
    },
    async cancelSubagent(project, session, id) {
      await invoke("agent_cancel_subagent", { project, session, id });
    },
    async loadTrajectory(project, session, fromIndex, count) {
      return invoke<TrajectoryWindowWire>("agent_load_trajectory", {
        project,
        session,
        fromIndex,
        count,
      });
    },
  };
}

/** Read a `Blob`/`File` as a `data:` URL (the bridge's byte carrier). */
function blobToDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(String(reader.result)));
    reader.addEventListener("error", () => reject(reader.error ?? new Error("failed to read file")));
    reader.readAsDataURL(file);
  });
}

/** Copy fixture rows so callers mutating the returned data cannot corrupt the mock store. */
function cloneRow<T>(row: T): T {
  return structuredClone(row);
}

function createMockBridge(): AgentBridge {
  const handlers = new Map<string, (event: AgentEventWire) => void>();
  const cancelled = new Set<string>();
  const assets = new Map<string, string>();
  const providers = mockProviderBridge();
  return {
    providers,
    async listProjects(archived) {
      return mockProjects
        .filter((p) => (archived ?? false) || !p.archived)
        .toSorted((a, b) => b.last_opened_ms - a.last_opened_ms)
        .map(cloneRow);
    },
    async addProject() {
      mockProjectSeq += 1;
      const id = `mock:/projects/new-project-${mockProjectSeq}`;
      const entry: ProjectEntry = {
        id,
        name: `new-project-${mockProjectSeq}`,
        path: `/projects/new-project-${mockProjectSeq}`,
        archived: false,
        last_opened_ms: Date.now(),
      };
      mockProjects.push(entry);
      mockSessionsByProject.set(id, []);
      return { ...entry };
    },
    capabilities() {
      return { nativeFolderPicker: true, configurationScope: "demo" };
    },
    async renameProject(project, name) {
      const entry = mockProjects.find((p) => p.id === project);
      if (entry) entry.name = name.trim() || entry.name;
    },
    async archiveProject(project) {
      const entry = mockProjects.find((p) => p.id === project);
      if (entry) entry.archived = true;
    },
    async restoreProject(project) {
      const entry = mockProjects.find((p) => p.id === project);
      if (entry) {
        entry.archived = false;
        entry.last_opened_ms = Date.now();
      }
    },
    async updateProject(project, changes) {
      const entry = mockProjects.find((p) => p.id === project);
      if (!entry) throw new Error(`unknown project: ${project}`);
      const folders = changes.folders ?? [entry.path, ...(entry.extra_paths ?? [])];
      if (folders.length === 0) throw new Error("at least one source folder is required");
      const primary = changes.primary ?? entry.path;
      if (!folders.includes(primary)) {
        throw new Error("the primary folder must be one of the source folders");
      }
      if (changes.name !== undefined && changes.name.trim()) entry.name = changes.name.trim();
      entry.path = primary;
      entry.extra_paths = folders.filter((folder) => folder !== primary);
      entry.last_opened_ms = Date.now();
      return { ...entry };
    },
    async pickFolder() {
      // No native picker in the browser mock: synthesise a unique fake absolute path.
      mockProjectSeq += 1;
      return `/projects/added-folder-${mockProjectSeq}`;
    },
    async send(project, session, text, references, images) {
      const key = routeKey(project, session);
      cancelled.delete(key);
      const emit = (event: AgentEventWire) => {
        if (!cancelled.has(key)) handlers.get(key)?.({ ...event, project, session });
      };
      void (async () => {
        if (references.length > 0) {
          emit({ type: "content_delta", text: `(mock) references ${references.join(", ")} · ` } as AgentEventWire);
        }
        if (images.length > 0) {
          emit({ type: "content_delta", text: `(mock) ${images.length} image(s) · ` } as AgentEventWire);
        }
        emit({ type: "content_delta", text: "(mock) received: " } as AgentEventWire);
        const chars = Array.from(text);
        const emitChars = async (index: number): Promise<void> => {
          if (index >= chars.length) return;
          await new Promise((resolve) => setTimeout(resolve, 20));
          if (cancelled.has(key)) return;
          emit({ type: "content_delta", text: chars[index] } as AgentEventWire);
          await emitChars(index + 1);
        };
        await emitChars(0);
        emit({ type: "finished", stop_reason: "completed" } as AgentEventWire);
      })();
    },
    // Mock keeps no persisted history, so "edit + resend" behaves like a plain send.
    async resend(project, session, text, references, images) {
      await this.send(project, session, text, references, images);
    },
    async cancel(project, session) {
      cancelled.add(routeKey(project, session));
    },
    async subscribeStatus() {
      // mock: no runtime status stream; return a no-op unsubscribe.
      return () => {};
    },
    async openSession(project, session, onEvent) {
      const key = routeKey(project, session);
      handlers.set(key, onEvent);
      const snapshot: SessionSnapshot = { session, items: [], running: false, todo: null };
      return {
        snapshot,
        unsubscribe: () => {
          handlers.delete(key);
        },
      };
    },
    async modelName() {
      return "mock-model";
    },
    async listModels() {
      const registry = await providers.get();
      if (registry.providers.length) {
        return registry.providers.flatMap((provider) => provider.models.map((model) => ({
          value: selectionKey(provider.id, model.id), label: model.name || model.id, provider: provider.name,
        })));
      }
      return [
        { label: "mock-model", value: "mock-model", provider: "mock" },
        { label: "mock-model-mini", value: "mock-model-mini", provider: "mock" },
      ];
    },
    async setModel() {
      // mock: no persistence, just gives the selector feedback.
    },
    async assetUrl(_project, id) {
      return assets.get(id) ?? "";
    },
    async assetText() {
      // mock: same reason -- HTML parts fall back to a file card instead of running.
      throw new Error("no artifact channel in the mock bridge");
    },
    async ingestPaths() {
      // mock: no library behind a plain browser; return nothing so the composer shows no chip.
      return { entries: [], errors: [] };
    },
    async ingestBytes(_project, name, mime, file) {
      const id = `mock-${crypto.randomUUID()}`;
      // Keep dev previews usable through the same asset resolver as the real app.
      if (mime.startsWith("image/")) assets.set(id, await blobToDataUrl(file));
      return { id, name, mime, bytes: file.size, addedMs: Date.now() };
    },
    async resolvePaths(_project, paths) {
      // mock: treat the bare spellings as workspace paths so the sidebar is debuggable in a
      // plain browser; the real answer comes from the workspace roots on the Rust side.
      return paths.map((input) => {
        const path = input.replace(/^reinsman-file:/, "");
        return { input, path, name: path.split("/").pop() ?? path, error: null };
      });
    },
    async fileText() {
      // mock: no workspace behind a plain browser -- the panel shows this instead of a blank box.
      throw new Error("no workspace channel in the mock bridge");
    },
    async fileUrl() {
      throw new Error("no workspace channel in the mock bridge");
    },
    async searchFiles(_project, query) {
      // mock: return a few fake entries so the `@` popover is debuggable in a plain browser.
      const all: FileEntry[] = [
        { path: "src/main.rs", name: "main.rs", kind: "file" },
        { path: "src/bootstrap.rs", name: "bootstrap.rs", kind: "file" },
        { path: "src/prompt.rs", name: "prompt.rs", kind: "file" },
        { path: "src/interface", name: "interface", kind: "dir" },
        { path: "README.md", name: "README.md", kind: "file" },
      ];
      const q = query.trim().toLowerCase();
      if (!q) return all;
      return all.filter((entry) => entry.path.toLowerCase().includes(q));
    },
    async listSkills() {
      // mock: return a few fake skills so the `/` popover is debuggable in a plain browser.
      return [
        { name: "commit", description: "Split and commit changes by logical theme" },
        { name: "review", description: "Review the current changes and give suggestions" },
        { name: "migrate", description: "Guidance for migrating a TS backend to Rust" },
      ];
    },
    async activateSkill() {
      // mock: activation has no side effect (the backend writes SkillRuntime).
    },
    async listMemory() {
      // mock: a couple of entries so the memory page is debuggable in a plain browser.
      return [
        {
          id: "mem-0001",
          entry_type: "preference",
          domain: "personal",
          subject: "Deliver human-readable reports as HTML",
          created_at: "2026-12-30T10:00:00Z",
          valid_from: null,
          supersedes: null,
          status: "active",
          confidence: "high",
          scope: null,
          utility: null,
          usage_count: 12,
          source: ["session:mock"],
          body: "All human-readable text deliverables should be delivered as HTML, not Markdown.",
          path: "preferences/mem-0001.md",
        },
        {
          id: "mem-0002",
          entry_type: "fact",
          domain: "project",
          subject: "Reinsman desktop is dark-only",
          created_at: "2026-12-28T09:00:00Z",
          valid_from: null,
          supersedes: "mem-0001",
          status: "superseded",
          confidence: "medium",
          scope: "reinsman",
          utility: null,
          usage_count: 1,
          source: ["file:Agent.md"],
          body: "The desktop interface ships a single dark theme.",
          path: "facts/mem-0002.md",
        },
      ] satisfies MemoryEntry[];
    },
    async memoryCore() {
      // mock: no core layer in a plain browser.
      return null;
    },
    async listSessions(project) {
      return mockSessions(project).map(cloneRow);
    },
    async currentSession(project) {
      return mockCurrentByProject.get(project) ?? null;
    },
    async newSession(project, title) {
      mockSeq += 1;
      const name = `mock-${mockSeq}`;
      const entry: SessionEntry = {
        name,
        label: title?.trim() || name,
        preview: "",
        modified_ms: Date.now(),
        turns: 0,
        running: false,
      };
      const list = mockSessionsByProject.get(project) ?? [];
      list.push(entry);
      mockSessionsByProject.set(project, list);
      mockCurrentByProject.set(project, name);
      return { ...entry };
    },
    async switchSession(project, name) {
      mockCurrentByProject.set(project, name);
    },
    async renameSession(project, name, title) {
      const entry = mockSessions(project).find((s) => s.name === name);
      if (entry) entry.label = title.trim() || name;
    },
    async deleteSession(project, name) {
      const list = mockSessionsByProject.get(project) ?? [];
      mockSessionsByProject.set(
        project,
        list.filter((s) => s.name !== name),
      );
      if (mockCurrentByProject.get(project) === name) mockCurrentByProject.delete(project);
    },
    async moveSession(project, name, targetProject) {
      const list = mockSessionsByProject.get(project) ?? [];
      const entry = list.find((s) => s.name === name);
      if (!entry) return;
      mockSessionsByProject.set(
        project,
        list.filter((s) => s.name !== name),
      );
      const target = mockSessionsByProject.get(targetProject) ?? [];
      target.push(entry);
      mockSessionsByProject.set(targetProject, target);
      if (mockCurrentByProject.get(project) === name) mockCurrentByProject.delete(project);
    },
    async loadHistory() {
      return [];
    },
    async listSubagents() {
      return [];
    },
    async loadSubagent() {
      return [];
    },
    async cancelSubagent() {
      // mock: no-op.
    },
    async loadTrajectory(_project, session, fromIndex, count) {
      // mock: a short fixture so the trajectory view renders standalone under `npm run dev`.
      // Honors `fromIndex` / `count` the way the backend window does, so the tail-polling path
      // can be exercised in the browser too.
      const total = MOCK_TRAJECTORY.length;
      const size = count ?? total;
      const start = fromIndex === null ? Math.max(0, total - size) : Math.min(fromIndex, total);
      const end = Math.min(start + size, total);
      return {
        session,
        total,
        from_index: start,
        turns_before: MOCK_TRAJECTORY.slice(0, start).filter((entry) => entry.role === "user").length,
        entries: MOCK_TRAJECTORY.slice(start, end),
      };
    },
  };
}

const MOCK_TRAJECTORY: TrajectoryWindowWire["entries"] = [
  { role: "system", index: 0, content: "You are Reinsman, a coding agent." },
  { role: "user", index: 1, content: "读一下 src/main.rs 并总结。", images: 0 },
  {
    role: "assistant",
    index: 2,
    content: "先看文件。",
    reasoning: "用户要看 main.rs，先调 read 工具。",
    tool_calls: [{ id: "call_1", name: "read", arguments: '{"path":"src/main.rs"}' }],
  },
  { role: "tool", tool_call_id: "call_1", index: 3, content: "1\tfn main() { ... }", images: 0 },
  {
    role: "assistant",
    index: 4,
    content: "`src/main.rs` 只有 5 行，直接调用 `reinsman::run()`。",
    reasoning: "读到了，回答。",
    tool_calls: [],
  },
  { role: "context_summary", index: 5, content: "<current_goal>总结 main.rs</current_goal>" },
];

// mock state: lets the multi-project / multi-session UI be debugged independently under a plain-browser `npm run dev`.
let mockProjectSeq = 1;
let mockSeq = 0;
const mockProjects: ProjectEntry[] = [
  {
    id: "mock:/projects/reinsman",
    name: "Reinsman",
    path: "/projects/reinsman",
    archived: false,
    last_opened_ms: Date.now(),
  },
  {
    id: "mock:/projects/shiwen",
    name: "shiwen",
    path: "/projects/shiwen",
    archived: false,
    last_opened_ms: Date.now() - 3_600_000,
  },
  {
    id: "mock:/projects/old",
    name: "old project",
    path: "/projects/old",
    archived: true,
    last_opened_ms: Date.now() - 86_400_000,
  },
];
const mockSessionsByProject = new Map<string, SessionEntry[]>([
  [
    "mock:/projects/reinsman",
    [
      { name: "mock-1", label: "Migration task", preview: "Migrate the TS backend to Rust", modified_ms: Date.now() - 60_000, turns: 3, running: false },
      { name: "mock-2", label: "mock-2", preview: "Write a bash tool", modified_ms: Date.now() - 3_600_000, turns: 1, running: false },
    ],
  ],
  [
    "mock:/projects/shiwen",
    [
      { name: "mock-3", label: "shiwen UI", preview: "Align markdown rendering", modified_ms: Date.now() - 120_000, turns: 2, running: false },
    ],
  ],
]);
const mockCurrentByProject = new Map<string, string>([
  ["mock:/projects/reinsman", "mock-1"],
  ["mock:/projects/shiwen", "mock-3"],
]);
function mockSessions(project: string): SessionEntry[] {
  return (mockSessionsByProject.get(project) ?? []).toSorted((a, b) => b.modified_ms - a.modified_ms);
}


let cached: Promise<AgentBridge> | null = null;

export function agentBridge(): Promise<AgentBridge> {
  // Transport selection:
  // - inside Tauri   -> native invoke / listen
  // - plain browser  -> mock (debug the UI standalone with `npm run dev`)
  cached ??= isTauri ? createTauriBridge() : Promise.resolve(createMockBridge());
  // A failed first connection must be retryable.
  const pending = cached;
  void pending.catch(() => { if (cached === pending) cached = null; });
  return pending;
}
