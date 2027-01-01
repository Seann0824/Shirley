use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use reinsman_sdk::workspace::{WorkSpace, WorkspaceError};
use reinsman_sdk::{ToolContext, ToolError, tool};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncSeekExt, BufReader};

/// Default line count. Used when the model does not specify, to avoid "reading the whole file by the way".
/// 150 covers 77% of the historical `line_count` requests at ~25% fewer tokens than 200
/// (`reports/read-write-tool-api-design.html` 3.2).
const DEFAULT_LINE_COUNT: usize = 150;

/// Hard cap on lines per read. Even if the model explicitly asks for more, it will not flood the context in one go.
const MAX_LINE_COUNT: usize = 2000;

/// Byte cap per output. When the line count is within limits but the content is too long (e.g. a very long compressed file, a huge single line),
/// this layer truncates as a fallback, keeping context usage bounded.
const MAX_OUTPUT_BYTES: usize = 64 * 1024;

/// Binary sniff window: if a NUL appears in this many leading bytes, treat it as a binary file and reject.
pub(crate) const BINARY_SNIFF_BYTES: usize = 8 * 1024;

/// How far past the excerpt the read keeps scanning, only to count the file's total lines.
///
/// The header reports the total so the model never has to ask with a separate `wc -l` (767 of those
/// in the historical sessions), but a 100-line read of a huge file must not become a full-file scan:
/// past this budget the total is simply left out.
const MAX_TOTAL_LINE_SCAN_BYTES: usize = 4 * 1024 * 1024;

/// Workspace root: reads the `REINSMAN_WORKSPACE` env var first, otherwise falls back to the current directory.
/// Kept consistent with the `bash` tool to avoid drift between the two.
pub(crate) fn workspace_root() -> Option<PathBuf> {
    std::env::var("REINSMAN_WORKSPACE")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::current_dir().ok())
}

/// The Agent's real workspace root, injected into the [`ToolContext`] by the application layer
/// (`bootstrap::build_agent_with`).
///
/// `read` / `grep` used to derive their root from the `REINSMAN_WORKSPACE` env var (falling back to
/// the process CWD), which is decoupled from the `Agent`'s `working_dir`. Whenever the two differ
/// (e.g. the desktop interface's multi-project mode: one process, several project roots), a relative
/// path was resolved against the wrong directory and reported as an error. Carrying the real root
/// here keeps the tools aligned with the Agent.
#[derive(Clone, Debug)]
pub struct WorkspaceRoot(pub PathBuf);

/// The full set of roots a project exposes to its file tools: the **primary** workspace root
/// first, followed by any additional source folders attached to the project. A project can span
/// several local checkouts (e.g. a Rust service plus its TypeScript frontend); a relative path is
/// resolved against the first root that actually contains it.
///
/// The SDK's [`WorkSpace`] stays single-root by contract -- multi-root is an application-layer
/// composition, so this type lives here and the tools try each root in turn.
#[derive(Clone, Debug)]
pub struct WorkspaceRoots(pub Vec<PathBuf>);

/// Resolve the roots the tools should operate against, preferring the multi-root
/// [`WorkspaceRoots`] the application layer injected, then the single [`WorkspaceRoot`], then the
/// legacy `REINSMAN_WORKSPACE` env var / process CWD (so the tools still work when invoked without
/// a context, e.g. unit tests).
pub(crate) fn resolve_workspace_roots(ctx: &ToolContext) -> Option<Vec<PathBuf>> {
    if let Some(roots) = ctx.get::<WorkspaceRoots>() {
        let mut roots = roots.0.clone();
        roots.retain(|root| !root.as_os_str().is_empty());
        if !roots.is_empty() {
            return Some(roots);
        }
    }
    ctx.get::<WorkspaceRoot>()
        .map(|root| vec![root.0.clone()])
        .or_else(|| workspace_root().map(|root| vec![root]))
}

