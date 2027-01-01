//! Exact-text edits: the surgical counterpart of `write`
//! (`reports/read-write-tool-api-design.html` 7.4).
//!
//! Historical sessions patched files with throwaway `python3 - <<'PY'` scripts that re-implemented
//! this contract by hand: `assert old in text` (74.6% of 1730 patches), `text.count(old) == 1`
//! (14.6%), `text.replace(old, new, 1)` (47.5%), and 54% of patches replaced more than once in the
//! same file. The tool makes that the contract: an ordered list of literal replacements applied to
//! one file, a unique anchor required by default, and an error that names the lines involved.

use reinsman_sdk::{ToolContext, ToolError, tool};

use super::read::{BINARY_SNIFF_BYTES, clip_to_budget, count_lines, resolve_workspace_roots};
use super::write::resolve_target;

/// Upper bound on `edits` per call. 54% of the historical patches made 2+ replacements, but only a
/// handful went past a dozen; 20 leaves room without letting one call rewrite a whole file.
const MAX_EDITS: usize = 20;

/// Longest snippet quoted into an error message.
const HINT_SNIPPET_BYTES: usize = 120;

/// One literal replacement inside the file.
#[derive(Clone, Debug, serde::Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Edit {
    #[schemars(
        description = "exact existing text to replace, character for character including indentation; it must occur exactly once in the file unless replace_all=true"
    )]
    old: String,
    #[schemars(description = "replacement text; keep the indentation of `old`")]
    new: String,
    #[schemars(
        description = "replace every occurrence instead of requiring a unique one; defaults to false"
    )]
    #[serde(default)]
    replace_all: bool,
}

/// Replace exact text inside an existing file.
#[tool(
    description = "Replace exact text inside an existing file. `edits` is an ordered list applied to the same file, so several changes cost one round trip. Matching is literal, character for character including indentation -- no regex, no fuzzy matching. An edit applies only when `old` occurs exactly once; zero matches or several matches are errors that report the lines involved, so add surrounding context (or set replace_all=true) instead of guessing. Use the write tool for a whole new file or a full rewrite. Returns the number of edits applied, the line each one changed, and the file's total line count."
)]
pub async fn edit(
    ctx: &ToolContext,
    #[param(
        description = "file path, relative to the workspace root; an absolute path inside the workspace is accepted and translated, paths outside the workspace are rejected"
    )]
    path: String,
    #[param(
        description = "ordered list of replacements, 1 to 20 items, applied to the file one after another"
    )]
    edits: Vec<Edit>,
) -> Result<serde_json::Value, ToolError> {
    let roots = resolve_workspace_roots(ctx)
        .ok_or_else(|| ToolError::ExecutionError("cannot determine the workspace root".into()))?;
    if edits.is_empty() {
        return Err(ToolError::ArgumentsError(
            "edits must contain at least 1 replacement".into(),
        ));
    }
    if edits.len() > MAX_EDITS {
        return Err(ToolError::ArgumentsError(format!(
            "edits must contain at most {MAX_EDITS} replacements, got {}",
            edits.len()
        )));
    }

    let (resolved, relative) = resolve_target(&roots, &path)?;
    let metadata = match tokio::fs::metadata(&resolved).await {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Err(ToolError::ArgumentsError(format!(
                "{relative} does not exist; edit only changes existing files -- use the write tool to create it"
            )));
        }
        Err(error) => {
            return Err(ToolError::ExecutionError(format!(
                "failed to read metadata of {path}: {error}"
            )));
        }
    };
    if metadata.is_dir() {
        return Err(ToolError::ExecutionError(format!(
            "{path} is a directory; edit works on files only"
        )));
    }
    let body = tokio::fs::read(&resolved)
        .await
        .map_err(|error| ToolError::ExecutionError(format!("failed to read {path}: {error}")))?;
    if body.iter().take(BINARY_SNIFF_BYTES).any(|&byte| byte == 0) {
        return Err(ToolError::ExecutionError(format!(
            "{path} looks like a binary file; edit refused"
        )));
    }
    let mut text = String::from_utf8(body).map_err(|error| {
        ToolError::ExecutionError(format!("{path} is not valid UTF-8; edit refused: {error}"))
    })?;

    let mut changed: Vec<serde_json::Value> = Vec::new();
    for (index, edit) in edits.iter().enumerate() {
        let number = index + 1;
        if edit.old.is_empty() {
            return Err(ToolError::ArgumentsError(format!(
                "edit #{number}: old is empty; there is nothing to anchor on"
            )));
        }
        if edit.old == edit.new {
            // Nothing to do; reporting it as applied would inflate the count.
            continue;
        }
        let hits = match_positions(&text, &edit.old);
        if hits.is_empty() {
            return Err(ToolError::ArgumentsError(format!(
                "edit #{number}: old text not found in {relative}{}",
                nearest_hint(&text, &edit.old)
            )));
        }
        if hits.len() > 1 && !edit.replace_all {
            let lines: Vec<String> = hits
                .iter()
                .map(|offset| line_of(&text, *offset).to_string())
                .collect();
            return Err(ToolError::ArgumentsError(format!(
                "edit #{number}: old text matches {} times in {relative} (lines {}); add surrounding context to make it unique, or set replace_all=true",
                hits.len(),
                lines.join(", ")
            )));
        }
        let line = line_of(&text, hits[0]);
        let removed = count_lines(&edit.old);
        let added = count_lines(&edit.new);
        text = if edit.replace_all {
            text.replace(&edit.old, &edit.new)
        } else {
            text.replacen(&edit.old, &edit.new, 1)
        };
        changed.push(serde_json::json!({
            "line": line,
            "removed": removed,
            "added": added,
        }));
    }

    tokio::fs::write(&resolved, text.as_bytes())
        .await
        .map_err(|error| ToolError::ExecutionError(format!("failed to write {path}: {error}")))?;

    // D channel (`docs/file-preview-sidebar.html` §9.3): the file this edit just changed is
    // offered to the chat as a `file` part, so the human can open it without the model having to
    // spell out a link.
    let name = relative
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(&relative)
        .to_owned();
    Ok(serde_json::json!({
        "path": relative,
        "edits_applied": changed.len(),
        "changed": changed,
        "total_lines": count_lines(&text),
        "parts": [crate::artifact::workspace_part_for(
            &relative,
            &name,
            crate::artifact::mime_for_path(&resolved),
            text.len() as u64,
        )],
    }))
}

