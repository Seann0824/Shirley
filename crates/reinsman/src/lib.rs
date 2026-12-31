//! # Reinsman — application crate
//!
//! A runnable coding-agent application (TUI + desktop) built on
//! top of [`reinsman_sdk`]. The SDK owns business-agnostic agent
//! fundamentals (messages, tools, the ReAct runtime, sandbox, workspace); this
//! crate owns everything that is a *product* decision: how sessions are stored,
//! what the task ledger records, how memory is curated, how the interfaces are
//! assembled.
//!
//! ## Why this lib exists
//!
//! This crate used to be a **binary-only** target with every module hung off
//! `main.rs`, which made the module graph impossible to see (`cargo doc` produced
//! nothing) and left no stable facade. It is now a normal lib + a thin
//! `main.rs` shell. The public surface is deliberately **tiny** ([`run`]): this
//! is an application, not a library, so its internals stay `pub(crate)` and are
//! documented here rather than exported. Run `cargo doc --document-private-items`
//! to browse the full module tree.
//!
//! ## Layering (dependency direction points downward)
//!
//! ```text
//! interface/        ← rendering: tui / desktop
//!   ├─ session/     ← interface-agnostic multi-session orchestration (shared)
//!   └─ runtime/     ← desktop runtime core (shared with the session layer)
//! bootstrap.rs      ← assembly: builds the AgentFactory everything hangs off
//!   prompt.rs       ← application-side system-prompt construction
//! domain/           ← application domain state & types (sessions, projects,
//!                      status projection, model catalog, task ledger, …)
//! infra/            ← infrastructure with no agent semantics (settings,
//!                      storage paths, prompt templating)
//! memory/ skills/ subagent/ tools/   ← capabilities
//! ```
//!
//! The `pub(crate) use` re-exports at the bottom keep the historical flat paths
//! (`crate::settings`, `crate::session`, …) working after the files moved into
//! `infra/` and `domain/`, so no call site had to change.
//!
//! ## Known structural debt (deliberately not fixed here)
//!
//! Three production **module cycles** remain; breaking them needs type
//! relocation, not directory moves: `settings ↔ storage`,
//! `models ↔ model_providers`, `bootstrap ↔ subagent`. See `Agent.md` §8.

// ── entry / assembly layer ────────────────────────────────────────────────
pub(crate) mod bootstrap;
pub(crate) mod prompt;

// ── interfaces ────────────────────────────────────────────────────────────
pub(crate) mod interface;

// ── capabilities ──────────────────────────────────────────────────────────
pub(crate) mod memory;
pub(crate) mod skills;
pub(crate) mod subagent;
pub(crate) mod tools;

// ── eval harness (feature-gated: `cargo eval locomo ...`) ──────────────────
#[cfg(feature = "eval")]
pub(crate) mod eval;

// ── domain & infrastructure (files live in subdirectories; flat paths are
//    re-exported below for backwards compatibility) ─────────────────────────
pub(crate) mod domain;
pub(crate) mod infra;

// ── flat-path compatibility re-exports (crate-internal) ───────────────────
pub(crate) use domain::{
    model_providers, models, project, session, status, todo, workspace_search,
};
pub(crate) use infra::{artifact, log, prompt_template, settings, storage};

use reinsman_sdk::AgentError;

/// Interface mode: TUI (default) or the desktop interface.
///
/// Selected by the `--desktop` launch flag; the `REINSMAN_INTERFACE=desktop` env var works too.
/// Both interfaces share the same [`bootstrap::AgentFactory`] assembly (see `docs/desktop-interface.md`).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Mode {
    Tui,
    Desktop,
}

impl Mode {
    fn from_env_and_args() -> Self {
        let interface = std::env::var("REINSMAN_INTERFACE").ok();
        if std::env::args().any(|arg| arg == "--desktop") || interface.as_deref() == Some("desktop")
        {
            Mode::Desktop
        } else {
            Mode::Tui
        }
    }
}

/// Application entry point: assemble the [`bootstrap::AgentFactory`] and hand off to the
/// selected interface.
///
/// This is the crate's **only** public item. Everything else is `pub(crate)` — the
/// application is not a reusable library, so it exposes just this one door.
///
/// # Errors
///
/// Returns [`AgentError`] if assembly or the interface run fails.
pub fn run() -> Result<(), AgentError> {
    let _ = dotenvy::dotenv();

    // Both interfaces (desktop / TUI) share one state root: `~/.reinsman`.
    // Running them on the same machine under the same OS user intentionally means they
    // see the same projects / sessions / config.
    // Workspace root: decides "which project this run is for", and is the source of workspace-level config.
    let working_dir = prompt::workspace_root();

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .map_err(|error| AgentError::Other(Box::new(error)))?;

    let factory = runtime.block_on(async {
        // Assembly and catalog prewarming may spawn background tasks.
        let factory = bootstrap::AgentFactory::assemble(working_dir)?;
        factory.prewarm_model_catalog();
        Ok::<_, AgentError>(factory)
    })?;

    match Mode::from_env_and_args() {
        Mode::Tui => runtime.block_on(interface::run(factory)),
        // Desktop interface: enter the Tauri event loop (blocks the main thread).
        Mode::Desktop => {
            // Share the live runtime, but enter Tauri outside any block_on.
            #[cfg(feature = "desktop")]
            tauri::async_runtime::set(runtime.handle().clone());
            interface::desktop::run(factory)
        }
    }
    .map_err(|error| AgentError::Other(Box::new(error)))?;

    Ok(())
}

/// Entry point for the `reinsman-eval` binary (`eval` feature only).
///
/// Drives the application-layer memory module through a minimal SDK `Agent`
/// (no system prompt, no tools, no compaction). See `docs/eval-harness.md`.
///
/// # Errors
///
/// Never returns an error: the exit code carries the verdict (`0` ok, `1` gate regression, `2` failure).
#[cfg(feature = "eval")]
#[must_use]
pub fn run_eval() -> std::process::ExitCode {
    eval::main()
}

/// Serialization for tests that mutate process-wide environment variables.
///
/// `REINSMAN_WORKSPACE` / `LOCAL_*` are global: two tests touching them in parallel see each
/// other's value. A per-module mutex does not cover that -- `tools::*` tests held their own lock
/// and still raced with `interface::tui::command` tests, which made
/// `init_expands_to_prompt_when_guide_missing` fail intermittently (reading a workspace another
/// test had just installed). One lock for the whole crate. Async tests take it with `.lock()`,
/// plain `#[test]`s with `blocking_lock()`.
#[cfg(test)]
pub(crate) mod test_env {
    /// Holds the environment stable for the duration of a test.
    pub(crate) static ENV_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
}