/// Translate an absolute path that points **inside** `root` into the workspace-relative spelling the
/// tools' boundary expects.
///
/// Models (and people) routinely hand a tool an absolute path copied out of earlier output -- an
/// `ls` listing, a stack trace, the workspace root the system prompt printed. The SDK's
/// [`WorkSpace::resolve`] rejects absolute paths **by contract** (that is the security boundary and
/// stays untouched), so the compatibility shim lives here: a path under a known root is rewritten to
/// its relative form and then goes through the normal boundary check; anything genuinely outside
/// every root is returned unchanged, so it still fails with `[path outside workspace]`.
pub(crate) fn relative_to_root(root: &Path, input: &str) -> String {
    let input_path = Path::new(input);
    if !input_path.is_absolute() {
        return input.to_owned();
    }
    // `WorkSpace::new` canonicalizes the root, so compare against the canonical root too (on macOS
    // a temp root is `/var/...` while the canonical path is `/private/var/...`).
    let canonical_root = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    // An existing path canonicalizes directly; a path that does not exist yet (a new file) is
    // canonicalized through its parent, so the comparison still sees through symlinks.
    let candidate = if let Ok(canonical) = std::fs::canonicalize(input_path) {
        canonical
    } else {
        let (Some(parent), Some(name)) = (input_path.parent(), input_path.file_name()) else {
            return input.to_owned();
        };
        let Ok(canonical_parent) = std::fs::canonicalize(parent) else {
            return input.to_owned();
        };
        canonical_parent.join(name)
    };
    match candidate.strip_prefix(&canonical_root) {
        Ok(relative) if relative.as_os_str().is_empty() => ".".to_owned(),
        Ok(relative) => relative.to_string_lossy().into_owned(),
        Err(_) => input.to_owned(),
    }
}

/// Suspected secret file: rejected by default, to avoid reading `.env` / private keys into the context and then sending them to the model
/// (see `docs/security.md` section 3).
#[expect(
    clippy::case_sensitive_file_extension_comparisons,
    reason = "`name` is lowercased on the line below, so the comparisons are already case-insensitive"
)]
pub(crate) fn is_secret_file(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name == ".env"
        || name.starts_with(".env.")
        || name.ends_with(".pem")
        || name.ends_with(".key")
        || name == ".netrc"
        || name == "credentials"
        || name.starts_with("id_rsa")
        || name.starts_with("id_dsa")
        || name.starts_with("id_ecdsa")
        || name.starts_with("id_ed25519")
}

/// Clip `text` at a character boundary to no more than `budget` bytes.
pub(crate) fn clip_to_budget(text: &str, budget: usize) -> &str {
    if text.len() <= budget {
        return text;
    }
    let mut end = 0;
    for (index, ch) in text.char_indices() {
        if index + ch.len_utf8() > budget {
            break;
        }
        end = index + ch.len_utf8();
    }
    &text[..end]
}

