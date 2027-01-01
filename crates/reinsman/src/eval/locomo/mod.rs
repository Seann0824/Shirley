//! LoCoMo (`data/locomo10.json`) loading and materialization into the shapes Shirley already writes.
//!
//! A LoCoMo sample is a multi-day conversation between two speakers plus a QA list. We materialize
//! **one day per session**: the day's transcript becomes a session jsonl (the same format the product
//! writes, so the desktop can open it and the curator's evidence check can resolve it), and the date
//! is carried inside the transcript text because a session jsonl has no timestamp field.

pub mod report;
pub mod run;

pub use run::{Outcome, RunOptions, run};

use std::collections::HashMap;
use std::path::Path;

use reinsman_sdk::{Message, MessageContent};
use serde_json::Value;

/// One LoCoMo sample.
#[derive(Debug, Clone)]
pub struct Sample {
    pub sample_id: String,
    pub speaker_a: String,
    pub speaker_b: String,
    pub days: Vec<Day>,
    pub qa: Vec<QaItem>,
}

/// One day of the conversation (`session_<number>` in the dataset).
#[derive(Debug, Clone)]
pub struct Day {
    pub number: u32,
    /// The verbatim `session_<number>_date_time`, e.g. `1:56 pm on 8 May, 2023`.
    pub date_time: String,
    /// `YYYY-MM-DD` parsed out of [`Self::date_time`], when it parses.
    pub iso_date: Option<String>,
    pub turns: Vec<Turn>,
}

/// One utterance.
#[derive(Debug, Clone)]
pub struct Turn {
    pub speaker: String,
    /// LoCoMo's own id (`D1:3`); it is what `evidence` refers to.
    pub dia_id: String,
    pub text: String,
}

/// One question of the QA list.
#[derive(Debug, Clone)]
pub struct QaItem {
    pub question: String,
    /// Missing for nearly all category-5 items and occasionally a number in the dataset, so it stays
    /// optional and pre-stringified.
    pub answer: Option<String>,
    pub evidence: Vec<String>,
    pub category: u8,
    pub adversarial_answer: Option<String>,
}

/// The session file stem for a day: `session_01`. Used for the jsonl name, the `.title` sidecar and
/// the curator's `session_ref` (`session_01.jsonl`).
#[must_use]
pub fn session_name(number: u32) -> String {
    format!("session_{number:02}")
}

/// Load one sample by id from the dataset file.
///
/// # Errors
///
/// Returns a message when the file cannot be read, is not a JSON array, or holds no such sample.
pub fn load(dataset: &Path, sample_id: &str) -> Result<Sample, String> {
    let bytes =
        std::fs::read(dataset).map_err(|error| format!("read {}: {error}", dataset.display()))?;
    let value: Value =
        serde_json::from_slice(&bytes).map_err(|error| format!("parse dataset: {error}"))?;
    let samples = value
        .as_array()
        .ok_or_else(|| String::from("the dataset is not a JSON array"))?;
    let entry = samples
        .iter()
        .find(|sample| sample.get("sample_id").and_then(Value::as_str) == Some(sample_id))
        .ok_or_else(|| format!("sample `{sample_id}` is not in {}", dataset.display()))?;
    parse_sample(entry)
}

fn parse_sample(value: &Value) -> Result<Sample, String> {
    let sample_id = string_field(value, "sample_id")
        .ok_or_else(|| String::from("sample has no `sample_id`"))?;
    let conversation = value
        .get("conversation")
        .and_then(Value::as_object)
        .ok_or_else(|| format!("sample `{sample_id}` has no `conversation` object"))?;
    let speaker_a = string_field(&Value::Object(conversation.clone()), "speaker_a")
        .ok_or_else(|| format!("sample `{sample_id}` has no `speaker_a`"))?;
    let speaker_b = string_field(&Value::Object(conversation.clone()), "speaker_b")
        .ok_or_else(|| format!("sample `{sample_id}` has no `speaker_b`"))?;

    let mut days: Vec<Day> = Vec::new();
    for (key, turns) in conversation {
        let Some(number) = key
            .strip_prefix("session_")
            .and_then(|rest| rest.parse::<u32>().ok())
        else {
            continue;
        };
        let Some(turns) = turns.as_array() else {
            continue;
        };
        let date_time = string_field(
            &Value::Object(conversation.clone()),
            &format!("session_{number}_date_time"),
        )
        .unwrap_or_default();
        let iso_date = parse_iso_date(&date_time);
        let mut parsed = Vec::with_capacity(turns.len());
        for (index, turn) in turns.iter().enumerate() {
            parsed.push(parse_turn(turn, number, index));
        }
        days.push(Day {
            number,
            date_time,
            iso_date,
            turns: parsed,
        });
    }
    days.sort_by_key(|day| day.number);

    let qa = value
        .get("qa")
        .and_then(Value::as_array)
        .map(|items| items.iter().map(parse_qa).collect())
        .unwrap_or_default();

    Ok(Sample {
        sample_id,
        speaker_a,
        speaker_b,
        days,
        qa,
    })
}

