//! Payload elision: replace an oversized tool payload with a pointer to where the data already is.
//!
//! A `write` of a 70 KB file leaves the **whole file text** inside
//! `Assistant.tool_calls[].arguments` for every later request. In the measured session that one
//! call was 48.4% of the active context and 1.96× the retained-tail budget
//! (`reports/compaction-analysis/payload-elision-plan.html` §2). The text is already on disk, so
//! a second copy in the conversation buys nothing: what the model needs is the **path**, and it
//! can call `read` again when it actually needs the bytes.
//!
//! The rules are deliberately narrow — every case handled here is recoverable from a path alone
//! (no spill file, no new on-disk state):
//!
//! - a `write` call whose `content` argument is over the threshold becomes a pointer naming the
//!   `path` that sits in the same argument object;
//! - a `read` result whose text is over the threshold becomes a pointer carrying the exact
//!   `read(path, start_line, line_count)` arguments that produced it.
//!
//! Nothing else is touched: `tool_call.id` / `name`, roles, message order and call/result pairing
//! stay byte-identical, and a result that cannot be reproduced from a path (`bash`, `grep`) is
//! left alone. The rewrite is **idempotent**: a pointer is far below the threshold, so a second
//! pass finds nothing to do.
//!
//! Both call sites rewrite `self.messages` in place (see `agent.rs`): before every request is
//! assembled, and before a compaction builds its summary request. Compaction already rewrites the
//! message list, so paying the prefix change there is free.

use std::collections::HashMap;

use serde_json::Value;

use crate::message::{ContentPart, Message, MessageContent, ToolCall};

/// Payload size above which a tool payload is swapped for a pointer.
///
/// In the measured session the only oversized string field was a 71,101-byte `write` `content`
/// (the next largest was 0 bytes), so 400 / 800 / 1,024 / 2,000 all behave identically there;
/// 1,024 keeps ordinary outputs (a `read` excerpt, a `grep` list) untouched.
pub(crate) const ELIDE_THRESHOLD_BYTES: usize = 1024;

/// Tool calls whose `content` argument is a verbatim copy of a file the call wrote.
const WRITE_TOOLS: &[&str] = &["write"];

/// The `read` tool's own defaults, used when the replayed call omitted the parameter
/// (`crates/reinsman/src/tools/read.rs`).
const READ_DEFAULT_START_LINE: u64 = 1;
const READ_DEFAULT_LINE_COUNT: u64 = 150;

/// When a payload is large enough to replace, and by what.
#[derive(Debug, Clone, Copy)]
pub(crate) struct ElidePolicy {
    /// Payload bytes above which a string payload becomes a pointer.
    pub threshold_bytes: usize,
}

impl Default for ElidePolicy {
    fn default() -> Self {
        Self {
            threshold_bytes: ELIDE_THRESHOLD_BYTES,
        }
    }
}

/// Rewrite oversized tool payloads in `messages` into pointers to the file they came from.
///
/// In place and idempotent, so it is safe to call before every request.
pub(crate) fn elide_oversized_payloads(messages: &mut [Message], policy: ElidePolicy) {
    // Pass 1: remember how an oversized `read` result can be reproduced. `read`'s arguments are
    // tiny (a path and two numbers), so the pointer they give us is lossless.
    let mut read_origins: HashMap<String, ReadOrigin> = HashMap::new();
    for message in messages.iter() {
        if let Message::Assistant { tool_calls, .. } = message {
            for call in tool_calls {
                if let Some(origin) = read_origin(call) {
                    read_origins.insert(call.id.clone(), origin);
                }
            }
        }
    }

    // Pass 2: rewrite.
    for message in messages.iter_mut() {
        match message {
            Message::Assistant { tool_calls, .. } => {
                for call in tool_calls {
                    elide_write_content(call, policy.threshold_bytes);
                }
            }
            Message::Tool {
                tool_call_id,
                content: Some(content),
            } => {
                // An image result has no text to replace and cannot be re-read by path.
                if !content.is_text_only() {
                    continue;
                }
                let bytes = text_bytes(content);
                if bytes <= policy.threshold_bytes {
                    continue;
                }
                if let Some(origin) = read_origins.get(tool_call_id) {
                    *content = MessageContent::text(origin.pointer(bytes));
                }
            }
            _ => {}
        }
    }
}

/// How to reproduce one `read` result: the arguments that produced it.
#[derive(Debug, Clone)]
struct ReadOrigin {
    path: String,
    start_line: u64,
    line_count: u64,
}