/// Read a text file inside the workspace by line, returning a line-numbered excerpt.
///
/// Its reason to exist is to **make reading controllable**: paths are constrained to the workspace, and both line count and byte count have
/// hard caps, so the model no longer needs to (and should not) read a whole file raw with `cat` and flood the context.
///
/// Returning plain text rather than structured JSON is deliberate -- directly readable by the model, and the line numbers make it easy to
/// continue reading with `start_line`.
#[tool(
    description = "Read a file inside the workspace line by line, returning a line-numbered excerpt. The header states the file's total line count; reaching the end of the excerpt prints how many lines remain and which start_line continues, so a long file is read in a few follow-up calls instead of one big dump. An image or a document (PDF, office, media) is attached to the chat instead, and you only get a short description. For large files, locate the area with the grep tool first, then read the relevant range with this tool; do not cat the whole file."
)]
pub async fn read(
    ctx: &ToolContext,
    #[param(
        description = "file path, relative to the workspace root; an absolute path inside the workspace is accepted and translated, paths outside the workspace are rejected"
    )]
    path: String,
    #[param(description = "start line, 1-based; defaults to line 1")] start_line: Option<usize>,
    #[param(description = "maximum number of lines to read, defaults to 150, hard cap 2000")]
    line_count: Option<usize>,
) -> Result<serde_json::Value, ToolError> {
    let roots = resolve_workspace_roots(ctx)
        .ok_or_else(|| ToolError::ExecutionError("cannot determine the workspace root".into()))?;
    // Pick the first root that actually contains the requested path. Falling through to the
    // primary root when nothing matches keeps the error message accurate (it will report the
    // missing file relative to the primary root).
    for root in &roots {
        // Tolerate an absolute path that lives inside this root: it is translated to its relative
        // spelling before the boundary check (an absolute path *outside* every root stays absolute
        // and is still rejected). See [`relative_to_root`].
        let relative = relative_to_root(root, &path);
        let resolved = WorkSpace::new(root.clone())
            .ok()
            .and_then(|workspace| workspace.resolve(&relative).ok())
            .filter(|resolved| resolved.exists());
        if let Some(resolved) = resolved {
            // A picture (or a PDF / deck / clip) is bytes, and bytes have no business in the
            // transcript: park them in the artifact jail and hand the render channel a part that
            // points at them. The model gets a one-line description instead of a base64 blob
            // (`docs/render-parts.md`).
            if let Some(value) = attach_artifact(ctx, &path, &relative, &resolved) {
                return Ok(value);
            }
            // `display` stays the path the caller spelled, so messages quote what was asked for.
            return read_text_range(root, &relative, &path, start_line, line_count)
                .await
                .map(serde_json::Value::String);
        }
    }
    let primary = roots
        .first()
        .cloned()
        .ok_or_else(|| ToolError::ExecutionError("cannot determine the workspace root".into()))?;
    let relative = relative_to_root(&primary, &path);
    read_text_range(&primary, &relative, &path, start_line, line_count)
        .await
        .map(serde_json::Value::String)
}

/// Project a product file the **human** should see into the artifact jail.
///
/// This covers every type the asset channel accepts *except* plain text: images become `image`
/// parts, everything else (PDF, office documents, media, archives) becomes a `file` part whose
/// mime picks the renderer on the other side. Text types return `None` so a text read keeps its
/// exact previous output -- and with it the request bytes, hence the prefix cache.
///
/// The returned object is the producer-side `parts` convention (`docs/render-parts.md`
/// §生产侧): the model sees `content` only, the chat page sees `parts`.
fn attach_artifact(
    ctx: &ToolContext,
    display: &str,
    relative: &str,
    file: &Path,
) -> Option<serde_json::Value> {
    let mime = crate::artifact::mime_for_path(file)?;
    if !crate::artifact::is_attachable(mime) {
        return None;
    }
    let readable = crate::artifact::is_inline_image(mime);
    let Some(store) = ctx.get::<crate::artifact::ArtifactStore>() else {
        return Some(serde_json::json!({
            "content": format!(
                "[file] {display} ({mime}) - this interface cannot display it, so only the description is available."
            ),
        }));
    };
    match store.put_file(file) {
        Ok(artifact) => {
            let content = if readable {
                format!(
                    "[image] {display} ({mime}, {} KB) - shown to the human in the chat. Describe it from the conversation instead of reading its bytes.",
                    artifact.bytes / 1024
                )
            } else {
                format!(
                    "[file] {display} ({mime}, {} KB) - not text, so there is nothing to read here; it has been handed to the human in the chat. If you need its contents, extract them with a tool instead.",
                    artifact.bytes / 1024
                )
            };
            Some(serde_json::json!({
                "content": content,
                "parts": [crate::artifact::part_for_path(
                    &artifact,
                    relative,
                    display,
                    artifact.bytes
                )],
            }))
        }
        Err(error) => Some(serde_json::json!({
            "content": format!("[file] {display} - could not be attached to the chat: {error}"),
        })),
    }
}