/// Byte offsets of every occurrence of `needle` (a literal, non-overlapping scan).
fn match_positions(haystack: &str, needle: &str) -> Vec<usize> {
    haystack
        .match_indices(needle)
        .map(|(offset, _)| offset)
        .collect()
}

/// 1-based line number of a byte offset.
fn line_of(text: &str, offset: usize) -> usize {
    text.as_bytes()[..offset]
        .iter()
        .filter(|&&byte| byte == b'\n')
        .count()
        + 1
}

/// Point at where a missed anchor was probably aiming, so the error is actionable.
///
/// The first non-empty line of `old` is the anchor of the anchor: exact-text edits usually miss over
/// indentation or surrounding context, and that first line often still exists somewhere. Reporting
/// its line number tells the model which region to re-read.
fn nearest_hint(text: &str, old: &str) -> String {
    let Some(anchor) = old.lines().map(str::trim).find(|line| !line.is_empty()) else {
        return String::new();
    };
    text.lines()
        .enumerate()
        .find(|(_, line)| line.contains(anchor))
        .map_or_else(
            || "; re-read the file with the read tool: the text may have changed".into(),
            |(index, line)| {
                format!(
                    "; closest match at line {}: {}",
                    index + 1,
                    clip_to_budget(line.trim(), HINT_SNIPPET_BYTES)
                )
            },
        )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    use crate::test_env::ENV_LOCK;

    fn temp_workspace(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "reinsman_edit_{tag}_{}_{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn change(old: &str, new: &str) -> Edit {
        Edit {
            old: old.into(),
            new: new.into(),
            replace_all: false,
        }
    }

    #[tokio::test]
    async fn applies_edits_in_order_and_reports_the_lines() {
        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("order");
        std::fs::write(
            dir.join("a.rs"),
            "fn one() {}\nfn two() {}\nfn three() {}\n",
        )
        .unwrap();
        // SAFETY: test-only env mutation; the test holds ENV_LOCK for its whole duration, so no other env-mutating test runs concurrently.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        let result = edit(
            &ToolContext::new(),
            "a.rs".into(),
            vec![
                change("fn two() {}", "fn dupe() {}"),
                change("fn three() {}", "fn four() {}\nfn five() {}"),
            ],
        )
        .await
        .unwrap();

        assert_eq!(result["edits_applied"], 2);
        assert_eq!(result["changed"][0]["line"], 2);
        assert_eq!(result["changed"][0]["removed"], 1);
        assert_eq!(result["changed"][0]["added"], 1);
        // The second edit's line is reported against the text the first one produced.
        assert_eq!(result["changed"][1]["line"], 3);
        assert_eq!(result["changed"][1]["added"], 2);
        assert_eq!(result["total_lines"], 4);
        assert_eq!(
            std::fs::read_to_string(dir.join("a.rs")).unwrap(),
            "fn one() {}\nfn dupe() {}\nfn four() {}\nfn five() {}\n"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn requires_a_unique_match_and_names_the_lines() {
        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("unique");
        std::fs::write(dir.join("dup.txt"), "x = 1\nx = 1\ny = 2\n").unwrap();
        // SAFETY: test-only env mutation; the test holds ENV_LOCK for its whole duration, so no other env-mutating test runs concurrently.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        let error = edit(
            &ToolContext::new(),
            "dup.txt".into(),
            vec![change("x = 1", "x = 2")],
        )
        .await
        .unwrap_err();
        let message = error.to_string();
        assert!(message.contains("matches 2 times"), "{message}");
        assert!(message.contains("lines 1, 2"), "{message}");
        assert_eq!(
            std::fs::read_to_string(dir.join("dup.txt")).unwrap(),
            "x = 1\nx = 1\ny = 2\n",
            "a rejected edit must leave the file untouched"
        );

        // `replace_all` opts into the many-match case.
        let result = edit(
            &ToolContext::new(),
            "dup.txt".into(),
            vec![Edit {
                old: "x = 1".into(),
                new: "x = 2".into(),
                replace_all: true,
            }],
        )
        .await
        .unwrap();
        assert_eq!(result["edits_applied"], 1);
        assert_eq!(
            std::fs::read_to_string(dir.join("dup.txt")).unwrap(),
            "x = 2\nx = 2\ny = 2\n"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn a_miss_points_at_the_closest_line() {
        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("hint");
        std::fs::write(dir.join("f.rs"), "fn a() {\n    let value = 1;\n}\n").unwrap();
        // SAFETY: test-only env mutation; the test holds ENV_LOCK for its whole duration, so no other env-mutating test runs concurrently.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        // Wrong indentation: exact matching misses, and the error says where the anchor lives.
        let error = edit(
            &ToolContext::new(),
            "f.rs".into(),
            vec![change("  let value = 1;\n  return;", "  let value = 2;")],
        )
        .await
        .unwrap_err();
        let message = error.to_string();
        assert!(message.contains("not found"), "{message}");
        assert!(message.contains("closest match at line 2"), "{message}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn rejects_empty_oversized_and_missing_file_edits() {
        let _guard = ENV_LOCK.lock().await;
        let dir = temp_workspace("limits");
        std::fs::write(dir.join("f.txt"), "a\n").unwrap();
        // SAFETY: test-only env mutation; the test holds ENV_LOCK for its whole duration, so no other env-mutating test runs concurrently.
        unsafe { std::env::set_var("REINSMAN_WORKSPACE", &dir) };

        let error = edit(&ToolContext::new(), "f.txt".into(), vec![])
            .await
            .unwrap_err();
        assert!(error.to_string().contains("at least 1"), "{error}");

        let many: Vec<Edit> = (0..=MAX_EDITS)
            .map(|n| change(&format!("missing{n}"), "x"))
            .collect();
        let error = edit(&ToolContext::new(), "f.txt".into(), many)
            .await
            .unwrap_err();
        assert!(error.to_string().contains("at most 20"), "{error}");

        // A no-op replacement is skipped rather than counted as applied.
        let result = edit(
            &ToolContext::new(),
            "f.txt".into(),
            vec![change("a\n", "a\n")],
        )
        .await
        .unwrap();
        assert_eq!(result["edits_applied"], 0);

        // `edit` only changes existing files; creating one is `write`'s job.
        let error = edit(
            &ToolContext::new(),
            "ghost.txt".into(),
            vec![change("a", "b")],
        )
        .await
        .unwrap_err();
        let message = error.to_string();
        assert!(message.contains("does not exist"), "{message}");
        assert!(message.contains("write tool"), "{message}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
