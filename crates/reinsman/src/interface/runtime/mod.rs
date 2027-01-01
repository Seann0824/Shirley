//! Shared multi-project runtime core.
//!
//! This module is the **interface-agnostic orchestration layer** that the Tauri shell
//! (`interface/desktop/shell.rs`) is a thin wrapper over. It owns:
//!
//! - the [`ProjectRegistry`] (which directories are projects),
//! - the lazily-loaded per-project [`ProjectRuntime`] map (each = one [`AgentFactory`]
//!   + one [`SessionManager`]),
//! - the per-`project::session` cancel handles,
//! - the **turn driver** ([`ProjectRuntimeManager::spawn_turn`]) that takes a session's
//!   `Agent`, streams `run_stream`, feeds every `AgentEvent` back into the session and
//!   fans it out through a transport-supplied `sink`,
//! - all the query commands (projects / sessions / model / files / skills / subagents)
//!   and the wire DTOs they return.
//!
//! The core never holds a socket or a Tauri handle. Events leave it through a
//! `sink: Arc<dyn Fn(AgentEventWire)>`: the desktop passes a **no-op** sink (its events
//! flow through the per-session `Session::publish` channel, drained by a Tauri pump).
//!
//! See `docs/desktop-interface.md` for the design rationale.

#![cfg_attr(
    not(feature = "desktop"),
    allow(
        dead_code,
        reason = "only the desktop shell consumes this core; a TUI-only build compiles it unused"
    )
)]

use std::collections::HashMap;
use std::panic::AssertUnwindSafe;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use futures::{FutureExt, StreamExt};
use reinsman_sdk::{
    Agent, AgentEvent, Content, ContentPart, ImagePart, ImageSource, Message, RunResult,
    StopReason, Usage,
};
use serde::Serialize;

use crate::artifact::{ArtifactStore, LibraryEntry, human_bytes};
use tokio::sync::{Mutex, broadcast, oneshot};

use super::desktop::wire::{AgentEventWire, SessionSnapshotWire, StateSnapshotWire, TaskViewWire};
use crate::bootstrap::AgentFactory;
use crate::interface::session::SessionManager;
use crate::project::{ProjectEntry, ProjectRegistry};
use crate::session::{
    LogWindow, SessionCatalog, SessionEntry, first_user_message, sanitize_title, title_prompt,
};
use crate::subagent::{SubagentInfo, SubagentManager};
use crate::todo::TaskView;

/// Pseudo project id for Chat mode: a project not in the registry, assembled from a
/// fixed chat root.
pub const CHAT_PROJECT_ID: &str = "__chat__";

/// Runtime for a single project: one assembled factory + its multi-session orchestrator.
pub struct ProjectRuntime {
    pub factory: Arc<AgentFactory>,
    pub sessions: SessionManager,
}

/// Event sink the transport supplies to receive wire events from the turn driver.
pub type EventSink = Arc<dyn Fn(AgentEventWire) + Send + Sync>;

/// Status sink for the **content-free** runtime-status stream (`status://event` on desktop).
/// Deliberately separate from [`EventSink`]: the render channel
/// carries content and only fires on `AgentEvent`; the status channel ticks even when nothing else
/// happens (that is the whole point of stall detection). See `docs/agent-status.md` §6.1.
pub type StatusSink = Arc<dyn Fn(StateSnapshotWire) + Send + Sync>;

/// A shared, interface-agnostic multi-project runtime manager.
pub struct ProjectRuntimeManager {
    registry: Arc<Mutex<ProjectRegistry>>,
    runtimes: Arc<Mutex<HashMap<String, Arc<Mutex<ProjectRuntime>>>>>,
    cancels: Arc<Mutex<HashMap<String, oneshot::Sender<()>>>>,
    sink: EventSink,
    /// Content-free runtime-status fan-out (separate channel; no-op by default).
    status_sink: StatusSink,
    /// If `Some`, the `__chat__` pseudo project resolves to this root.
    /// If `None`, `__chat__` is rejected.
    chat_root: Option<PathBuf>,
    /// Asset handles (`docs/render-parts.md` P1): `<handle>` -> (absolute file, mime).
    ///
    /// The render channel never accepts a path. A `RenderPart` carries an opaque artifact id and
    /// nothing else; [`Self::asset_handle`] validates that id against the *project's* artifact jail
    /// and mints a handle; the transport (`reinsman-asset://` on desktop) turns the handle back
    /// into bytes. A handle is unguessable and revocable (drop the entry), and it is only mintable
    /// through an app-local command -- which is also how "an `<img>` tag cannot carry an
    /// Authorization header" is solved.
    ///
    /// A `std::sync::Mutex` on purpose: the Tauri scheme handler is a synchronous function.
    assets: Arc<std::sync::Mutex<HashMap<String, AssetEntry>>>,
}

/// One minted asset handle. Deliberately holds the *resolved* jail file, not an id to re-resolve:
/// resolution already happened once, under the project's own jail.
#[derive(Debug, Clone)]
struct AssetEntry {
    path: PathBuf,
    mime: &'static str,
}

/// Cap on an artifact served as **text** (HTML documents are executed, not streamed).
/// Default window size of the trajectory view (the raw log reaches several MB / ~2000 lines).
const TRAJECTORY_DEFAULT_COUNT: usize = 200;
/// Upper bound on one trajectory window request.
const TRAJECTORY_MAX_COUNT: usize = 500;

const MAX_ASSET_TEXT_BYTES: usize = 2 * 1024 * 1024;

/// Cap on lines served in one preview window. The sidebar scrolls; a viewer asks for more only
/// when the human asks to see more.
const MAX_FILE_TEXT_LINES: usize = 5000;

/// One candidate path resolved against a project's workspace roots.
#[derive(Debug, Clone, Serialize)]
pub struct ResolvedPathWire {
    /// The spelling the page asked about, echoed so a batch's answers line up.
    pub input: String,
    /// Workspace-relative path of the file that was found.
    pub path: Option<String>,
    /// File name only -- the label the chat chip shows.
    pub name: Option<String>,
    /// Why nothing was found, already phrased for a human.
    pub error: Option<String>,
}

/// One workspace file handed to the preview sidebar as text.
#[derive(Debug, Clone, Serialize)]
pub struct FileTextWire {
    /// Workspace-relative path (the sidebar's key, never an absolute path).
    pub path: String,
    /// File name only.
    pub name: String,
    /// The requested window of the document.
    pub text: String,
    /// Mime the extension resolved to (unknown extensions read as plain text).
    pub mime: &'static str,
    /// Total lines in the (byte-capped) document, so a viewer can page.
    pub total_lines: usize,
    /// First line of this window, 1-based.
    pub start_line: usize,
    /// Whether anything was left out (byte cap or line cap).
    pub truncated: bool,
}

/// Turn a link spelling from a message into a plain path reference.
///
/// `reinsman-file:<relative>`, `file://<absolute-inside-workspace>` and a bare spelling all
/// converge here, so the boundary check downstream only ever sees one syntax. Percent-escapes are
/// decoded because a URL-shaped reference arrives encoded.
fn normalize_reference(input: &str) -> String {
    let trimmed = input
        .trim()
        .trim_matches(|character| matches!(character, '"' | '\'' | '`'));
    let stripped = if let Some(rest) = trimmed.strip_prefix("reinsman-file:") {
        rest.trim_start_matches("//")
    } else if let Some(rest) = trimmed.strip_prefix("file://") {
        rest.strip_prefix("localhost").unwrap_or(rest)
    } else {
        trimmed
    };
    percent_decode(stripped)
}