fn parse_turn(value: &Value, day: u32, index: usize) -> Turn {
    let speaker = string_field(value, "speaker").unwrap_or_default();
    let dia_id = string_field(value, "dia_id").unwrap_or_else(|| format!("D{day}:{}", index + 1));
    let text = string_field(value, "text").unwrap_or_default();
    // The dataset ships no images (`docs`/README: multimodal only carries `img_url` + caption). The
    // official text harnesses keep the caption inline, so keep it too rather than dropping content.
    let text = match string_field(value, "blip_caption") {
        Some(caption) if !caption.trim().is_empty() => {
            format!("{text} [shared image: {}]", caption.trim())
        }
        _ => text,
    };
    Turn {
        speaker,
        dia_id,
        text,
    }
}

fn parse_qa(value: &Value) -> QaItem {
    let answer = match value.get("answer") {
        Some(Value::String(text)) => Some(text.clone()),
        Some(Value::Null) | None => None,
        Some(other) => Some(other.to_string()),
    };
    let evidence = value
        .get("evidence")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    let adversarial_answer = value
        .get("adversarial_answer")
        .and_then(Value::as_str)
        .map(str::to_owned);
    QaItem {
        question: string_field(value, "question").unwrap_or_default(),
        answer,
        evidence,
        category: value
            .get("category")
            .and_then(Value::as_u64)
            .and_then(|category| u8::try_from(category).ok())
            .unwrap_or(0),
        adversarial_answer,
    }
}

fn string_field(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_owned)
}

/// `1:56 pm on 8 May, 2023` -> `2023-05-08`.
fn parse_iso_date(date_time: &str) -> Option<String> {
    const MONTHS: [&str; 12] = [
        "january",
        "february",
        "march",
        "april",
        "may",
        "june",
        "july",
        "august",
        "september",
        "october",
        "november",
        "december",
    ];
    let (_, rest) = date_time
        .split_once(" on ")
        .or_else(|| date_time.split_once(' '))?;
    let cleaned = rest.replace(',', " ");
    let mut parts = cleaned.split_whitespace();
    let day: u32 = parts.next()?.parse().ok()?;
    let month_name = parts.next()?.to_ascii_lowercase();
    let month = MONTHS.iter().position(|name| *name == month_name)? + 1;
    let year: i32 = parts.next()?.parse().ok()?;
    Some(format!("{year:04}-{month:02}-{day:02}"))
}

/// The day header: the date and the two speakers, stated at the start of the day's transcript (the
/// official harness also states the date up front). Without it the curator cannot fill
/// `created_at` / `valid_from` correctly, and LoCoMo gold answers depend on absolute dates.
#[must_use]
pub fn day_header(sample: &Sample, day: &Day) -> String {
    let date = match &day.iso_date {
        Some(iso) => format!("{iso} ({}),", day.date_time),
        None => day.date_time.clone(),
    };
    format!(
        "[Day {} | {date}] Conversation between {} and {}.",
        day.number, sample.speaker_a, sample.speaker_b
    )
}

/// One day of LoCoMo as the `Vec<Message>` written into that day's session jsonl.
///
/// Each turn keeps its `dia_id` and speaker name inside the text: the curator renders messages only
/// as `## User` / `## Assistant`, and `dia_id` is what QA `evidence` and `recall_acc` refer to. The
/// first speaker's turns become `User`, the second speaker's `Assistant` -- an arbitrary but stable
/// role mapping.
#[must_use]
pub fn day_messages(sample: &Sample, day: &Day) -> Vec<Message> {
    let mut messages = Vec::with_capacity(day.turns.len() + 1);
    messages.push(Message::User {
        content: MessageContent::text(day_header(sample, day)),
    });
    for turn in &day.turns {
        let text = format!("[{}] {}: {}", turn.dia_id, turn.speaker, turn.text);
        if turn.speaker == sample.speaker_a {
            messages.push(Message::User {
                content: MessageContent::text(text),
            });
        } else {
            messages.push(Message::Assistant {
                content: Some(text),
                reasoning_receipt: None,
                reasoning_content: None,
                tool_calls: Vec::new(),
            });
        }
    }
    messages
}

/// Maps a memory entry's `source` (`session_01.jsonl#turn:3`) back to LoCoMo's `dia_id` (`D1:3`), so a
/// prediction can carry a `prediction_context` list the official `recall_acc` understands.
#[derive(Debug, Default)]
pub struct TurnMap {
    by_turn: HashMap<(String, usize), String>,
}

impl TurnMap {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Register one day's turns. Turn indexes are 1-based, matching `#turn:N`.
    pub fn add(&mut self, session: &str, day: &Day) {
        for (index, turn) in day.turns.iter().enumerate() {
            self.by_turn
                .insert((session.to_owned(), index + 1), turn.dia_id.clone());
        }
    }

    /// `session_01.jsonl#turn:3` -> `D1:3`.
    #[must_use]
    pub fn dia_id_for_source(&self, source: &str) -> Option<&str> {
        let (file, rest) = source.split_once('#')?;
        let turn: usize = rest.strip_prefix("turn:")?.parse().ok()?;
        let stem = file.strip_suffix(".jsonl").unwrap_or(file);
        self.by_turn
            .get(&(stem.to_owned(), turn))
            .map(String::as_str)
    }
}
