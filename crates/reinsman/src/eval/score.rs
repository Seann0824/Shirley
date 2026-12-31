//! Port of the official LoCoMo scoring (`task_eval/evaluation.py`), F1 path only.
//!
//! The official `evaluate_qa.py` also computes BERTScore and ROUGE-L; both need a transformer /
//! `rouge` package and are not used for the paper's headline numbers. What is ported here is
//! exactly the code path `eval_question_answering(qas, eval_key='prediction', metric='f1')` walks:
//! [`normalize_answer`] → [`crate::eval::porter`] → bag-of-words F1 per category, with category 1
//! splitting into sub-answers and category 5 being an abstention check.
//!
//! Two deliberate deviations from the Python, both because Python would crash on the data:
//! - category 5 never reads `answer` (444 of 1986 LoCoMo QA items have no `answer` field at all,
//!   and the official code reads `line['answer']` unconditionally *before* branching on category —
//!   so the published script cannot have been run on those rows unmodified);
//! - a missing `answer` for categories 1-4 is an error here (the official script would raise
//!   `KeyError`); the eval driver reports it instead of scoring 0.

use std::sync::LazyLock;

use regex::Regex;

use crate::eval::porter;

/// `normalize_answer`: drop commas, lowercase, drop ASCII punctuation, blank out the articles
/// (`a|an|the|and` — yes, `and` is in the official list), collapse whitespace.
pub fn normalize_answer(text: &str) -> String {
    static ARTICLES: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\b(a|an|the|and)\b").expect("the article pattern is a valid regex")
    });
    let text = text.replace(',', "").to_lowercase();
    let no_punc: String = text.chars().filter(|c| !c.is_ascii_punctuation()).collect();
    let no_articles = ARTICLES.replace_all(&no_punc, " ");
    no_articles.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn stemmed_tokens(text: &str) -> Vec<String> {
    normalize_answer(text)
        .split_whitespace()
        .map(porter::stem)
        .collect()
}

/// Multiset intersection size, i.e. `sum((Counter(a) & Counter(b)).values())`.
fn common_count(a: &[String], b: &[String]) -> usize {
    let mut left = a.to_vec();
    let mut right = b.to_vec();
    left.sort_unstable();
    right.sort_unstable();
    let (mut i, mut j, mut common) = (0, 0, 0);
    while i < left.len() && j < right.len() {
        match left[i].cmp(&right[j]) {
            std::cmp::Ordering::Equal => {
                common += 1;
                i += 1;
                j += 1;
            }
            std::cmp::Ordering::Less => i += 1,
            std::cmp::Ordering::Greater => j += 1,
        }
    }
    common
}

/// `f1_score(prediction, ground_truth)`: bag-of-words F1 over stemmed tokens.
pub fn f1_score(prediction: &str, ground_truth: &str) -> f64 {
    let pred = stemmed_tokens(prediction);
    let gold = stemmed_tokens(ground_truth);
    let num_same = common_count(&pred, &gold);
    if num_same == 0 || pred.is_empty() || gold.is_empty() {
        return 0.0;
    }
    let precision = num_same as f64 / pred.len() as f64;
    let recall = num_same as f64 / gold.len() as f64;
    2.0 * precision * recall / (precision + recall)
}

/// `f1(prediction, ground_truth)`: split both sides on commas into sub-answers, take the best
/// sub-answer per ground-truth piece, average (numpy `mean` semantics).
pub fn f1(prediction: &str, ground_truth: &str) -> f64 {
    let predictions: Vec<&str> = prediction.split(',').map(str::trim).collect();
    let ground_truths: Vec<&str> = ground_truth.split(',').map(str::trim).collect();
    if ground_truths.is_empty() {
        return 0.0;
    }
    let total: f64 = ground_truths
        .iter()
        .map(|gold| {
            predictions
                .iter()
                .map(|pred| f1_score(pred, gold))
                .fold(0.0_f64, f64::max)
        })
        .sum();
    total / ground_truths.len() as f64
}

/// One QA item's score under the official category branches.
///
/// `category` 5 is the adversarial/abstention branch and ignores `answer` entirely.
///
/// # Errors
///
/// Returns the offending category / missing answer as text (the driver counts these as failures
/// rather than silently scoring 0).
pub fn score_item(category: u8, prediction: &str, answer: Option<&str>) -> Result<f64, String> {
    if category == 5 {
        let lowered = prediction.to_lowercase();
        let abstained =
            lowered.contains("no information available") || lowered.contains("not mentioned");
        return Ok(if abstained { 1.0 } else { 0.0 });
    }
    let answer = answer.ok_or_else(|| format!("category {category} item has no `answer` field"))?;
    match category {
        2..=4 => {
            let answer = if category == 3 {
                answer.split(';').next().unwrap_or(answer).trim()
            } else {
                answer
            };
            Ok(f1_score(prediction, answer))
        }
        1 => Ok(f1(prediction, answer)),
        other => Err(format!("unsupported LoCoMo category {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::{f1, f1_score, normalize_answer, score_item};

    #[test]
    fn normalize_answer_matches_the_python() {
        // python: normalize_answer("The cat, and the dog!") -> "cat dog"
        assert_eq!(normalize_answer("The cat, and the dog!"), "cat dog");
        assert_eq!(normalize_answer("An Apple-a-day"), "appleaday");
        assert_eq!(normalize_answer("  "), "");
    }

    #[test]
    fn f1_score_is_bag_of_words() {
        // exact match
        assert!((f1_score("7 May 2023", "7 May 2023") - 1.0).abs() < 1e-12);
        // partial: "may 2023" vs "7 may 2023" -> precision 1, recall 2/3
        let expected = 2.0 * 1.0 * (2.0 / 3.0) / (1.0 + 2.0 / 3.0);
        assert!((f1_score("may 2023", "7 may 2023") - expected).abs() < 1e-12);
        // no overlap
        assert!((f1_score("painting", "pottery")).abs() < 1e-12);
        // stems count as the same token
        assert!((f1_score("running", "runs") - 1.0).abs() < 1e-12);
    }

    #[test]
    fn f1_splits_sub_answers_on_commas() {
        // prediction has one of the two ground-truth pieces -> mean(1, 0) = 0.5
        let score = f1("pottery", "pottery, painting");
        assert!((score - 0.5).abs() < 1e-12, "score={score}");
    }

    #[test]
    fn category_five_is_an_abstention_check() {
        assert!((score_item(5, "Not mentioned in the memory.", None).unwrap() - 1.0).abs() < 1e-12);
        assert!((score_item(5, "No information available", None).unwrap() - 1.0).abs() < 1e-12);
        assert!((score_item(5, "self-care is important", None).unwrap()).abs() < 1e-12);
    }

    #[test]
    fn category_three_keeps_the_first_sub_answer() {
        let with_semicolon = score_item(3, "pottery", Some("pottery; painting")).unwrap();
        let plain = score_item(3, "pottery", Some("pottery")).unwrap();
        assert!((with_semicolon - plain).abs() < 1e-12);
    }

    #[test]
    fn missing_answer_is_an_error_not_a_zero() {
        assert!(score_item(2, "x", None).is_err());
        assert!(score_item(9, "x", Some("y")).is_err());
    }
}