/// Decode `%XX` escapes; anything malformed is left as written.
fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let high = (bytes[index + 1] as char).to_digit(16);
            let low = (bytes[index + 2] as char).to_digit(16);
            if let (Some(high), Some(low)) = (high, low) {
                out.push((high * 16 + low) as u8);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Resolve one reference against the project's roots: the first root that actually contains the
/// file wins (primary root first), matching what `read` / `write` / `@`-search do.
///
/// Returns the resolved absolute file plus its workspace-relative spelling. An absolute path
/// inside a root is translated first (`relative_to_root`); an absolute path outside every root
/// stays absolute and therefore resolves to `None` -- the boundary is the SDK's `WorkSpace`.
fn resolve_reference(roots: &[PathBuf], reference: &str) -> Option<(PathBuf, String)> {
    for root in roots {
        let relative = crate::tools::read::relative_to_root(root, reference);
        if Path::new(&relative).is_absolute() {
            continue;
        }
        let resolved = reinsman_sdk::workspace::WorkSpace::new(root.clone())
            .ok()
            .and_then(|workspace| workspace.resolve(&relative).ok())
            .filter(|resolved| resolved.exists());
        if let Some(resolved) = resolved {
            return Some((resolved, relative));
        }
    }
    None
}

/// The file name of a workspace-relative path, falling back to the whole path.
fn file_name_of(relative: &str) -> String {
    Path::new(relative).file_name().map_or_else(
        || relative.to_owned(),
        |name| name.to_string_lossy().into_owned(),
    )
}

/// An artifact handed over as text: what an interactive renderer needs to run it.
#[derive(Debug, Clone, serde::Serialize)]
pub struct AssetText {
    /// The document source, possibly cut at [`MAX_ASSET_TEXT_BYTES`].
    pub text: String,
    /// The allow-listed mime the jail resolved (never the producer's claim).
    pub mime: &'static str,
    /// Whether the source was cut, so the renderer can say so instead of silently running half a page.
    pub truncated: bool,
}

/// Above this, the handle table is reset. Handles are a cache of "the page asked for this while
/// it was on screen", not durable state: `agent_asset_url` re-mints on demand.
const MAX_ASSET_HANDLES: usize = 512;

/// Event pump / cancel key: unique across projects.
pub fn route_key(project: &str, session: &str) -> String {
    format!("{project}::{session}")
}

impl ProjectRuntimeManager {
    pub fn new(
        registry: Arc<Mutex<ProjectRegistry>>,
        chat_root: Option<PathBuf>,
        sink: EventSink,
    ) -> Self {
        Self {
            registry,
            runtimes: Arc::new(Mutex::new(HashMap::new())),
            cancels: Arc::new(Mutex::new(HashMap::new())),
            sink,
            status_sink: Arc::new(|_| {}),
            chat_root,
            assets: Arc::new(std::sync::Mutex::new(HashMap::new())),
        }
    }

    /// Install the content-free status sink (desktop emits `status://event`). Kept as a builder
    /// so existing `new()` call sites are untouched.
    pub fn with_status_sink(mut self, sink: StatusSink) -> Self {
        self.status_sink = sink;
        self
    }

    /// Register (or refresh) a project at `working_dir` so the app always has at
    /// least one project to show. Best-effort: returns the entry, or an error string.
    pub async fn register_default(&self, working_dir: PathBuf) -> Result<ProjectEntry, String> {
        self.registry
            .lock()
            .await
            .add(&working_dir, None)
            .map_err(|e| e.to_string())
    }

    /// Get (lazily loading if needed) the given project's runtime and refresh its
    /// `last_opened_ms`.
    pub async fn ensure_runtime(
        &self,
        project: &str,
    ) -> Result<Arc<Mutex<ProjectRuntime>>, String> {
        if let Some(rt) = self.runtimes.lock().await.get(project).cloned() {
            if project != CHAT_PROJECT_ID {
                self.registry.lock().await.touch(project);
            }
            return Ok(rt);
        }
        // Chat pseudo project: bypass the registry, assemble from the chat root.
        if project == CHAT_PROJECT_ID {
            let root = self
                .chat_root
                .clone()
                .ok_or_else(|| "chat project is not available in this mode".to_owned())?;
            let runtime = tokio::task::spawn_blocking(move || {
                let _ = std::fs::create_dir_all(&root);
                build_runtime(root)
            })
            .await
            .map_err(|e| e.to_string())??;
            let rt = {
                let mut map = self.runtimes.lock().await;
                let entry = map
                    .entry(project.to_owned())
                    .or_insert_with(|| Arc::new(Mutex::new(runtime)));
                Arc::clone(entry)
            };
            return Ok(rt);
        }
        let entry = self
            .registry
            .lock()
            .await
            .get(project)
            .cloned()
            .ok_or_else(|| format!("project not found: {project}"))?;
        let path = entry.path.clone();
        let extra_paths = entry.extra_paths.clone();
        let runtime =
            tokio::task::spawn_blocking(move || build_runtime_with_extra_paths(path, extra_paths))
                .await
                .map_err(|e| e.to_string())??;
        let rt = {
            let mut map = self.runtimes.lock().await;
            let entry = map
                .entry(project.to_owned())
                .or_insert_with(|| Arc::new(Mutex::new(runtime)));
            Arc::clone(entry)
        };
        self.registry.lock().await.touch(project);
        Ok(rt)
    }

    // -----------------------------------------------------------------------
    // Project commands
    // -----------------------------------------------------------------------

    pub async fn list_projects(&self, include_archived: bool) -> Vec<ProjectEntryWire> {
        let guard = self.registry.lock().await;
        guard
            .list(include_archived)
            .into_iter()
            .map(ProjectEntryWire::from)
            .collect()
    }

    /// Register a project from a filesystem path (`agent_add_project { path, name? }`).
    /// Canonicalises the path, dedupes via the registry, assembles its runtime eagerly.
    pub async fn add_project(
        &self,
        path: PathBuf,
        name: Option<String>,
    ) -> Result<ProjectEntryWire, String> {
        let entry = self
            .registry
            .lock()
            .await
            .add(&path, name)
            .map_err(|e| e.to_string())?;
        let root = entry.path.clone();
        let extra_paths = entry.extra_paths.clone();
        let runtime =
            tokio::task::spawn_blocking(move || build_runtime_with_extra_paths(root, extra_paths))
                .await
                .map_err(|e| e.to_string())??;
        self.runtimes
            .lock()
            .await
            .insert(entry.id.clone(), Arc::new(Mutex::new(runtime)));
        Ok(ProjectEntryWire::from(&entry))
    }

    /// Edit a project: rename and/or replace its source-folder set (the "Edit project" dialog).
    ///
    /// `folders` is a **whole replacement**; `primary` (when given) must be one of them. The
    /// primary folder becomes the agent working dir + session-storage key, so when it changes the
    /// cached runtime is dropped and will be rebuilt on next use (its sessions live under the new
    /// primary's storage namespace). The project `id` never changes, so the frontend route key and
    /// the runtime cache key stay stable.
    pub async fn update_project(
        &self,
        project: &str,
        name: Option<String>,
        primary: Option<PathBuf>,
        folders: Option<Vec<PathBuf>>,
    ) -> Result<ProjectEntryWire, String> {
        let previous_primary = self
            .registry
            .lock()
            .await
            .get(project)
            .map(|entry| entry.path.clone());
        let entry = self
            .registry
            .lock()
            .await
            .update(project, name, primary, folders)
            .map_err(|e| e.to_string())?;
        // The primary root decides session storage and the agent working dir; when it changed the
        // in-memory runtime is stale, so release it and let the next `ensure_runtime` rebuild.
        if previous_primary.as_deref() != Some(entry.path.as_path()) {
            self.runtimes.lock().await.remove(project);
        }
        Ok(ProjectEntryWire::from(&entry))
    }

    pub async fn rename_project(&self, project: &str, name: &str) -> Result<(), String> {
        self.registry
            .lock()
            .await
            .rename(project, name)
            .map_err(|e| e.to_string())
    }

    pub async fn archive_project(&self, project: &str) -> Result<(), String> {
        self.registry
            .lock()
            .await
            .archive(project)
            .map_err(|e| e.to_string())?;
        self.runtimes.lock().await.remove(project);
        Ok(())
    }

    pub async fn restore_project(&self, project: &str) -> Result<(), String> {
        self.registry
            .lock()
            .await
            .restore(project)
            .map_err(|e| e.to_string())
    }

    // -----------------------------------------------------------------------
    // Session commands
    // -----------------------------------------------------------------------

    pub async fn list_sessions(&self, project: &str) -> Result<Vec<SessionEntryWire>, String> {
        let runtime = self.ensure_runtime(project).await?;
        let catalog = Arc::clone(&runtime.lock().await.factory.session_catalog);
        let entries = tokio::task::spawn_blocking(move || catalog.list())
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
        let guard = runtime.lock().await;
        Ok(entries
            .into_iter()
            .map(|entry| {
                let running = guard.sessions.is_running(&entry.name);
                SessionEntryWire::from_entry(entry, running)
            })
            .collect())
    }

    pub async fn current_session(&self, project: &str) -> Result<String, String> {
        let runtime = self.ensure_runtime(project).await?;
        let guard = runtime.lock().await;
        guard
            .sessions
            .active_name()
            .map(str::to_owned)
            .ok_or_else(|| "no active session".to_owned())
    }

    pub async fn new_session(
        &self,
        project: &str,
        title: Option<String>,
    ) -> Result<String, String> {
        let runtime = self.ensure_runtime(project).await?;
        let mut guard = runtime.lock().await;
        guard.sessions.create_new(title.as_deref())
    }

    pub async fn switch_session(&self, project: &str, name: &str) -> Result<String, String> {
        let runtime = self.ensure_runtime(project).await?;
        let mut guard = runtime.lock().await;
        guard.sessions.switch_to(name)
    }

    pub async fn rename_session(
        &self,
        project: &str,
        name: &str,
        title: &str,
    ) -> Result<(), String> {
        let runtime = self.ensure_runtime(project).await?;
        let catalog = Arc::clone(&runtime.lock().await.factory.session_catalog);
        let name = name.to_owned();
        let title = title.to_owned();
        tokio::task::spawn_blocking(move || catalog.rename(&name, &title))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())
    }

    pub async fn delete_session(&self, project: &str, name: &str) -> Result<(), String> {
        let runtime = self.ensure_runtime(project).await?;
        runtime.lock().await.sessions.delete_session(name)?;
        let catalog = Arc::clone(&runtime.lock().await.factory.session_catalog);
        let name = name.to_owned();
        tokio::task::spawn_blocking(move || catalog.delete(&name))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())
    }

    pub async fn move_session(
        &self,
        project: &str,
        name: &str,
        target_project: &str,
    ) -> Result<(), String> {
        if project == target_project {
            return Err("source and target projects are the same".to_owned());
        }
        let source = self.ensure_runtime(project).await?;
        let target = self.ensure_runtime(target_project).await?;
        {
            let mut guard = source.lock().await;
            guard.sessions.forget_session(name)?;
        }
        let dest_dir = target
            .lock()
            .await
            .factory
            .session_catalog
            .storage_dir()
            .ok_or_else(|| "the target project does not support a session directory".to_owned())?;
        let catalog = Arc::clone(&source.lock().await.factory.session_catalog);
        let name = name.to_owned();
        tokio::task::spawn_blocking(move || catalog.move_to(&name, &dest_dir))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())
    }

    // -----------------------------------------------------------------------
    // Turn driver
    // -----------------------------------------------------------------------

    /// Compose prompt + references, then drive one turn.
    pub async fn send(
        &self,
        project: &str,
        session: Option<String>,
        text: String,
        references: Vec<String>,
        images: Vec<String>,
    ) -> Result<(), String> {
        let store = {
            let runtime = self.ensure_runtime(project).await?;
            let guard = runtime.lock().await;
            Arc::clone(&guard.factory.artifacts)
        };
        let prompt = compose_prompt(&text, &references);
        let user_content = user_content(&store, &prompt, &images);
        self.spawn_turn(project, session, text, user_content).await
    }

    /// Rewind the last turn, then send the edited text as a new turn.
    pub async fn resend(
        &self,
        project: &str,
        session: Option<String>,
        text: String,
        references: Vec<String>,
        images: Vec<String>,
    ) -> Result<(), String> {
        let runtime = self.ensure_runtime(project).await?;
        let store = {
            let mut guard = runtime.lock().await;
            let session_name = match session.clone() {
                Some(name) => name,
                None => guard
                    .sessions
                    .active_name()
                    .map(str::to_owned)
                    .ok_or_else(|| "current session is not yet persisted".to_owned())?,
            };
            if guard.sessions.rewind_last_turn(&session_name).is_none() {
                return Err("no message to edit".to_owned());
            }
            Arc::clone(&guard.factory.artifacts)
        };
        let prompt = compose_prompt(&text, &references);
        let user_content = user_content(&store, &prompt, &images);
        self.spawn_turn(project, session, text, user_content).await
    }

    /// Take the session's `Agent`, register the cancel handle, and spawn the run task.
    pub async fn spawn_turn(
        &self,
        project: &str,
        session: Option<String>,
        text: String,
        user_content: Content,
    ) -> Result<(), String> {
        let runtime = self.ensure_runtime(project).await?;
        let (mut agent, memory, session_name, status) = {
            let mut guard = runtime.lock().await;
            let session_name = match session {
                Some(name) => name,
                None => guard
                    .sessions
                    .active_name()
                    .map(str::to_owned)
                    .ok_or_else(|| "current session is not yet persisted".to_owned())?,
            };
            guard
                .sessions
                .session(&session_name)
                .ok_or("session not found")?
                .model_availability()?;
            let agent = guard
                .sessions
                .begin_turn(&session_name, text.clone())
                .ok_or_else(|| "agent is currently running".to_owned())?;
            let memory = guard
                .sessions
                .session(&session_name)
                .and_then(|s| s.memory.clone());
            if let Some(memory) = memory.as_ref() {
                memory.set_query(text.as_str());
            }
            let status = guard
                .sessions
                .session(&session_name)
                .map(|s| Arc::clone(&s.status))
                .ok_or_else(|| "session not found".to_owned())?;
            (agent, memory, session_name, status)
        };

        let catalog = Arc::clone(&runtime.lock().await.factory.session_catalog);
        let runtime_for_task = Arc::clone(&runtime);
        let sink = Arc::clone(&self.sink);
        let status_sink = Arc::clone(&self.status_sink);
        let cancels = Arc::clone(&self.cancels);
        let key = route_key(project, &session_name);
        let project_owned = project.to_owned();
        let (cancel_tx, cancel_rx) = oneshot::channel::<()>();
        self.cancels.lock().await.insert(key.clone(), cancel_tx);

        tokio::spawn(async move {
            // Safety net (`docs/agent-status.md` §5.6): if this task is aborted/dropped mid-turn the
            // guard flips the keeper to `Unreachable` + `stale`; disarmed on the normal path below.
            let mut turn_guard = crate::status::TurnGuard::new(Arc::clone(&status));
            emit_status(&status_sink, &project_owned, &session_name, &status);
            let terminal = guard_turn(async {
                let mut cancel_rx = cancel_rx;
                let mut stream = agent.run_stream_content(user_content);
                let mut hb = tokio::time::interval(std::time::Duration::from_secs(1));
                if let Some(memory) = memory.as_ref() {
                    tokio::select! {
                        biased;
                        _ = &mut cancel_rx => return Ok(cancelled_event()),
                        _ = memory.prefetch_query_vector() => {}
                    }
                }
                loop {
                    tokio::select! {
                        biased;
                        _ = &mut cancel_rx => return Ok(cancelled_event()),
                        // Heartbeat: the only thing that ticks when no AgentEvent arrives, so a silent
                        // turn still flips Running -> Stalled (docs §5.2).
                        _ = hb.tick() => {
                            status.tick();
                            emit_status(&status_sink, &project_owned, &session_name, &status);
                        }
                        event = stream.next() => {
                            let event = event
                                .ok_or_else(|| "Agent stream ended unexpectedly; conversation preserved.".to_owned())?
                                .map_err(|error| error.to_string())?;
                            if matches!(&event, AgentEvent::Finished(_)) {
                                return Ok(event);
                            }
                            let is_todo = matches!(&event, AgentEvent::ToolFinished { name, .. } if name == "todo");
                            {
                                let mut rt = runtime_for_task.lock().await;
                                rt.sessions.apply_event(&session_name, Ok(event.clone()));
                                // The status cursor and view must advance under the same lock.
                                sink_event(&sink, &project_owned, &session_name, event);
                                if is_todo {
                                    let todo = rt.sessions.session(&session_name).and_then(super::session::Session::todo_view);
                                    sink_todo(&sink, &project_owned, &session_name, todo);
                                }
                            }
                            emit_status(&status_sink, &project_owned, &session_name, &status);
                        }
                    }
                }
            })
            .await;

            let title_input = matches!(&terminal, Ok(AgentEvent::Finished(result))
                if matches!(result.stop_reason, StopReason::Completed))
            .then(|| first_user_message(agent.messages()))
            .flatten()
            .map(|first| (agent.model_config().clone(), first));
            let messages = agent.finish_interrupted_turn();
            cancels.lock().await.remove(&key);

            {
                let mut rt = runtime_for_task.lock().await;
                for message in messages {
                    rt.sessions
                        .apply_event(&session_name, Ok(AgentEvent::MessageAdded(message)));
                }
                rt.sessions.restore_agent(&session_name, agent);
                rt.sessions.apply_event(&session_name, terminal.clone());
                match &terminal {
                    Ok(event) => sink_event(&sink, &project_owned, &session_name, event.clone()),
                    Err(message) => sink_error(&sink, &project_owned, &session_name, message),
                }
            }
            emit_status(&status_sink, &project_owned, &session_name, &status);

            turn_guard.disarm();
            if let Some((config, first)) = title_input {
                let _ = tokio::time::timeout(
                    std::time::Duration::from_secs(20),
                    auto_title_session(config, first, &catalog, &session_name),
                )
                .await;
            }
        });

        Ok(())
    }

    pub async fn cancel(&self, project: &str, session: &str) {
        let key = route_key(project, session);
        if let Some(tx) = self.cancels.lock().await.remove(&key) {
            let _ = tx.send(());
        }
    }

    // -----------------------------------------------------------------------
    // Subscription
    // -----------------------------------------------------------------------

    /// Return a snapshot of the session view + a live event receiver.
    ///
    /// Subscribe and snapshot happen **under the same lock** so nothing is lost or
    /// duplicated: the snapshot covers before-subscribe, the receiver covers after.
    #[cfg(feature = "desktop")]
    pub async fn subscribe(
        &self,
        project: &str,
        session: &str,
    ) -> Result<
        (
            broadcast::Receiver<Result<AgentEvent, String>>,
            SessionSnapshotWire,
        ),
        String,
    > {
        self.subscribe_with_cursor(project, session, || 0)
            .await
            .map(|(rx, snapshot, _)| (rx, snapshot))
    }

    pub async fn subscribe_with_cursor(
        &self,
        project: &str,
        session: &str,
        cursor: impl FnOnce() -> u64,
    ) -> Result<
        (
            broadcast::Receiver<Result<AgentEvent, String>>,
            SessionSnapshotWire,
            u64,
        ),
        String,
    > {
        let runtime = self.ensure_runtime(project).await?;
        let guard = runtime.lock().await;
        let rx = guard
            .sessions
            .subscribe(session)
            .ok_or_else(|| format!("session not found: {session}"))?;
        let items = guard
            .sessions
            .snapshot(session)
            .ok_or_else(|| format!("session not found: {session}"))?;
        let running = guard.sessions.is_running(session);
        let todo = guard
            .sessions
            .session(session)
            .and_then(super::session::Session::todo_view);
        let snapshot = SessionSnapshotWire::new(session.to_owned(), items, running, todo);
        Ok((rx, snapshot, cursor()))
    }

    // -----------------------------------------------------------------------
    // Model commands
    // -----------------------------------------------------------------------

    pub async fn model_name(&self, project: &str) -> Result<String, String> {
        let runtime = self.ensure_runtime(project).await?;
        let guard = runtime.lock().await;
        if let Some(key) = &guard.sessions.active().model_selection {
            return Ok(key.clone());
        }
        Ok(guard
            .sessions
            .active_model_name()
            .map(str::to_owned)
            .unwrap_or_default())
    }

    pub async fn list_models(&self, project: &str) -> Result<Vec<ModelEntryWire>, String> {
        let runtime = self.ensure_runtime(project).await?;
        let catalog = Arc::clone(&runtime.lock().await.factory.model_catalog);
        let entries = catalog.list().await;
        Ok(entries
            .into_iter()
            .map(|entry| ModelEntryWire {
                label: entry.label,
                value: entry.value,
                provider: entry.provider,
            })
            .collect())
    }

    pub async fn set_model(
        &self,
        project: &str,
        model: &str,
        target_session: Option<&str>,
    ) -> Result<(), String> {
        let runtime = self.ensure_runtime(project).await?;
        let (factory, session_name) = {
            let guard = runtime.lock().await;
            (
                Arc::clone(&guard.factory),
                target_session
                    .map(str::to_string)
                    .or_else(|| guard.sessions.active_name().map(str::to_string))
                    .ok_or("no active session")?,
            )
        };
        let entry = factory
            .model_catalog
            .list()
            .await
            .into_iter()
            .find(|entry| entry.value == model);
        if model.starts_with("provider:") && entry.is_none() {
            return Err("服务商或模型已被移除，请刷新列表".into());
        }
        // Resolve the full model config through the project factory (tool protocol etc.).
        let config = entry.as_ref().map(|entry| factory.model_config_for(entry));
        let mut guard = runtime.lock().await;
        let session = guard
            .sessions
            .session_mut(&session_name)
            .ok_or("session no longer exists")?;
        let agent = session
            .agent
            .as_ref()
            .ok_or_else(|| "agent is currently running".to_owned())?;
        let config = if let Some(config) = config {
            config
        } else {
            let mut config = agent.model_config().clone();
            config.model = model.into();
            config
        };
        let key = entry
            .as_ref()
            .filter(|e| e.configured.is_some())
            .map(|e| e.value.clone());
        session.select_model(config, key)
    }

    // -----------------------------------------------------------------------
    // Workspace files / skills
    // -----------------------------------------------------------------------

    /// Mint an asset handle for an artifact id inside `project`'s jail.
    ///
    /// This is the only way a handle comes into existence: it requires a project, so the jail is
    /// the project's own, and it re-validates the id instead of trusting the render layer.
    ///
    /// # Errors
    /// Unknown project, or an id the jail rejects (malformed, escaping, not allow-listed, too
    /// large). The message is safe to hand straight back to the caller.
    pub async fn asset_handle(&self, project: &str, id: &str) -> Result<String, String> {
        let runtime = self.ensure_runtime(project).await?;
        let store = {
            let guard = runtime.lock().await;
            Arc::clone(&guard.factory.artifacts)
        };
        let resolved = store.resolve(id).map_err(|error| error.to_string())?;
        let handle = uuid::Uuid::new_v4().simple().to_string();
        {
            let mut assets = self
                .assets
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if assets.len() >= MAX_ASSET_HANDLES {
                assets.clear();
            }
            assets.insert(
                handle.clone(),
                AssetEntry {
                    path: resolved.path,
                    mime: resolved.mime,
                },
            );
        }
        Ok(handle)
    }

    /// Read an artifact as text, for renderers that must **execute** it rather than load it.
    ///
    /// Pictures and clips go through a URL; an HTML artifact cannot, because loading it as a
    /// document would give generated code the page's origin. So it comes back as a string and the
    /// renderer injects it into a sandboxed frame -- and even this path is gated on the jail saying
    /// the file is textual, so a forged id cannot pull a binary through it.
    ///
    /// # Errors
    /// Unknown project, an id the jail rejects, or an artifact whose mime is not textual.
    pub async fn asset_text(&self, project: &str, id: &str) -> Result<AssetText, String> {
        let runtime = self.ensure_runtime(project).await?;
        let store = {
            let guard = runtime.lock().await;
            Arc::clone(&guard.factory.artifacts)
        };
        let resolved = store.resolve(id).map_err(|error| error.to_string())?;
        if !crate::artifact::is_textual(resolved.mime) {
            return Err(format!("not a text artifact: {}", resolved.mime));
        }
        let bytes = tokio::fs::read(&resolved.path)
            .await
            .map_err(|error| format!("failed to read artifact: {error}"))?;
        let truncated = bytes.len() > MAX_ASSET_TEXT_BYTES;
        let slice = &bytes[..bytes.len().min(MAX_ASSET_TEXT_BYTES)];
        let text = String::from_utf8_lossy(slice).into_owned();
        Ok(AssetText {
            text,
            mime: resolved.mime,
            truncated,
        })
    }

    /// The roots a project's file commands operate against: the primary workspace root first, then
    /// any attached source folders -- the same order `read` / `write` / `@`-search use.
    async fn project_roots(&self, project: &str) -> Result<Vec<PathBuf>, String> {
        let runtime = self.ensure_runtime(project).await?;
        let guard = runtime.lock().await;
        let mut roots = vec![guard.factory.working_dir.clone()];
        roots.extend(guard.factory.extra_paths.iter().cloned());
        Ok(roots)
    }

    /// Resolve whatever the chat page found in a message into real workspace files.
    ///
    /// The page hands over raw spellings (a relative path, a `reinsman-file:` link, a `file://`
    /// URL, an absolute path inside the workspace) and gets back the **workspace-relative**
    /// spelling plus the display name. Nothing absolute travels back to the page: a path is a
    /// filesystem fact the render layer has no business knowing, and a path that escapes every
    /// root is simply "not found" rather than an error that leaks the layout.
    ///
    /// # Errors
    /// Unknown project. A path that resolves to nothing is reported per item, not as a batch
    /// failure.
    pub async fn resolve_paths(
        &self,
        project: &str,
        inputs: Vec<String>,
    ) -> Result<Vec<ResolvedPathWire>, String> {
        let roots = self.project_roots(project).await?;
        Ok(inputs
            .into_iter()
            .map(|input| {
                let reference = normalize_reference(&input);
                match resolve_reference(&roots, &reference) {
                    Some((_, relative)) => ResolvedPathWire {
                        name: Some(file_name_of(&relative)),
                        path: Some(relative),
                        error: None,
                        input,
                    },
                    None => ResolvedPathWire {
                        error: Some(format!("no such file in the workspace: {input}")),
                        path: None,
                        name: None,
                        input,
                    },
                }
            })
            .collect())
    }

    /// Read one workspace file as text for the preview sidebar.
    ///
    /// This is the sidebar's door onto the workspace, so it carries the same boundary as the
    /// `read` tool: the path goes through the roots constraint (an escape is "not found"),
    /// suspected secrets are refused, and the payload is capped -- a 40MB log opens as a capped
    /// window with `truncated` set, not as a 40MB string over IPC.
    ///
    /// # Errors
    /// Unknown project, a path that is not a file inside any root, a suspected secret file, a
    /// binary or non-text payload (those belong on the URL channel), or a read failure.
    pub async fn file_text(
        &self,
        project: &str,
        path: &str,
        start_line: Option<usize>,
        line_count: Option<usize>,
    ) -> Result<FileTextWire, String> {
        let roots = self.project_roots(project).await?;
        let reference = normalize_reference(path);
        let (resolved, relative) = resolve_reference(&roots, &reference)
            .ok_or_else(|| format!("no such file in the workspace: {path}"))?;
        let name = file_name_of(&relative);
        if crate::tools::read::is_secret_file(&name) {
            return Err(format!(
                "refusing to preview a suspected secret file: {name}"
            ));
        }
        let mime = crate::artifact::mime_for_path(&resolved).unwrap_or("text/plain; charset=utf-8");
        if !crate::artifact::is_textual(mime) {
            return Err(format!(
                "{name} is not text ({mime}); open it through the url channel"
            ));
        }
        let bytes = tokio::fs::read(&resolved)
            .await
            .map_err(|error| format!("failed to read {name}: {error}"))?;
        let truncated = bytes.len() > MAX_ASSET_TEXT_BYTES;
        let slice = &bytes[..bytes.len().min(MAX_ASSET_TEXT_BYTES)];
        if slice
            .iter()
            .take(crate::tools::read::BINARY_SNIFF_BYTES)
            .any(|byte| *byte == 0)
        {
            return Err(format!(
                "{name} looks binary; open it through the url channel"
            ));
        }
        let text = String::from_utf8_lossy(slice).into_owned();
        let lines: Vec<&str> = text.lines().collect();
        let total_lines = lines.len();
        let start = start_line.unwrap_or(1).max(1);
        let from = start - 1;
        let take = line_count
            .unwrap_or(MAX_FILE_TEXT_LINES)
            .clamp(1, MAX_FILE_TEXT_LINES);
        let end = (from + take).min(total_lines);
        let body = if from >= total_lines {
            String::new()
        } else {
            lines[from..end].join("\n")
        };
        Ok(FileTextWire {
            path: relative,
            name,
            text: body,
            mime,
            total_lines,
            start_line: start,
            truncated: truncated || end < total_lines,
        })
    }

    /// Mint an asset handle for a **workspace file**, for the preview sidebar.
    ///
    /// Same shape as [`Self::asset_handle`] but keyed by path instead of artifact id, because the
    /// sidebar previews files the model never produced (a picture the chat pointed at, a PDF the
    /// workspace already owned). The jail is the same one: the path is resolved against the
    /// project's roots first, so a handle can only ever reach a file that really lives in the
    /// workspace, and the render layer only ever sees the opaque handle.
    ///
    /// # Errors
    /// Unknown project, a path that is not a file inside any root, or a suspected secret file.
    pub async fn file_handle(&self, project: &str, path: &str) -> Result<String, String> {
        let roots = self.project_roots(project).await?;
        let reference = normalize_reference(path);
        let (resolved, relative) = resolve_reference(&roots, &reference)
            .ok_or_else(|| format!("no such file in the workspace: {path}"))?;
        let name = file_name_of(&relative);
        if crate::tools::read::is_secret_file(&name) {
            return Err(format!("refusing to serve a suspected secret file: {name}"));
        }
        let mime = crate::artifact::mime_for_path(&resolved).unwrap_or("application/octet-stream");
        let handle = uuid::Uuid::new_v4().simple().to_string();
        {
            let mut assets = self
                .assets
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if assets.len() >= MAX_ASSET_HANDLES {
                assets.clear();
            }
            assets.insert(
                handle.clone(),
                AssetEntry {
                    path: resolved,
                    mime,
                },
            );
        }
        Ok(handle)
    }

    /// Take **local file paths** into the library: the desktop door into the jail.
    ///
    /// The desktop runs on the same machine as the workspace, so the honest way to hand us a
    /// 400MB video is a path, not base64 through the webview or the IPC bridge. This copies
    /// file-by-file (`put_file_named`), so nothing large is ever held in memory, and it keeps
    /// the original file name as the library entry's display name.
    ///
    /// Per-path failures do not abort the batch: the caller gets the entries that made it plus
    /// one message per rejected path, because "I dragged five files and one was a `.svg`" should
    /// not throw the other four away.
    ///
    /// # Errors
    /// Unknown project. Every other failure is reported per path in the returned tuple.
    pub async fn ingest_paths(
        &self,
        project: &str,
        paths: Vec<String>,
    ) -> Result<(Vec<LibraryEntry>, Vec<String>), String> {
        let runtime = self.ensure_runtime(project).await?;
        let store = {
            let guard = runtime.lock().await;
            Arc::clone(&guard.factory.artifacts)
        };
        let mut entries = Vec::new();
        let mut errors = Vec::new();
        for raw in paths {
            let path = PathBuf::from(&raw);
            match store.put_file_named(&path) {
                Ok(entry) => entries.push(entry),
                Err(error) => errors.push(format!("{raw}: {error}")),
            }
        }
        Ok((entries, errors))
    }

    /// Take **raw bytes** into the library (the inbound channel for pasted / dropped files).
    ///
    /// A webview cannot hand us a path, and a `data:` URL means the whole file is base64 in a
    /// JSON body (33% bigger, parsed twice). So the upload arrives as an opaque byte stream and
    /// is named from the request (`docs/render-parts.md` inbound channels).
    ///
    /// # Errors
    /// Unknown project, or a type/size the jail rejects.
    pub async fn ingest_bytes(
        &self,
        project: &str,
        name: &str,
        mime: &str,
        bytes: &[u8],
    ) -> Result<LibraryEntry, String> {
        let runtime = self.ensure_runtime(project).await?;
        let store = {
            let guard = runtime.lock().await;
            Arc::clone(&guard.factory.artifacts)
        };
        store
            .put_named(mime, name, bytes)
            .map_err(|error| error.to_string())
    }

    /// Resolve a minted handle back to a jail file and its mime.
    ///
    /// Synchronous on purpose: Tauri's scheme handler is a synchronous function, and the lookup
    /// is a map hit -- no project lock, no runtime assembly.
    #[must_use]
    pub fn asset_by_handle(&self, handle: &str) -> Option<(PathBuf, &'static str)> {
        let assets = self.assets.lock().ok()?;
        assets
            .get(handle)
            .map(|entry| (entry.path.clone(), entry.mime))
    }

    pub async fn search_files(
        &self,
        project: &str,
        query: String,
    ) -> Result<Vec<FileEntryWire>, String> {
        let runtime = self.ensure_runtime(project).await?;
        let guard = runtime.lock().await;
        let mut roots = vec![guard.factory.working_dir.clone()];
        roots.extend(guard.factory.extra_paths.iter().cloned());
        drop(guard);
        let entries = tokio::task::spawn_blocking(move || {
            crate::workspace_search::search_files_multi(&roots, &query, None)
        })
        .await
        .map_err(|e| e.to_string())?;
        Ok(entries
            .into_iter()
            .map(|entry| FileEntryWire {
                path: entry.path,
                name: entry.name,
                kind: match entry.kind {
                    crate::workspace_search::FileKind::Dir => "dir",
                    crate::workspace_search::FileKind::File => "file",
                },
            })
            .collect())
    }

    pub async fn list_skills(&self, project: &str) -> Result<Vec<SkillEntryWire>, String> {
        let runtime = self.ensure_runtime(project).await?;
        let guard = runtime.lock().await;
        let skills = guard
            .sessions
            .active()
            .skills
            .as_ref()
            .map(|skills| skills.entries())
            .unwrap_or_default();
        Ok(skills
            .into_iter()
            .map(|(name, description)| SkillEntryWire { name, description })
            .collect())
    }

    /// All memory entries visible to a project (global root + workspace root, merged by id).
    ///
    /// Read-only browse surface for the desktop memory page: the whole set is returned in one
    /// go (the full corpus is ~1000 small Markdown files, a single blocking walk), so the
    /// frontend can filter / search locally without a server-side query command. Runs on the
    /// blocking pool -- it does filesystem IO and must not stall the async runtime.
    pub async fn list_memory(&self, project: &str) -> Result<Vec<MemoryEntryWire>, String> {
        let runtime = self.ensure_runtime(project).await?;
        let store = {
            let guard = runtime.lock().await;
            guard.factory.memory_store()
        };
        tokio::task::spawn_blocking(move || {
            let roots = store.roots().to_vec();
            let entries = store.list_entries()?;
            Ok::<_, crate::memory::format::MemoryError>(
                entries
                    .into_iter()
                    .map(|(path, entry)| MemoryEntryWire::from_entry(&roots, &path, &entry))
                    .collect(),
            )
        })
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
    }

    /// The always-on `core.md` layer (what the model sees every round), merged across roots.
    pub async fn memory_core(&self, project: &str) -> Result<Option<String>, String> {
        let runtime = self.ensure_runtime(project).await?;
        let store = {
            let guard = runtime.lock().await;
            guard.factory.memory_store()
        };
        tokio::task::spawn_blocking(move || store.read_core())
            .await
            .map_err(|error| error.to_string())
    }

    pub async fn activate_skill(
        &self,
        project: &str,
        session: &str,
        name: &str,
    ) -> Result<(), String> {
        let runtime = self.ensure_runtime(project).await?;
        let guard = runtime.lock().await;
        let session_ref = guard
            .sessions
            .session(session)
            .ok_or_else(|| format!("session not found: {session}"))?;
        let skills = session_ref
            .skills
            .as_ref()
            .ok_or_else(|| "the current session does not support skills".to_owned())?;
        skills
            .activate(name)
            .map(|_| ())
            .map_err(|error| match error {
                crate::skills::runtime::ActivateError::UnknownSkill(name) => {
                    format!("unknown skill: {name}")
                }
                crate::skills::runtime::ActivateError::ReadFailed(reason) => reason,
            })
    }

    // -----------------------------------------------------------------------
    // History / subagents
    // -----------------------------------------------------------------------

    pub async fn load_history(&self, project: &str) -> Result<Vec<HistoryMessageWire>, String> {
        let runtime = self.ensure_runtime(project).await?;
        let guard = runtime.lock().await;
        let agent = guard
            .sessions
            .active_agent()
            .ok_or_else(|| "agent is currently running".to_owned())?;
        Ok(history_from_messages(agent.messages()))
    }

    // -----------------------------------------------------------------------
    // Trajectory (raw session log, read off disk)
    // -----------------------------------------------------------------------

    /// Read a window of the session's raw append-only log **from disk**.
    ///
    /// Deliberately not `agent.messages()`: compaction rewrites the in-memory working set, so only
    /// the log keeps the original trail (system / reasoning / tool calls / context summaries).
    /// `from_index = None` returns the tail window; the frontend pages upward with `fromIndex`.
    pub async fn load_trajectory(
        &self,
        project: &str,
        session: &str,
        from_index: Option<usize>,
        count: Option<usize>,
    ) -> Result<TrajectoryWindowWire, String> {
        let runtime = self.ensure_runtime(project).await?;
        let catalog = Arc::clone(&runtime.lock().await.factory.session_catalog);
        let name = session.to_owned();
        let count = count
            .unwrap_or(TRAJECTORY_DEFAULT_COUNT)
            .clamp(1, TRAJECTORY_MAX_COUNT);
        // Only the window is deserialized: this is polled while a turn is in flight (see
        // `SessionCatalog::load_log_window`).
        let window =
            tokio::task::spawn_blocking(move || catalog.load_log_window(&name, from_index, count))
                .await
                .map_err(|error| error.to_string())?
                .map_err(|error| error.to_string())?;
        Ok(trajectory_window(session, window))
    }

    async fn subagent_manager(
        &self,
        project: &str,
        session: &str,
    ) -> Result<Arc<SubagentManager>, String> {
        let runtime = self.ensure_runtime(project).await?;
        let guard = runtime.lock().await;
        guard
            .sessions
            .session(session)
            .and_then(|s| s.subagents.clone())
            .ok_or_else(|| format!("session has no subagents: {session}"))
    }

    pub async fn list_subagents(
        &self,
        project: &str,
        session: &str,
    ) -> Result<Vec<SubagentSummaryWire>, String> {
        let manager = self.subagent_manager(project, session).await?;
        Ok(manager
            .list()
            .iter()
            .map(SubagentSummaryWire::from_info)
            .collect())
    }

    pub async fn load_subagent(
        &self,
        project: &str,
        session: &str,
        id: &str,
    ) -> Result<Vec<HistoryMessageWire>, String> {
        let manager = self.subagent_manager(project, session).await?;
        Ok(history_from_messages(&manager.load_transcript(id)))
    }

    pub async fn cancel_subagent(
        &self,
        project: &str,
        session: &str,
        id: &str,
    ) -> Result<(), String> {
        let manager = self.subagent_manager(project, session).await?;
        let _ = manager.cancel(id);
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Runtime assembly
// ---------------------------------------------------------------------------

/// Build a project runtime from an existing factory (resume the most recent session,
/// else lazily open an empty one).
pub fn runtime_from_factory(factory: Arc<AgentFactory>) -> Result<ProjectRuntime, String> {
    let catalog = Arc::clone(&factory.session_catalog);
    // Only the **name** of the latest session is needed here: `list()` would also compute every
    // session's preview / turn count (a full parse of every log on a cold index cache), which on
    // the startup path is pure waste.
    let latest = catalog.latest_name().map_err(|e| e.to_string())?;
    let (name, store, from_disk) = if let Some(name) = latest {
        let store = catalog.open(&name).map_err(|e| e.to_string())?;
        (name, store, true)
    } else {
        let (entry, store) = catalog.create_lazy(None).map_err(|e| e.to_string())?;
        (entry.name, store, false)
    };
    let log = store.load().map_err(|e| e.to_string())?;
    let built = factory.build_agent(log).map_err(|e| e.to_string())?;
    let mut sessions = SessionManager::with_factory(
        built.agent,
        Some(name),
        catalog,
        Arc::clone(&factory),
        Some(store),
        Some(built.memory),
        Some(built.skills),
        Some(built.todo),
        built.subagents,
    );
    if from_disk {
        sessions.active_mut().rebuild_items_from_agent();
    }
    Ok(ProjectRuntime { factory, sessions })
}

/// Assemble a new factory for an arbitrary directory and build its runtime.
pub fn build_runtime(root: PathBuf) -> Result<ProjectRuntime, String> {
    build_runtime_with_extra_paths(root, Vec::new())
}

/// Assemble a project runtime whose primary root is `root` and which also attaches `extra_paths`
/// (additional source folders). The primary root owns session storage; extra folders only widen
/// the file tools' scope and are listed in the system prompt.
pub fn build_runtime_with_extra_paths(
    root: PathBuf,
    extra_paths: Vec<PathBuf>,
) -> Result<ProjectRuntime, String> {
    let factory = Arc::new(
        AgentFactory::assemble_with_extra_paths(root, extra_paths).map_err(|e| e.to_string())?,
    );
    runtime_from_factory(factory)
}

// ---------------------------------------------------------------------------
// Sink helpers
// ---------------------------------------------------------------------------

fn sink_event(sink: &EventSink, project: &str, session: &str, event: AgentEvent) {
    if let Some(wire) = AgentEventWire::from_event(event).map(|w| w.with_route(project, session)) {
        sink(wire);
    }
}

fn emit_status(
    sink: &StatusSink,
    project: &str,
    session: &str,
    keeper: &crate::status::StateKeeper,
) {
    sink(StateSnapshotWire::from_snapshot(&keeper.snapshot()).with_route(project, session));
}

fn sink_error(sink: &EventSink, project: &str, session: &str, message: &str) {
    sink(AgentEventWire::Error {
        project: Some(project.to_owned()),
        session: Some(session.to_owned()),
        message: message.to_owned(),
    });
}

fn sink_todo(sink: &EventSink, project: &str, session: &str, todo: Option<TaskView>) {
    sink(AgentEventWire::TodoUpdated {
        project: Some(project.to_owned()),
        session: Some(session.to_owned()),
        todo: todo.map(TaskViewWire::from),
    });
}

fn cancelled_event() -> AgentEvent {
    AgentEvent::Finished(RunResult {
        messages: Vec::new(),
        stop_reason: StopReason::Cancelled,
        usage: Usage::default(),
    })
}

async fn guard_turn(
    future: impl std::future::Future<Output = Result<AgentEvent, String>>,
) -> Result<AgentEvent, String> {
    AssertUnwindSafe(future)
        .catch_unwind()
        .await
        .unwrap_or_else(|_| {
            Err("Task crashed; conversation preserved. Check any interrupted tool's effects before continuing.".to_owned())
        })
}

async fn auto_title_session(
    config: reinsman_sdk::ModelConfig,
    first: String,
    catalog: &Arc<dyn SessionCatalog>,
    name: &str,
) {
    let probe_catalog = Arc::clone(catalog);
    let probe_name = name.to_owned();
    let already_named = tokio::task::spawn_blocking(move || {
        probe_catalog
            .list()
            .ok()
            .and_then(|entries| entries.into_iter().find(|entry| entry.name == probe_name))
            .is_some_and(|entry| entry.label != entry.name)
    })
    .await
    .unwrap_or(false);
    if already_named {
        return;
    }
    let raw = if config.model == "deepseek-web" {
        first.chars().take(20).collect::<String>()
    } else {
        let Ok(agent) = Agent::builder().model_config(config).build() else {
            return;
        };
        let Ok(raw) = agent.complete(&title_prompt(&first)).await else {
            return;
        };
        raw
    };
    let Some(title) = sanitize_title(&raw) else {
        return;
    };
    let write_catalog = Arc::clone(catalog);
    let write_name = name.to_owned();
    let _ = tokio::task::spawn_blocking(move || write_catalog.rename(&write_name, &title)).await;
}

// ---------------------------------------------------------------------------
// Wire DTOs (aligned with `web/src/lib/bridge.ts`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct ProjectEntryWire {
    pub id: String,
    pub name: String,
    /// The primary folder (agent working dir + session-storage key).
    pub path: String,
    /// Additional source folders attached to this project (primary excluded).
    pub extra_paths: Vec<String>,
    pub archived: bool,
    pub last_opened_ms: u64,
}