/// Controlled read kernel: reads the relative path `path` under `root` by line, returning a line-numbered excerpt.
///
/// This is the **only read implementation** for `read` (root = workspace) and `read_skill_file` (root = skill directory)
/// -- the boundary lives in one place (`docs/security.md`): paths constrained to `root`, hard caps on line /
/// byte counts, suspected-secret rejection, binary sniffing. `display` is the path name shown to the model
/// (a relative reference), kept separate from `path`, so skill scenarios can show forms like `scripts/foo.py`.
pub(crate) async fn read_text_range(
    root: &Path,
    path: &str,
    display: &str,
    start_line: Option<usize>,
    line_count: Option<usize>,
) -> Result<String, ToolError> {
    let start_line = start_line.unwrap_or(1);
    if start_line == 0 {
        return Err(ToolError::ArgumentsError(
            "start line must be greater than 0".into(),
        ));
    }
    let requested = line_count.unwrap_or(DEFAULT_LINE_COUNT);
    if requested == 0 {
        return Err(ToolError::ArgumentsError(
            "line count must be greater than 0".into(),
        ));
    }
    let count = requested.min(MAX_LINE_COUNT);

    // 1. Path first goes through the root constraint: `..` escapes and out-of-root absolute paths
    //    are both rejected here. An absolute path that points *inside* `root` is translated to its
    //    relative form first -- the boundary is unchanged, only the spelling is tolerated
    //    ([`relative_to_root`]).
    let workspace = WorkSpace::new(root.to_path_buf()).map_err(|error| {
        ToolError::ExecutionError(format!("workspace initialization failed: {error}"))
    })?;
    let relative = relative_to_root(root, path);
    let resolved = workspace.resolve(&relative).map_err(|error| match error {
        // Escape / invalid path are both request-side problems: the model can succeed by changing the path or its spelling,
        // so classify as an argument error rather than an execution failure.
        WorkspaceError::OutsideRoot(_) | WorkspaceError::InvalidPath(_) => {
            ToolError::ArgumentsError(error.to_string())
        }
        WorkspaceError::Io(_) => ToolError::ExecutionError(error.to_string()),
    })?;

    // 2. Secret files are rejected by default.
    if let Some(name) = resolved.file_name().and_then(|name| name.to_str())
        && is_secret_file(name)
    {
        return Err(ToolError::ArgumentsError(format!(
            "refusing to read a suspected secret file: {display}"
        )));
    }

    // 3. Directories / special files get clear guidance, rather than a baffling read failure.
    let metadata = tokio::fs::metadata(&resolved).await.map_err(|error| {
        ToolError::ExecutionError(format!("failed to read metadata of {display}: {error}"))
    })?;
    if metadata.is_dir() {
        return Err(ToolError::ExecutionError(format!(
            "{display} is a directory; use bash's ls to list a directory, this tool reads files only"
        )));
    }
    if !metadata.is_file() {
        return Err(ToolError::ExecutionError(format!(
            "{display} is not a regular file and cannot be read"
        )));
    }

    // 4. Open and do binary sniffing.
    let mut file = tokio::fs::File::open(&resolved).await.map_err(|error| {
        ToolError::ExecutionError(format!("failed to open file {display}: {error}"))
    })?;
    let mut sniff = vec![0u8; BINARY_SNIFF_BYTES];
    let sniffed = file.read(&mut sniff).await.map_err(|error| {
        ToolError::ExecutionError(format!("failed to read file {display}: {error}"))
    })?;
    if sniff[..sniffed].contains(&0) {
        return Err(ToolError::ExecutionError(format!(
            "{display} looks like a binary file; read refused"
        )));
    }
    file.seek(std::io::SeekFrom::Start(0))
        .await
        .map_err(|error| {
            ToolError::ExecutionError(format!("failed to seek in file {display}: {error}"))
        })?;

    // 5. Skip to the start line.
    let mut reader = BufReader::new(file);
    let mut buffer = Vec::new();
    let mut line_no = 1usize;
    while line_no < start_line {
        buffer.clear();
        let read = reader
            .read_until(b'\n', &mut buffer)
            .await
            .map_err(|error| {
                ToolError::ExecutionError(format!("failed to read file {display}: {error}"))
            })?;
        if read == 0 {
            // The file is shorter than `start_line`: report its real length so the model can aim
            // at the tail instead of guessing (the old `tail -N` habit).
            let total = line_no - 1;
            return Ok(format!(
                "[{display} has {total} lines; nothing to read at line {start_line}]"
            ));
        }
        line_no += 1;
    }

    // 6. Read line by line, bounded by both the line count and byte caps. Past the excerpt the
    //    reader keeps going -- up to `MAX_TOTAL_LINE_SCAN_BYTES` -- only to count the file's total
    //    lines, which the header reports.
    let mut out = String::new();
    let mut emitted = 0usize;
    let mut truncated = false;
    // The skip loop above already proved lines `1..start_line` exist.
    let mut total_lines = start_line - 1;
    let mut counted_bytes = 0usize;
    let mut total_complete = true;
    loop {
        buffer.clear();
        let read = reader
            .read_until(b'\n', &mut buffer)
            .await
            .map_err(|error| {
                ToolError::ExecutionError(format!("failed to read file {display}: {error}"))
            })?;
        if read == 0 {
            break;
        }
        total_lines += 1;

        if emitted >= count || truncated {
            // Past the excerpt: a line still to come means the read stopped early, and the rest is
            // only counted for the total -- give up on the total when the remainder is huge.
            truncated = true;
            counted_bytes += read;
            if counted_bytes > MAX_TOTAL_LINE_SCAN_BYTES {
                total_complete = false;
                break;
            }
            continue;
        }

        let text = String::from_utf8_lossy(&buffer);
        let text = text.trim_end_matches(['\n', '\r']);
        let prefix = format!("{:>6} | ", start_line + emitted);

        let remaining = MAX_OUTPUT_BYTES.saturating_sub(out.len());
        // Leave at least room for the prefix and newline; otherwise this line does not fit, truncate directly.
        if remaining <= prefix.len() + 1 {
            truncated = true;
            continue;
        }
        out.push_str(&prefix);

        let budget = remaining - prefix.len() - 1;
        let clipped = clip_to_budget(text, budget);
        out.push_str(clipped);
        out.push('\n');

        emitted += 1;
        if clipped.len() < text.len() {
            // A single line exceeds the remaining byte budget; this line was truncated.
            truncated = true;
        }
    }

    let total = total_complete.then_some(total_lines);

    if emitted == 0 {
        return Ok(match total {
            Some(total) => {
                format!("[{display} has {total} lines; nothing to read at line {start_line}]")
            }
            None => format!("[{display} ended before line {start_line}; nothing to read]"),
        });
    }

    let last_line = start_line + emitted - 1;
    let mut result = match total {
        Some(total) => format!("# {display} (lines {start_line}-{last_line} of {total})\n{out}"),
        None => format!("# {display} (lines {start_line}-{last_line})\n{out}"),
    };
    if truncated {
        let next = last_line + 1;
        match total {
            Some(total) => {
                let remaining = total.saturating_sub(last_line);
                let _ = writeln!(
                    result,
                    "[content truncated; {remaining} more lines; to continue, use start_line={next}]"
                );
            }
            None => {
                let _ = writeln!(
                    result,
                    "[content truncated; to continue, use start_line={next}]"
                );
            }
        }
    }
    Ok(result)
}

