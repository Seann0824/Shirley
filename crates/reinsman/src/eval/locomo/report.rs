//! Run report (`report.json`), the official-shaped prediction file, and the per-case regression gate.
//!
//! No aggregate score is computed: the run report is the list of cases, each carrying the LLM
//! judge's verdict (`review`). The gate diffs those verdicts against a baseline case by case.

use std::path::Path;

use serde::{Deserialize, Serialize};

use super::QaItem;

/// Everything one run produces, persisted as `report.json` (the thing a baseline is diffed from).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Report {
    pub schema: u32,
    pub generated_at: String,
    pub dataset: DatasetMeta,
    pub harness: HarnessMeta,
    pub memory: MemoryMeta,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gate: Option<GateBlock>,
    pub items: Vec<ItemResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatasetMeta {
    pub path: String,
    pub bytes: u64,
    pub sample_id: String,
    pub days_total: usize,
    pub qa_total: usize,
}

/// What the harness itself was: the knobs that must stay fixed for two runs to be comparable.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HarnessMeta {
    pub model: String,
    pub protocol: String,
    pub base_url: String,
    pub curator_model: String,
    /// The model the LLM judge ran on (`Agent::complete`, temperature 0); empty when not judged.
    #[serde(default)]
    pub judge_model: String,
    pub temperature: Option<f64>,
    pub max_output_tokens: Option<u64>,
    pub thinking: bool,
    /// Recorded so a report can never be mistaken for a compaction run: the eval path switches
    /// compaction off twice (`compaction_instruction` + `context_window_tokens`).
    pub compaction: String,
    /// Whether memory was injected before the model answered (the eval path switched it off: the
    /// model only learns about memory through the `recall` tool).
    #[serde(default)]
    pub injection: String,
    pub embedding: bool,
    pub sessions_total: usize,
    pub sessions_curated: usize,
    pub qa_total: usize,
    pub qa_scored: usize,
    pub qa_failed: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryMeta {
    pub entries: usize,
    pub roots: Vec<String>,
    pub curator_written: usize,
    pub curator_rejected: usize,
}

/// The LLM judge's verdict on one answer.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Review {
    pub correct: bool,
    #[serde(default)]
    pub reason: String,
}

/// One answered question.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ItemResult {
    pub question: String,
    pub category: u8,
    pub prediction: String,
    pub answer: Option<String>,
    pub evidence: Vec<String>,
    pub score: Option<f64>,
    /// The LLM judge's verdict (semantic correctness), independent of the lexical `score`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review: Option<Review>,
    pub recall_accuracy: Option<f64>,
    /// `dia_id`s of the memory matched for this question (deterministic top-k) plus any entry the
    /// model pulled in itself through `recall`. Nothing is injected into the request.
    pub context: Vec<String>,
    pub recall_calls: usize,
    pub error: Option<String>,
}

/// Comparison against a baseline report, case by case: a question the judge called `CORRECT` in the
/// baseline and no longer calls `CORRECT` is a regression. No aggregate score is involved.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GateBlock {
    pub baseline: String,
    pub regressions: Vec<String>,
}

/// Compare two runs' judge verdicts case by case (matched on the question text). A case that was
/// `CORRECT` in the baseline and is not `CORRECT` now is a regression; cases either side did not
/// judge are skipped.
#[must_use]
pub fn compare(baseline_path: &Path, baseline: &[ItemResult], current: &[ItemResult]) -> GateBlock {
    let mut regressions: Vec<String> = Vec::new();
    for item in current {
        let Some(before) = baseline
            .iter()
            .find(|candidate| candidate.question == item.question)
        else {
            continue;
        };
        let Some(before_review) = before.review.as_ref() else {
            continue;
        };
        let Some(after_review) = item.review.as_ref() else {
            continue;
        };
        if before_review.correct && !after_review.correct {
            regressions.push(format!(
                "{} (CORRECT -> INCORRECT: {})",
                item.question, after_review.reason
            ));
        }
    }
    GateBlock {
        baseline: baseline_path.display().to_string(),
        regressions,
    }
}

/// Load a previous `report.json`'s case list (also validates that the file is a report).
///
/// # Errors
///
/// Returns a message when the baseline cannot be read or is not a report.
pub fn load_baseline(path: &Path) -> Result<Vec<ItemResult>, String> {
    let bytes = std::fs::read(path)
        .map_err(|error| format!("read baseline {}: {error}", path.display()))?;
    let report: Report = serde_json::from_slice(&bytes)
        .map_err(|error| format!("parse baseline {}: {error}", path.display()))?;
    Ok(report.items)
}

/// Write the predictions in the shape the official `evaluate_qa.py` output has, so the official
/// script can be pointed at it: `[{sample_id, qa: [{...question, <key>_prediction, <key>_context}]}]`.
///
/// # Errors
///
/// Returns a message when the file cannot be written.
pub fn write_out_file(
    path: &Path,
    sample_id: &str,
    model_key: &str,
    qa: &[QaItem],
    items: &[ItemResult],
) -> Result<(), String> {
    let mut rows: Vec<serde_json::Value> = Vec::with_capacity(items.len());
    for (question, item) in qa.iter().zip(items) {
        let mut object = serde_json::Map::new();
        object.insert(
            String::from("question"),
            serde_json::json!(question.question),
        );
        object.insert(String::from("answer"), serde_json::json!(item.answer));
        object.insert(String::from("evidence"), serde_json::json!(item.evidence));
        object.insert(String::from("category"), serde_json::json!(item.category));
        object.insert(
            String::from("adversarial_answer"),
            serde_json::json!(question.adversarial_answer),
        );
        object.insert(
            format!("{model_key}_prediction"),
            serde_json::json!(item.prediction),
        );
        object.insert(
            format!("{model_key}_context"),
            serde_json::json!(item.context),
        );
        object.insert(String::from("score"), serde_json::json!(item.score));
        object.insert(String::from("review"), serde_json::json!(item.review));
        rows.push(serde_json::Value::Object(object));
    }
    let document = serde_json::json!([{ "sample_id": sample_id, "qa": rows }]);
    let text = serde_json::to_string_pretty(&document)
        .map_err(|error| format!("serialize out file: {error}"))?;
    std::fs::write(path, text).map_err(|error| format!("write {}: {error}", path.display()))
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::{ItemResult, Review, compare};

    fn item(question: &str, verdict: Option<bool>) -> ItemResult {
        ItemResult {
            question: question.to_owned(),
            category: 2,
            prediction: String::from("p"),
            answer: Some(String::from("a")),
            evidence: Vec::new(),
            score: None,
            review: verdict.map(|correct| Review {
                correct,
                reason: String::from("r"),
            }),
            recall_accuracy: None,
            context: Vec::new(),
            recall_calls: 0,
            error: None,
        }
    }

    #[test]
    fn the_gate_flags_a_case_that_went_from_correct_to_incorrect() {
        let baseline = vec![item("q1", Some(true)), item("q2", Some(false))];
        let current = vec![item("q1", Some(false)), item("q2", Some(true))];
        let gate = compare(Path::new("baseline.json"), &baseline, &current);
        assert_eq!(gate.regressions.len(), 1, "{:?}", gate.regressions);
        assert!(gate.regressions[0].starts_with("q1"));
    }

    #[test]
    fn the_gate_skips_cases_either_side_did_not_judge() {
        let baseline = vec![item("q1", Some(true)), item("q2", None)];
        let current = vec![item("q1", None), item("q2", Some(false))];
        let gate = compare(Path::new("baseline.json"), &baseline, &current);
        assert!(gate.regressions.is_empty(), "{:?}", gate.regressions);
    }
}