impl From<&ProjectEntry> for ProjectEntryWire {
    fn from(entry: &ProjectEntry) -> Self {
        Self {
            id: entry.id.clone(),
            name: entry.name.clone(),
            path: entry.path.to_string_lossy().into_owned(),
            extra_paths: entry
                .extra_paths
                .iter()
                .map(|path| path.to_string_lossy().into_owned())
                .collect(),
            archived: entry.archived,
            last_opened_ms: entry.last_opened_ms,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct SessionEntryWire {
    pub name: String,
    pub label: String,
    pub preview: String,
    pub modified_ms: u64,
    pub turns: usize,
    pub running: bool,
}

impl SessionEntryWire {
    pub fn from_entry(entry: SessionEntry, running: bool) -> Self {
        Self {
            name: entry.name,
            label: entry.label,
            preview: entry.preview,
            modified_ms: entry.modified_ms,
            turns: entry.turns,
            running,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ModelEntryWire {
    pub label: String,
    pub value: String,
    pub provider: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileEntryWire {
    pub path: String,
    pub name: String,
    pub kind: &'static str,
}

#[derive(Debug, Clone, Serialize)]
pub struct SkillEntryWire {
    pub name: String,
    pub description: String,
}

/// One memory entry for the desktop browser (aligned with `crate::memory::format::Entry`).
///
/// `path` is the file's path **relative to the memory root that holds it** (roots differ between
/// global and workspace memory; the UI only shows it as provenance, never opens it).
#[derive(Debug, Clone, Serialize)]
pub struct MemoryEntryWire {
    pub id: String,
    pub entry_type: &'static str,
    pub domain: &'static str,
    pub subject: String,
    pub created_at: String,
    pub valid_from: Option<String>,
    pub supersedes: Option<String>,
    pub status: &'static str,
    pub confidence: &'static str,
    pub scope: Option<String>,
    pub utility: Option<f64>,
    pub usage_count: Option<u64>,
    pub source: Vec<String>,
    pub body: String,
    pub path: String,
}

impl MemoryEntryWire {
    fn from_entry(
        roots: &[PathBuf],
        path: &std::path::Path,
        entry: &crate::memory::format::Entry,
    ) -> Self {
        let relative = roots
            .iter()
            .find_map(|root| path.strip_prefix(root).ok())
            .unwrap_or(path);
        Self {
            id: entry.id.clone(),
            entry_type: entry.entry_type.as_str(),
            domain: entry.domain.as_str(),
            subject: entry.subject.clone(),
            created_at: entry.created_at.clone(),
            valid_from: entry.valid_from.clone(),
            supersedes: entry.supersedes.clone(),
            status: entry.status.as_str(),
            confidence: entry.confidence.as_str(),
            scope: entry.scope.clone(),
            utility: entry.utility,
            usage_count: entry.usage_count,
            source: entry.source.clone(),
            body: entry.body.clone(),
            path: relative.to_string_lossy().replace('\\', "/"),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct HistoryMessageWire {
    pub role: &'static str,
    pub content: String,
}

/// One line of the raw session log, projected for the trajectory view.
///
/// `index` is the **line position in the log** -- the log carries no timestamp, so line order is
/// the only time axis. Read from disk (`SessionCatalog::load_log`), not from `Agent::messages()`:
/// compaction rebuilds the in-memory working set, the append-only log on disk is the original trail.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "role", rename_all = "snake_case")]
pub enum TrajectoryEntryWire {
    System {
        index: usize,
        content: String,
    },
    User {
        index: usize,
        content: String,
        images: usize,
    },
    Assistant {
        index: usize,
        content: Option<String>,
        reasoning: Option<String>,
        tool_calls: Vec<TrajectoryToolCallWire>,
    },
    Tool {
        index: usize,
        tool_call_id: String,
        content: String,
        images: usize,
    },
    ContextSummary {
        index: usize,
        content: String,
    },
}

#[derive(Debug, Clone, Serialize)]
pub struct TrajectoryToolCallWire {
    pub id: String,
    pub name: String,
    pub arguments: String,
}

/// A window of the raw log (the log is paged from the tail: files reach several MB).
#[derive(Debug, Clone, Serialize)]
pub struct TrajectoryWindowWire {
    pub session: String,
    /// Total number of lines in the log (the frontend computes "is there more above").
    pub total: usize,
    /// Log index of `entries[0]`.
    pub from_index: usize,
    /// How many user messages precede `from_index` — lets the UI number turns exactly even
    /// when only a tail window has been paged in.
    pub turns_before: usize,
    pub entries: Vec<TrajectoryEntryWire>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SubagentSummaryWire {
    pub id: String,
    pub kind: &'static str,
    pub task: String,
    pub status: &'static str,
    pub started_ms: u64,
    pub finished_ms: Option<u64>,
    pub elapsed_ms: u64,
    pub summary: String,
    pub stop_reason: String,
}

impl SubagentSummaryWire {
    pub fn from_info(info: &SubagentInfo) -> Self {
        let (summary, stop_reason) = match &info.result {
            Some(result) => (result.summary.clone(), result.stop_reason.clone()),
            None => (String::new(), String::new()),
        };
        Self {
            id: info.id.clone(),
            kind: info.kind.as_str(),
            task: info.task.clone(),
            status: info.status.as_str(),
            started_ms: info.started_ms,
            finished_ms: info.finished_ms,
            elapsed_ms: info.elapsed_ms(),
            summary,
            stop_reason,
        }
    }
}

// ---------------------------------------------------------------------------
// Prompt / history helpers
// ---------------------------------------------------------------------------

pub fn history_from_messages(messages: &[Message]) -> Vec<HistoryMessageWire> {
    messages
        .iter()
        .filter_map(|message| match message {
            Message::User { content } => Some(HistoryMessageWire {
                role: "user",
                content: content.as_text(),
            }),
            Message::Assistant { content, .. } => content
                .as_ref()
                .filter(|text| !text.trim().is_empty())
                .map(|text| HistoryMessageWire {
                    role: "assistant",
                    content: text.clone(),
                }),
            _ => None,
        })
        .collect()
}

/// How many images a message content carries (the trajectory view shows a count, not bytes).
fn image_count(content: &reinsman_sdk::MessageContent) -> usize {
    content
        .as_parts()
        .iter()
        .filter(|part| matches!(part, ContentPart::Image(_)))
        .count()
}

/// Project a window of raw log lines into the trajectory wire shape.
///
/// The window itself (which lines, `total`, and how many user messages precede it) is resolved by
/// `SessionCatalog::load_log_window` -- out-of-range `from_index` yields an empty window, since
/// the log may have been truncated by a rewind since the caller last looked.
pub fn trajectory_window(session: &str, window: LogWindow) -> TrajectoryWindowWire {
    let LogWindow {
        total,
        from,
        users_before,
        messages,
    } = window;
    let entries = messages
        .into_iter()
        .enumerate()
        .map(|(offset, message)| trajectory_entry(from + offset, &message))
        .collect();
    TrajectoryWindowWire {
        session: session.to_owned(),
        total,
        from_index: from,
        turns_before: users_before,
        entries,
    }
}

fn trajectory_entry(index: usize, message: &Message) -> TrajectoryEntryWire {
    match message {
        Message::System { content } => TrajectoryEntryWire::System {
            index,
            content: content.clone(),
        },
        Message::User { content } => TrajectoryEntryWire::User {
            index,
            content: content.as_text(),
            images: image_count(content),
        },
        Message::Assistant {
            content,
            reasoning_content,
            tool_calls,
            ..
        } => TrajectoryEntryWire::Assistant {
            index,
            content: content.clone(),
            reasoning: reasoning_content.clone(),
            tool_calls: tool_calls
                .iter()
                .map(|call| TrajectoryToolCallWire {
                    id: call.id.clone(),
                    name: call.name.clone(),
                    arguments: call.arguments.clone(),
                })
                .collect(),
        },
        Message::Tool {
            tool_call_id,
            content,
        } => TrajectoryEntryWire::Tool {
            index,
            tool_call_id: tool_call_id.clone(),
            content: content
                .as_ref()
                .map(reinsman_sdk::MessageContent::as_text)
                .unwrap_or_default(),
            images: content.as_ref().map_or(0, image_count),
        },
        Message::ContextSummary { content } => TrajectoryEntryWire::ContextSummary {
            index,
            content: content.clone(),
        },
    }
}

pub fn compose_prompt(text: &str, references: &[String]) -> String {
    if references.is_empty() {
        return text.to_owned();
    }
    let mut prompt = String::from("Referenced workspace files/directories:\n");
    for reference in references {
        prompt.push_str("- ");
        prompt.push_str(reference);
        prompt.push('\n');
    }
    prompt.push('\n');
    prompt.push_str(text);
    prompt
}

/// Build the user turn: the prompt, plus any attached media as **library references**.
///
/// The bytes never ride along. A `data:` URL (what a browser paste gives us) is stored first and
/// replaced by its id; an id is looked up as-is. What reaches the model is a line naming each
/// entry plus, for pictures, an image part carrying `file_id` -- and the SDK deliberately drops
/// those on the way out of a *user* message, so the picture is only loaded when the model asks
/// for it with the `media` tool. The application's own render path still sees the part and draws
/// the card, which is how the human gets a preview without the log carrying base64.
pub fn user_content(store: &ArtifactStore, prompt: &str, media: &[String]) -> Content {
    let mut parts: Vec<ContentPart> = Vec::new();
    let mut entries = Vec::new();
    for (index, item) in media.iter().enumerate() {
        let entry = if item.starts_with("data:") {
            store.ingest_data_url(item, &format!("pasted-{}", index + 1))
        } else {
            store.entry(item)
        };
        let Some(entry) = entry else { continue };
        if crate::artifact::is_inline_image(entry.mime) {
            parts.push(ContentPart::Image(ImagePart {
                source: ImageSource::FileId {
                    file_id: entry.id.clone(),
                },
                detail: None,
            }));
        }
        entries.push(entry);
    }

    let mut text = prompt.trim_end().to_owned();
    if !entries.is_empty() {
        // One line, not a block and not a bulleted listing: this text is the *body of the user's
        // message*, and the UI draws it directly above the image card. A multi-line inventory
        // turns a one-sentence message into a wall of English that reads like the message body.
        // `id` is still on every line -- that is the only handle the `media` tool takes.
        text.push('\n');
        for entry in &entries {
            text.push_str(&format!(
                "\n[{} · {} · {} · id={}]",
                entry.name,
                entry.mime,
                human_bytes(entry.bytes),
                entry.id
            ));
        }
    }
    if !text.is_empty() {
        parts.insert(0, ContentPart::Text { text });
    }
    Content::from(parts)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(tag: &str) -> (std::path::PathBuf, ArtifactStore) {
        let dir = std::env::temp_dir().join(format!(
            "reinsman_user_content_{tag}_{}_{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("mkdir");
        (dir.clone(), ArtifactStore::new(dir))
    }

    /// The inbound contract: the bytes are stored, and what goes into the message is a **reference**
    /// -- an id in the text (for the model) plus an image part carrying `file_id` (for the human's
    /// card). No base64 may reach the log.
    #[test]
    fn attached_media_becomes_a_library_reference() {
        let (_dir, store) = fixture("ref");
        let content = user_content(
            &store,
            "what is wrong here?",
            &[
                "data:image/png;base64,cG5nLWJ5dGVz".to_string(),
                "not-an-id".to_string(),
            ],
        );

        let text = match &content.as_parts()[0] {
            ContentPart::Text { text } => text.clone(),
            other => panic!("expected leading text, got {other:?}"),
        };
        assert!(text.starts_with("what is wrong here?"));
        // One bracketed line per entry: `[pasted-1 · image/png · 9 B · id=…]`. The id is the
        // only handle the `media` tool takes, so the line has to carry it.
        assert!(text.contains("[pasted-1 · image/png"), "got {text}");
        assert!(
            text.contains("id="),
            "the model needs an id to ask for: {text}"
        );
        assert!(!text.contains("base64"), "no payload in the text: {text}");

        let images: Vec<&reinsman_sdk::ImageSource> = content
            .as_parts()
            .iter()
            .filter_map(|part| match part {
                ContentPart::Image(image) => Some(&image.source),
                _ => None,
            })
            .collect();
        assert_eq!(images.len(), 1, "the picture is referenced once");
        match images[0] {
            reinsman_sdk::ImageSource::FileId { file_id } => {
                assert!(
                    text.contains(file_id),
                    "the id line and the part must agree"
                );
                assert!(store.entry(file_id).is_some(), "the id must resolve");
            }
            other => panic!("expected a file_id reference, got {other:?}"),
        }
    }

    /// A bogus reference is dropped rather than half-attached: the turn still carries its text.
    #[test]
    fn unusable_references_do_not_break_the_turn() {
        let (_dir, store) = fixture("junk");
        let content = user_content(&store, "hi", &["../../etc/passwd".to_string()]);
        assert_eq!(content.as_parts().len(), 1, "text only");
    }
}
