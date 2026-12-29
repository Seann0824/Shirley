//! Global application state. Source workspaces contain no Reinsman runtime files.
//! Configuration is shared; conversation/project-memory namespaces use canonical paths.
//!
//! All legacy-state migrations (`<workspace>/.reinsman`, the `<config_dir>/reinsman` root and the
//! old single-file `session.jsonl`) were removed once they had done their job; `~/.reinsman` is
//! now simply used as it is. See `docs/storage.md`.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use uuid::Uuid;

/// The single, interface-agnostic state root: `~/.reinsman`.
///
/// Both the desktop/TUI and the cloud/server share this one directory — running them on
/// the same machine under the same OS user means they intentionally see the same
/// `projects.json`, sessions, memory and `config.toml`. (This replaced the earlier
/// `<config_dir>/reinsman` root, which was also per-user and therefore already shared;
/// the explicit home path just makes it predictable and identical across platforms.)
pub fn global_root() -> PathBuf {
    dirs::home_dir().map_or_else(
        || std::env::temp_dir().join("reinsman"),
        |path| path.join(".reinsman"),
    )
}

pub fn config_path() -> PathBuf {
    global_root().join("config.toml")
}

#[derive(Debug)]
pub struct StoragePaths {
    pub global: PathBuf,
    pub state: PathBuf,
}

impl StoragePaths {
    pub fn new(global: PathBuf, workspace: &Path) -> io::Result<Self> {
        let workspace = fs::canonicalize(workspace)?;
        let id = Uuid::new_v5(
            &Uuid::NAMESPACE_URL,
            workspace.as_os_str().as_encoded_bytes(),
        );
        let state = global.join("workspaces").join(id.to_string());
        Ok(Self { global, state })
    }

    /// Bytes a chat page is allowed to open: `RenderPart`s point here by id, never by path.
    /// It is derived state (regenerable from a tool run), deliberately *not* session state.
    pub fn artifacts(&self) -> PathBuf {
        self.state.join("artifacts")
    }

    pub fn memory_roots(&self) -> Vec<PathBuf> {
        vec![self.global.join("memory"), self.state.join("memory")]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    fn fixture() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "reinsman-storage-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn projects_with_the_same_name_have_separate_global_state() {
        let dir = fixture();
        let a = dir.join("a/repo");
        let b = dir.join("b/repo");
        fs::create_dir_all(&a).unwrap();
        fs::create_dir_all(&b).unwrap();
        let a = StoragePaths::new(dir.join("global"), &a).unwrap();
        let b = StoragePaths::new(dir.join("global"), &b).unwrap();
        assert_ne!(a.state, b.state);
        assert_eq!(a.memory_roots()[0], b.memory_roots()[0]);
        fs::remove_dir_all(dir).unwrap();
    }
}