/// Number of lines in `text`: a trailing newline does not open an extra empty line, and an empty
/// text has zero lines.
pub(crate) fn count_lines(text: &str) -> usize {
    if text.is_empty() {
        0
    } else {
        text.matches('\n').count() + usize::from(!text.ends_with('\n'))
    }
}

/// Classify a boundary violation the way `read` does: an out-of-workspace or unusable path is an
/// argument problem (the model can fix it by writing the path differently), not an execution one.
pub(crate) fn path_error(error: &WorkspaceError) -> ToolError {
    match error {
        WorkspaceError::OutsideRoot(_) | WorkspaceError::InvalidPath(_) => {
            ToolError::ArgumentsError(error.to_string())
        }
        WorkspaceError::Io(_) => ToolError::ExecutionError(error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Tests mutate the process-level workspace env var; run serially to avoid interference.
    // Use tokio's Mutex: the guard may be held across await, std's would be flagged by clippy.
    use crate::test_env::ENV_LOCK;

    /// Read a path and project it to the text the model sees (`read` now returns a JSON object
    /// when the file is an artifact-backed image, a plain string otherwise).
    async fn read_text(
        ctx: &ToolContext,
        path: &str,
        start_line: Option<usize>,
        line_count: Option<usize>,
    ) -> Result<String, ToolError> {
        read(ctx, path.into(), start_line, line_count)
            .await
            .map(|value| match value {
                serde_json::Value::String(text) => text,
                other => other["content"].as_str().unwrap_or_default().to_string(),
            })
    }

    /// Create a unique temporary workspace directory.
    fn temp_workspace(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "reinsman_read_{tag}_{}_{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn reads_lines_with_line_numbers() {
        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("basic");
        std::fs::write(dir.join("a.txt"), "first\nsecond\nthird\n").unwrap();
        // SAFETY: env var is changed serially within the test, not concurrently with other threads.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        let out = read_text(&ToolContext::new(), "a.txt", None, None)
            .await
            .unwrap();

        assert!(
            out.contains("     1 | first"),
            "should include line numbers: {out}"
        );
        assert!(
            out.contains("     3 | third"),
            "should read the third line: {out}"
        );
        assert!(
            !out.contains("truncated"),
            "should not hint truncation when content is complete: {out}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn supports_start_line_and_continuation() {
        use std::fmt::Write as _;
        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("range");
        let body: String = (1..=10).fold(String::new(), |mut acc, n| {
            writeln!(acc, "line{n}").unwrap();
            acc
        });
        std::fs::write(dir.join("b.txt"), body).unwrap();
        // SAFETY: test-only env mutation; the test holds ENV_LOCK for its whole duration, so no other env-mutating test runs concurrently.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        let out = read_text(&ToolContext::new(), "b.txt", Some(3), Some(2))
            .await
            .unwrap();

        assert!(
            out.contains("     3 | line3"),
            "should start at line 3: {out}"
        );
        assert!(
            out.contains("     4 | line4"),
            "should read two lines: {out}"
        );
        assert!(
            !out.contains("line5"),
            "should not exceed the line cap: {out}"
        );
        assert!(
            out.contains("start_line=5"),
            "should hint the continuation position: {out}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn rejects_outside_workspace() {
        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("escape");
        // SAFETY: test-only env mutation; the test holds ENV_LOCK for its whole duration, so no other env-mutating test runs concurrently.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        let err = read(&ToolContext::new(), "../etc/passwd".to_string(), None, None)
            .await
            .unwrap_err();
        assert!(
            matches!(err, ToolError::ArgumentsError(_)),
            "escape should be an argument error: {err:?}"
        );
        assert!(
            err.to_string().contains("outside workspace"),
            "should explain the escape: {err}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn relative_to_root_translates_only_paths_inside_the_root() {
        let dir = temp_workspace("relative_to_root");
        std::fs::create_dir_all(dir.join("nested")).unwrap();
        std::fs::write(dir.join("nested/a.txt"), "x").unwrap();

        // Relative input is passed through untouched -- the SDK boundary still sees it verbatim.
        assert_eq!(relative_to_root(&dir, "nested/a.txt"), "nested/a.txt");
        assert_eq!(relative_to_root(&dir, "."), ".");

        // An absolute path inside the root is rewritten to its relative spelling (the root itself
        // is "."), including a file that does not exist yet, mapped through its parent.
        assert_eq!(
            relative_to_root(&dir, &dir.join("nested/a.txt").to_string_lossy()),
            "nested/a.txt"
        );
        assert_eq!(
            relative_to_root(&dir, &dir.join("nested/new.txt").to_string_lossy()),
            "nested/new.txt"
        );
        assert_eq!(relative_to_root(&dir, &dir.to_string_lossy()), ".");

        // Outside the root the input is returned untouched, so the boundary still rejects it.
        assert_eq!(relative_to_root(&dir, "/etc/hosts"), "/etc/hosts");
        let escaping = dir.join("..").to_string_lossy().into_owned();
        assert_eq!(relative_to_root(&dir, &escaping), escaping);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn accepts_absolute_path_inside_the_workspace() {
        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("absolute_inside");
        std::fs::write(dir.join("a.txt"), "first\n").unwrap();
        // SAFETY: test-only env mutation; the test holds ENV_LOCK for its whole duration, so no other env-mutating test runs concurrently.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        let absolute = dir.join("a.txt").to_string_lossy().into_owned();
        let out = read_text(&ToolContext::new(), &absolute, None, None)
            .await
            .unwrap();
        assert!(
            out.contains("     1 | first"),
            "an absolute path inside the workspace should read: {out}"
        );
        // An absolute path outside the workspace is still an argument error naming the boundary.
        let err = read(&ToolContext::new(), "/etc/hosts".to_string(), None, None)
            .await
            .unwrap_err();
        assert!(matches!(err, ToolError::ArgumentsError(_)), "{err:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn rejects_absolute_path() {
        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("absolute");
        // SAFETY: test-only env mutation; the test holds ENV_LOCK for its whole duration, so no other env-mutating test runs concurrently.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        let err = read(&ToolContext::new(), "/etc/hosts".to_string(), None, None)
            .await
            .unwrap_err();
        assert!(
            matches!(err, ToolError::ArgumentsError(_)),
            "absolute path should be rejected: {err:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn rejects_secret_file() {
        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("secret");
        std::fs::write(dir.join(".env"), "LOCAL_API_KEY=leak").unwrap();
        // SAFETY: test-only env mutation; the test holds ENV_LOCK for its whole duration, so no other env-mutating test runs concurrently.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        let err = read(&ToolContext::new(), ".env".to_string(), None, None)
            .await
            .unwrap_err();
        assert!(
            err.to_string().contains("secret"),
            "should reject secret files: {err}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn rejects_binary_file() {
        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("binary");
        std::fs::write(dir.join("bin"), [0u8, 1, 2, 3, 0, 255]).unwrap();
        // SAFETY: test-only env mutation; the test holds ENV_LOCK for its whole duration, so no other env-mutating test runs concurrently.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        let err = read(&ToolContext::new(), "bin".to_string(), None, None)
            .await
            .unwrap_err();
        assert!(
            err.to_string().contains("binary"),
            "should reject binary: {err}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn rejects_directory() {
        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("dir");
        std::fs::create_dir(dir.join("sub")).unwrap();
        // SAFETY: test-only env mutation; the test holds ENV_LOCK for its whole duration, so no other env-mutating test runs concurrently.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        let err = read(&ToolContext::new(), "sub".to_string(), None, None)
            .await
            .unwrap_err();
        assert!(
            err.to_string().contains("directory"),
            "should guide to use ls: {err}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn caps_output_bytes() {
        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("bytes");
        // A single line already exceeds the byte cap; it must be truncated rather than stuffed into the context whole.
        let big = "a".repeat(MAX_OUTPUT_BYTES * 2);
        std::fs::write(dir.join("big.txt"), big).unwrap();
        // SAFETY: test-only env mutation; the test holds ENV_LOCK for its whole duration, so no other env-mutating test runs concurrently.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        let out = read_text(&ToolContext::new(), "big.txt", None, None)
            .await
            .unwrap();
        assert!(
            out.contains("truncated"),
            "should hint truncation: length {}",
            out.len()
        );
        assert!(
            out.len() <= MAX_OUTPUT_BYTES + 200,
            "output should be bounded by the byte cap, actual {}",
            out.len()
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn registers_and_invokes_through_tool_manager() {
        use reinsman_sdk::{ToolCall, ToolManager};

        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("manager");
        std::fs::write(dir.join("m.txt"), "alpha\nbeta\n").unwrap();
        // SAFETY: test-only env mutation; the test holds ENV_LOCK for its whole duration, so no other env-mutating test runs concurrently.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        // Use the macro-generated `tool()` to verify the full path of registration + argument deserialization + invocation.
        let mut manager = ToolManager::new();
        manager
            .register(read::tool())
            .expect("registration should succeed");

        let definition = manager
            .definitions()
            .into_iter()
            .find(|d| d.name == "read")
            .expect("should get the read definition");
        assert!(
            manager
                .definitions()
                .iter()
                .all(|tool| tool.name != "read_file")
        );
        assert!(
            definition.description.contains("line"),
            "the description should explain the read semantics: {}",
            definition.description
        );

        let call = ToolCall {
            id: "c1".into(),
            name: "read".into(),
            arguments: r#"{"path":"m.txt","start_line":1,"line_count":1}"#.into(),
        };
        let output = manager
            .invoke(&call, reinsman_sdk::ToolContext::new())
            .await
            .expect("invocation should succeed");
        let text = output.as_str().unwrap_or_default();
        assert!(text.contains("alpha"), "should read the content: {text}");
        assert!(
            !text.contains("beta"),
            "should be bounded by the line count: {text}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn caps_line_count() {
        use std::fmt::Write as _;
        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("lines");
        let body: String = (1..=MAX_LINE_COUNT + 50).fold(String::new(), |mut acc, n| {
            writeln!(acc, "l{n}").unwrap();
            acc
        });
        std::fs::write(dir.join("many.txt"), body).unwrap();
        // SAFETY: test-only env mutation; the test holds ENV_LOCK for its whole duration, so no other env-mutating test runs concurrently.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        // Explicitly request far more lines than the cap; still only read up to the cap.
        let out = read_text(
            &ToolContext::new(),
            "many.txt",
            None,
            Some(MAX_LINE_COUNT * 2),
        )
        .await
        .unwrap();
        let lines = out.lines().filter(|l| l.contains(" | ")).count();
        assert_eq!(lines, MAX_LINE_COUNT, "should read exactly the line cap");
        assert!(
            out.contains("truncated"),
            "should hint there is more: {out}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn reports_total_lines_and_remaining_when_truncated() {
        use std::fmt::Write as _;
        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("total");
        let body: String = (1..=300).fold(String::new(), |mut acc, n| {
            writeln!(acc, "line{n}").unwrap();
            acc
        });
        std::fs::write(dir.join("big.txt"), body).unwrap();
        // SAFETY: test-only env mutation; the test holds ENV_LOCK for its whole duration, so no other env-mutating test runs concurrently.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        // The header carries the file's total, so no separate `wc -l` is needed to see where it ends.
        let out = read_text(&ToolContext::new(), "big.txt", Some(1), Some(10))
            .await
            .unwrap();
        assert!(out.starts_with("# big.txt (lines 1-10 of 300)\n"), "{out}");
        assert!(out.contains("290 more lines"), "{out}");
        assert!(out.contains("start_line=11"), "{out}");

        // The default window is 150 lines, not 200.
        let out = read_text(&ToolContext::new(), "big.txt", None, None)
            .await
            .unwrap();
        assert!(out.contains("(lines 1-150 of 300)"), "{out}");
        assert_eq!(out.lines().filter(|line| line.contains(" | ")).count(), 150);

        // Reading right up to the end stays silent about continuing.
        let out = read_text(&ToolContext::new(), "big.txt", Some(295), Some(150))
            .await
            .unwrap();
        assert!(out.contains("(lines 295-300 of 300)"), "{out}");
        assert!(!out.contains("truncated"), "{out}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn reports_the_real_length_when_start_line_is_past_the_end() {
        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("pastend");
        std::fs::write(dir.join("short.txt"), "a\nb\nc\n").unwrap();
        // SAFETY: test-only env mutation; the test holds ENV_LOCK for its whole duration, so no other env-mutating test runs concurrently.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        let out = read_text(&ToolContext::new(), "short.txt", Some(500), None)
            .await
            .unwrap();
        assert_eq!(out, "[short.txt has 3 lines; nothing to read at line 500]");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn count_lines_matches_the_line_numbering() {
        assert_eq!(count_lines(""), 0);
        assert_eq!(count_lines("a"), 1);
        assert_eq!(count_lines("a\n"), 1);
        assert_eq!(count_lines("a\nb"), 2);
        assert_eq!(count_lines("a\nb\n"), 2);
    }
}