impl ReadOrigin {
    /// The replacement text. Written as the exact `read(...)` call the model should make, so
    /// "the model guesses instead of reading" is at least not caused by a vague pointer.
    fn pointer(&self, bytes: usize) -> String {
        format!(
            "[result omitted: {bytes} bytes -- re-read with read(path=\"{}\", start_line={}, line_count={})]",
            self.path, self.start_line, self.line_count
        )
    }
}

/// `read` calls are the only tools whose result this module can point back at.
fn read_origin(call: &ToolCall) -> Option<ReadOrigin> {
    if call.name != "read" {
        return None;
    }
    let arguments: Value = serde_json::from_str(&call.arguments).ok()?;
    let path = arguments.get("path")?.as_str()?.to_owned();
    let start_line = arguments
        .get("start_line")
        .and_then(Value::as_u64)
        .unwrap_or(READ_DEFAULT_START_LINE);
    let line_count = arguments
        .get("line_count")
        .and_then(Value::as_u64)
        .unwrap_or(READ_DEFAULT_LINE_COUNT);
    Some(ReadOrigin {
        path,
        start_line,
        line_count,
    })
}

/// Replace a `write` call's oversized `content` with a pointer at its own `path`.
///
/// Only the `content` field changes: every other argument (`path`, ...) and the call's id / name
/// are kept, so the call still points at the file it wrote.
fn elide_write_content(call: &mut ToolCall, threshold: usize) {
    if !WRITE_TOOLS.contains(&call.name.as_str()) || call.arguments.len() <= threshold {
        return;
    }
    let Ok(mut arguments) = serde_json::from_str::<Value>(&call.arguments) else {
        // Not the JSON object the tool contract promises: leave it exactly as it was.
        return;
    };
    let Some(object) = arguments.as_object_mut() else {
        return;
    };
    let Some(path) = object
        .get("path")
        .and_then(Value::as_str)
        .map(str::to_owned)
    else {
        return;
    };
    let Some(bytes) = object.get("content").and_then(Value::as_str).map(str::len) else {
        return;
    };
    if bytes <= threshold {
        return;
    }
    object.insert(
        "content".to_owned(),
        Value::String(write_pointer(&path, bytes)),
    );
    let Ok(rewritten) = serde_json::to_string(&arguments) else {
        return;
    };
    call.arguments = rewritten;
}

/// The pointer that replaces a written file's text.
fn write_pointer(path: &str, bytes: usize) -> String {
    format!(
        "[content omitted: {bytes} bytes written to \"{path}\" -- re-read with read(path=\"{path}\", start_line=1, line_count={READ_DEFAULT_LINE_COUNT})]"
    )
}

