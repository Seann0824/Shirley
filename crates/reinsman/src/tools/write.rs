//! Whole-file write: the "rewrite" layer above `edit`
//! (`reports/read-write-tool-api-design.html` 7.3).
//!
//! Historical sessions rewrote files through `cat > file <<'EOF'` heredocs (462 commands in the
//! session logs). This tool takes over that job with the same "replace everything" semantics, but
//! bounded to the workspace, and with a receipt: how many lines and bytes landed, whether the file
//! was created or overwritten, and an explicit warning when an overwrite throws away most of the
//! file. There is no append mode (`>>` was 1.7% of the writes) and no delete/move.

use std::path::{Path, PathBuf};

use reinsman_sdk::workspace::{WorkSpace, WorkspaceError};
use reinsman_sdk::{ToolContext, ToolError, tool};

use super::read::{
    BINARY_SNIFF_BYTES, count_lines, path_error, relative_to_root, resolve_workspace_roots,
};

/// A shrinking overwrite is called out only once the file was substantial and lost at least half
/// of its lines -- a small file legitimately bounces between 5 and 3 lines.
const SHRINK_MIN_LINES: usize = 20;

/// Create or overwrite a file inside the workspace with complete content.
///
/// The boundary is the same [`WorkSpace::resolve`] check `read` performs, so both tools agree on
/// what "inside the workspace" means. Suspected secret files *can* be written (reading them stays
/// refused) -- writing a `.env` is a legitimate action, reading one is the leak.
#[tool(
    description = "Create a new file, or overwrite an existing one with complete content. Use it for whole files only: to change a small part of an existing file use the edit tool instead (do not resend the whole file to change one line). Missing parent directories are created automatically. The path must stay inside the workspace; a suspected secret file can be written (reading it stays refused). Returns a write receipt: created or overwritten, lines, bytes, and an explicit warning when an overwrite drops most of the file -- if that warning appears, check whether the content was truncated before continuing."
)]
pub async fn write(
    ctx: &ToolContext,
    #[param(
        description = "file path, relative to the workspace root; an absolute path inside the workspace is accepted and translated, paths outside the workspace are rejected"
    )]
    path: String,
    #[param(description = "the complete new content of the file")] content: String,
) -> Result<serde_json::Value, ToolError> {
    let roots = resolve_workspace_roots(ctx)
        .ok_or_else(|| ToolError::ExecutionError("cannot determine the workspace root".into()))?;
    let (resolved, relative) = resolve_target(&roots, &path)?;

    let previous_lines = match tokio::fs::metadata(&resolved).await {
        Ok(metadata) => {
            if metadata.is_dir() {
                return Err(ToolError::ExecutionError(format!(
                    "{path} is a directory; write creates files only"
                )));
            }
            if !metadata.is_file() {
                return Err(ToolError::ExecutionError(format!(
                    "{path} is not a regular file and cannot be overwritten"
                )));
            }
            // Refuse to clobber a binary file with text: `content` arrives as a JSON string, so a
            // head full of NUL bytes is almost never what the caller meant to replace.
            let body = tokio::fs::read(&resolved).await.map_err(|error| {
                ToolError::ExecutionError(format!("failed to read {path}: {error}"))
            })?;
            if body.iter().take(BINARY_SNIFF_BYTES).any(|&byte| byte == 0) {
                return Err(ToolError::ExecutionError(format!(
                    "{path} looks like a binary file; overwriting it with text is refused"
                )));
            }
            Some(count_lines(&String::from_utf8_lossy(&body)))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => {
            return Err(ToolError::ExecutionError(format!(
                "failed to read metadata of {path}: {error}"
            )));
        }
    };

    if let Some(parent) = resolved.parent() {
        tokio::fs::create_dir_all(parent).await.map_err(|error| {
            ToolError::ExecutionError(format!(
                "failed to create the parent directory of {path}: {error}"
            ))
        })?;
    }
    tokio::fs::write(&resolved, content.as_bytes())
        .await
        .map_err(|error| ToolError::ExecutionError(format!("failed to write {path}: {error}")))?;

    let lines = count_lines(&content);
    let action = if previous_lines.is_some() {
        "overwritten"
    } else {
        "created"
    };
    let mut receipt = serde_json::json!({
        "path": relative,
        "action": action,
        "lines": lines,
        "bytes": content.len(),
    });
    if let Some(previous) = previous_lines {
        receipt["previous_lines"] = serde_json::json!(previous);
        if previous >= SHRINK_MIN_LINES && lines * 2 <= previous {
            receipt["warning"] = serde_json::json!(format!(
                "this overwrite dropped {relative} from {previous} to {lines} lines; if only part of the file should have changed, re-read the file and use edit instead of rewriting it"
            ));
        }
    }
    // D channel (`docs/file-preview-sidebar.html` §9.3): a file this tool just wrote is the most
    // reliable thing the chat can offer to preview -- the receipt already names it, so hand the
    // render side a `file` part instead of making it parse prose.
    receipt["parts"] = serde_json::json!([crate::artifact::workspace_part_for(
        &relative,
        file_name_of(&relative),
        crate::artifact::mime_for_path(&resolved),
        content.len() as u64,
    )]);
    Ok(receipt)
}

/// The last segment of a workspace-relative path -- what the chat shows as the file name.
fn file_name_of(relative: &str) -> &str {
    relative.rsplit(['/', '\\']).next().unwrap_or(relative)
}

/// Pick the workspace root a write should land in and resolve the path inside it.
///
/// A path that already exists in one of the roots is edited **there**; a path that exists nowhere (a
/// new file) lands in the primary root. Out-of-workspace and unusable paths are rejected with the
/// same classification `read` uses -- the model can fix those by writing the path differently.
pub(super) fn resolve_target(
    roots: &[PathBuf],
    input: &str,
) -> Result<(PathBuf, String), ToolError> {
    let mut fresh: Option<(PathBuf, String)> = None;
    let mut failure: Option<ToolError> = None;
    for root in roots {
        // Tolerate an absolute path that lives inside this root; see `read::relative_to_root`.
        let relative = relative_to_root(root, input);
        match resolve_for_write(root, &relative) {
            Ok(resolved) => {
                if resolved.exists() {
                    return Ok((resolved, relative));
                }
                if fresh.is_none() {
                    fresh = Some((resolved, relative));
                }
            }
            Err(error) => {
                if failure.is_none() {
                    failure = Some(path_error(&error));
                }
            }
        }
    }
    match (fresh, failure) {
        (Some(target), _) => Ok(target),
        (None, Some(error)) => Err(error),
        (None, None) => Err(ToolError::ExecutionError(
            "cannot determine the workspace root".into(),
        )),
    }
}
/// Resolve a write target that may not exist yet.
///
/// [`WorkSpace::resolve`] canonicalizes the deepest existing ancestor, so it reports `NotFound`
/// while a parent directory is still missing -- and a brand-new nested file is a legitimate write.
/// Walk up to the first prefix the workspace can validate, then re-attach the names that still have
/// to be created. The boundary check is still the workspace's: escaped paths are rejected by
/// `resolve` before the walk can shorten anything.
fn resolve_for_write(root: &Path, relative: &str) -> Result<PathBuf, WorkspaceError> {
    let workspace = WorkSpace::new(root.to_path_buf())?;
    let mut prefix = relative;
    let mut tail: Vec<&str> = Vec::new();
    loop {
        match workspace.resolve(prefix) {
            Ok(base) => return join_tail(base, &tail, relative),
            Err(WorkspaceError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        match prefix.rsplit_once('/') {
            Some((head, leaf)) => {
                tail.push(leaf);
                prefix = head;
            }
            None => {
                // Nothing left above: start from the workspace root itself.
                if !prefix.is_empty() {
                    tail.push(prefix);
                }
                let base = workspace.resolve(".")?;
                return join_tail(base, &tail, relative);
            }
        }
    }
}

/// Re-attach the names that still have to be created. `base` already passed the workspace boundary
/// check, and a plain name cannot escape it; a `..` left in the tail would, so it is refused rather
/// than interpreted.
fn join_tail(base: PathBuf, tail: &[&str], relative: &str) -> Result<PathBuf, WorkspaceError> {
    let mut path = base;
    for part in tail.iter().rev() {
        if part.is_empty() || *part == "." {
            continue;
        }
        if *part == ".." {
            return Err(WorkspaceError::InvalidPath(relative.to_owned()));
        }
        path.push(part);
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::test_env::ENV_LOCK;

    fn temp_workspace(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "reinsman_write_{tag}_{}_{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn creates_missing_parents_and_reports_the_receipt() {
        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("create");
        // SAFETY: test-only env mutation; the test holds ENV_LOCK for its whole duration, so no other env-mutating test runs concurrently.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        let receipt = write(
            &ToolContext::new(),
            "nested/dir/new.txt".into(),
            "a\nb\n".into(),
        )
        .await
        .unwrap();

        assert_eq!(receipt["path"], "nested/dir/new.txt");
        assert_eq!(receipt["action"], "created");
        assert_eq!(receipt["lines"], 2);
        assert_eq!(receipt["bytes"], 4);
        assert!(receipt.get("warning").is_none(), "{receipt}");
        assert_eq!(
            std::fs::read_to_string(dir.join("nested/dir/new.txt")).unwrap(),
            "a\nb\n"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn shrinking_overwrite_warns_and_keeps_the_previous_line_count() {
        use std::fmt::Write as _;
        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("shrink");
        let body: String = (1..=30).fold(String::new(), |mut acc, n| {
            writeln!(acc, "line{n}").unwrap();
            acc
        });
        std::fs::write(dir.join("big.txt"), &body).unwrap();
        std::fs::write(dir.join("same.txt"), "one\ntwo\n").unwrap();
        // SAFETY: test-only env mutation; the test holds ENV_LOCK for its whole duration, so no other env-mutating test runs concurrently.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        // 30 lines -> 1 line: most of the file is gone, so the receipt says so out loud.
        let receipt = write(&ToolContext::new(), "big.txt".into(), "only\n".into())
            .await
            .unwrap();
        assert_eq!(receipt["action"], "overwritten");
        assert_eq!(receipt["previous_lines"], 30);
        assert_eq!(receipt["lines"], 1);
        let warning = receipt["warning"].as_str().unwrap_or_default();
        assert!(warning.contains("from 30 to 1 lines"), "{receipt}");
        assert!(warning.contains("edit"), "{receipt}");

        // A small file bouncing between 2 and 1 lines is normal and stays quiet.
        let receipt = write(&ToolContext::new(), "same.txt".into(), "one\n".into())
            .await
            .unwrap();
        assert_eq!(receipt["action"], "overwritten");
        assert!(receipt.get("warning").is_none(), "{receipt}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn refuses_escapes_and_binary_overwrites_but_writes_secrets() {
        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("bounds");
        std::fs::write(dir.join("blob.bin"), [0u8, 1, 2, 0]).unwrap();
        // SAFETY: test-only env mutation; the test holds ENV_LOCK for its whole duration, so no other env-mutating test runs concurrently.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        let error = write(&ToolContext::new(), "../escape.txt".into(), "x".into())
            .await
            .unwrap_err();
        assert!(matches!(error, ToolError::ArgumentsError(_)), "{error}");

        let error = write(&ToolContext::new(), "blob.bin".into(), "text".into())
            .await
            .unwrap_err();
        assert!(matches!(error, ToolError::ExecutionError(_)), "{error}");
        assert_eq!(
            std::fs::read(dir.join("blob.bin")).unwrap(),
            [0u8, 1, 2, 0],
            "a refused overwrite must leave the binary untouched"
        );

        // `read` refuses suspected secrets; writing one is a legitimate action.
        let receipt = write(&ToolContext::new(), ".env".into(), "K=V\n".into())
            .await
            .unwrap();
        assert_eq!(receipt["action"], "created");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn registers_and_invokes_through_tool_manager() {
        use reinsman_sdk::{ToolCall, ToolManager};

        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("manager");
        // SAFETY: test-only env mutation; the test holds ENV_LOCK for its whole duration, so no other env-mutating test runs concurrently.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        let mut manager = ToolManager::new();
        manager.register(write::tool()).expect("registration");
        let definition = manager
            .definitions()
            .into_iter()
            .find(|definition| definition.name == "write")
            .expect("write definition");
        let required: Vec<&str> = definition.parameters["required"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|name| name.as_str())
            .collect();
        assert_eq!(required, ["path", "content"], "{}", definition.parameters);

        let call = ToolCall {
            id: "c1".into(),
            name: "write".into(),
            arguments: r#"{"path":"w.txt","content":"hello\n"}"#.into(),
        };
        let output = manager
            .invoke(&call, ToolContext::new())
            .await
            .expect("invocation");
        assert_eq!(output["action"], "created");
        assert_eq!(
            std::fs::read_to_string(dir.join("w.txt")).unwrap(),
            "hello\n"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