/// The text bytes of a text-only content.
fn text_bytes(content: &MessageContent) -> usize {
    content
        .as_parts()
        .iter()
        .map(|part| match part {
            ContentPart::Text { text } => text.len(),
            ContentPart::Image(_) => 0,
        })
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assistant_call(id: &str, name: &str, arguments: &Value) -> Message {
        Message::Assistant {
            content: None,
            reasoning_content: None,
            reasoning_receipt: None,
            tool_calls: vec![ToolCall {
                id: id.to_owned(),
                name: name.to_owned(),
                arguments: arguments.to_string(),
            }],
        }
    }

    fn tool_result(id: &str, content: String) -> Message {
        Message::Tool {
            tool_call_id: id.to_owned(),
            content: Some(MessageContent::text(content)),
        }
    }

    fn arguments_of(message: &Message) -> Value {
        let Message::Assistant { tool_calls, .. } = message else {
            panic!("expected an assistant message");
        };
        serde_json::from_str(&tool_calls[0].arguments).expect("arguments stay valid JSON")
    }

    #[test]
    fn oversized_write_content_becomes_a_pointer_and_keeps_the_call() {
        let body = "x".repeat(4096);
        let mut messages = vec![assistant_call(
            "call-1",
            "write",
            &serde_json::json!({ "path": "reports/big.html", "content": body }),
        )];

        elide_oversized_payloads(&mut messages, ElidePolicy::default());

        let Message::Assistant { tool_calls, .. } = &messages[0] else {
            panic!("expected an assistant message");
        };
        assert_eq!(tool_calls[0].id, "call-1");
        assert_eq!(tool_calls[0].name, "write");
        let arguments = arguments_of(&messages[0]);
        assert_eq!(arguments["path"], "reports/big.html");
        let content = arguments["content"]
            .as_str()
            .expect("content stays a string");
        assert!(content.contains("omitted"), "{content}");
        assert!(content.contains("reports/big.html"), "{content}");
        assert!(content.len() < ELIDE_THRESHOLD_BYTES, "{}", content.len());
    }

    #[test]
    fn small_payloads_are_kept_and_a_second_pass_changes_nothing() {
        let body = "y".repeat(512);
        let mut messages = vec![
            assistant_call(
                "call-1",
                "write",
                &serde_json::json!({ "path": "a.txt", "content": body }),
            ),
            tool_result("call-1", "ok".to_owned()),
            assistant_call("call-2", "bash", &serde_json::json!({ "command": "ls" })),
            // A big result with no path to point at stays as it is (no spill, P1).
            tool_result("call-2", "z".repeat(8192)),
        ];
        let before = messages.clone();

        elide_oversized_payloads(&mut messages, ElidePolicy::default());
        assert_eq!(
            serde_json::to_string(&messages).unwrap(),
            serde_json::to_string(&before).unwrap()
        );

        // Idempotence, on a message that was elided.
        let mut elided = vec![assistant_call(
            "call-3",
            "write",
            &serde_json::json!({ "path": "b.txt", "content": "q".repeat(4096) }),
        )];
        elide_oversized_payloads(&mut elided, ElidePolicy::default());
        let once = serde_json::to_string(&elided).unwrap();
        elide_oversized_payloads(&mut elided, ElidePolicy::default());
        assert_eq!(serde_json::to_string(&elided).unwrap(), once);
    }

    #[test]
    fn oversized_read_results_point_at_the_arguments_that_produced_them() {
        let mut messages = vec![
            assistant_call(
                "call-1",
                "read",
                &serde_json::json!({ "path": "src/lib.rs", "start_line": 120, "line_count": 80 }),
            ),
            tool_result("call-1", "line numbered excerpt\n".repeat(400)),
            // A big result whose call is not in this window cannot be reproduced: keep it.
            tool_result("call-gone", "left alone\n".repeat(400)),
        ];

        elide_oversized_payloads(&mut messages, ElidePolicy::default());

        let Message::Tool { content, .. } = &messages[1] else {
            panic!("expected a tool message");
        };
        let text = content.as_ref().expect("content").as_text();
        assert!(text.contains("src/lib.rs"), "{text}");
        assert!(text.contains("start_line=120"), "{text}");
        assert!(text.contains("line_count=80"), "{text}");
        assert!(text.len() < ELIDE_THRESHOLD_BYTES, "{}", text.len());
        let Message::Tool { content, .. } = &messages[2] else {
            panic!("expected a tool message");
        };
        assert!(content.as_ref().expect("content").as_text().len() > ELIDE_THRESHOLD_BYTES);
    }

    #[test]
    fn read_defaults_are_used_when_the_call_omitted_them() {
        let mut messages = vec![
            assistant_call("call-1", "read", &serde_json::json!({ "path": "a.md" })),
            tool_result("call-1", "line\n".repeat(1000)),
        ];

        elide_oversized_payloads(&mut messages, ElidePolicy::default());

        let Message::Tool { content, .. } = &messages[1] else {
            panic!("expected a tool message");
        };
        let text = content.as_ref().expect("content").as_text();
        assert!(text.contains("start_line=1,"), "{text}");
        assert!(text.contains("line_count=150"), "{text}");
    }

    #[test]
    fn call_and_result_pairing_is_never_broken() {
        let mut messages = vec![
            Message::User {
                content: "write the report".into(),
            },
            assistant_call(
                "call-1",
                "write",
                &serde_json::json!({ "path": "reports/big.html", "content": "k".repeat(3000) }),
            ),
            tool_result("call-1", "{\"path\":\"reports/big.html\"}".to_owned()),
        ];

        elide_oversized_payloads(&mut messages, ElidePolicy::default());

        assert_eq!(messages.len(), 3, "no message is added or dropped");
        let ids: Vec<&str> = messages
            .iter()
            .filter_map(|message| match message {
                Message::Assistant { tool_calls, .. } => Some(tool_calls[0].id.as_str()),
                Message::Tool { tool_call_id, .. } => Some(tool_call_id.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(ids, ["call-1", "call-1"]);
    }

    #[test]
    fn malformed_arguments_are_left_alone() {
        let mut messages = vec![Message::Assistant {
            content: None,
            reasoning_content: None,
            reasoning_receipt: None,
            tool_calls: vec![ToolCall {
                id: "call-1".into(),
                name: "write".into(),
                arguments: "not json at all".to_owned(),
            }],
        }];
        let before = serde_json::to_string(&messages).unwrap();

        elide_oversized_payloads(&mut messages, ElidePolicy::default());

        assert_eq!(serde_json::to_string(&messages).unwrap(), before);
    }
}
