//! The LoCoMo driver: ingest each day as a session, curate its memory, then answer the QA list
//! through the memory harness.

use std::path::PathBuf;
use std::sync::Arc;

use futures::StreamExt as _;
use reinsman_sdk::{Agent, AgentEvent, Message, ModelConfig, ToolManager};

use super::report::{self, ItemResult, Report};
use crate::bootstrap::{AgentFactory, AssemblyRoots};
use crate::domain::session::{JsonlSessionStore, SessionStore as _};
use crate::eval::locomo as locomo_data;
use crate::eval::score;
use crate::infra::prompt_template::render;
use crate::memory::{MemoryRuntime, MemoryStore};
use crate::tools::RecallTool;

/// The eval-side QA prompt. Kept in `prompts/` so wording changes stay eval-side.
const QA_PROMPT: &str = include_str!("../../../prompts/eval_qa.md");
/// Category 5 (abstention): the same prompt with the "no information" escape hatch.
const QA_PROMPT_ABSTAIN: &str = include_str!("../../../prompts/eval_qa_abstain.md");
/// The eval-side LLM-as-judge prompt: it grades the answer's *meaning*, not its wording, which is
/// what the official lexical F1 cannot do.
const JUDGE_PROMPT: &str = include_str!("../../../prompts/eval_judge.md");
const CATEGORY_ABSTAIN: u8 = 5;
/// What the judge is told the gold answer is when the dataset has none (category 5).
const ABSTAIN_GOLD: &str = "No information available";
/// The deterministic recall top-k measured for `recall_accuracy` (the product's `MAX_RELEVANT`).
const RECALL_TOP_K: usize = 3;

#[derive(Debug, Clone)]
pub struct RunOptions {
    pub dataset: PathBuf,
    pub sample_id: String,
    pub out_dir: PathBuf,
    /// Where `config.toml` is read from (the user's real `~/.reinsman` by default).
    pub config_root: PathBuf,
    pub max_sessions: Option<usize>,
    pub max_qa: Option<usize>,
    pub baseline: Option<PathBuf>,
    pub reset: bool,
}

#[derive(Debug)]
pub struct Outcome {
    pub report: Report,
    pub report_path: PathBuf,
    pub out_file: PathBuf,
}

/// Run one LoCoMo sample end to end.
///
/// # Errors
///
/// Returns a message when the dataset, the factory, the curator or the QA loop fails.
pub async fn run(options: &RunOptions) -> Result<Outcome, String> {
    let sample = locomo_data::load(&options.dataset, &options.sample_id)?;
    let run_dir = options.out_dir.join(&sample.sample_id);
    if options.reset && run_dir.exists() {
        std::fs::remove_dir_all(&run_dir)
            .map_err(|error| format!("reset {}: {error}", run_dir.display()))?;
    }
    let data_root = run_dir.join("store");
    let workspace = run_dir.join("workspace");
    std::fs::create_dir_all(&workspace)
        .map_err(|error| format!("create {}: {error}", workspace.display()))?;

    // The real factory, with all *state* confined to the scratch data root. `config_root` stays the
    // user's, because model credentials live there and they are not what the eval varies.
    let factory = Arc::new(
        AgentFactory::assemble_in(
            workspace.clone(),
            Vec::new(),
            AssemblyRoots {
                data_root: data_root.clone(),
                config_root: options.config_root.clone(),
            },
        )
        .map_err(|error| format!("assemble factory: {error}"))?,
    );
    if factory.needs_login {
        return Err(format!(
            "no model service configured (looked at {}); run /login in the app or write that file",
            options.config_root.join("config.toml").display()
        ));
    }

    let sessions_dir = factory
        .session_catalog
        .storage_dir()
        .ok_or_else(|| String::from("the session catalog has no storage directory"))?;
    let base_model = factory
        .default_model_config()
        .map_err(|error| format!("model config: {error}"))?;

    // Curating on top of an existing memory root would silently double every entry, so refuse and
    // make the caller decide (`--reset`).
    let store = factory.memory_store();
    let existing = store.list_entries().map_or(0, |entries| entries.len());
    if existing > 0 {
        return Err(format!(
            "{} already holds {existing} memory entries; pass --reset to start from scratch",
            data_root.display()
        ));
    }

    let day_limit = options
        .max_sessions
        .unwrap_or(sample.days.len())
        .min(sample.days.len());
    let mut turn_map = locomo_data::TurnMap::new();
    for day in &sample.days[..day_limit] {
        turn_map.add(&locomo_data::session_name(day.number), day);
    }

    let ingestion = ingest(&factory, &sample, &sessions_dir, &base_model, day_limit).await?;
    let sessions_curated = ingestion.curated;

    let runtime = factory.memory_runtime();
    let qa_config = qa_model_config(&base_model);
    let model_key = sanitize_key(&qa_config.model);
    let judge_config = judge_model_config(&base_model);
    let judge = build_judge(&judge_config)?;

    let take = options
        .max_qa
        .unwrap_or(sample.qa.len())
        .min(sample.qa.len());
    let qa_items = &sample.qa[..take];
    let mut items: Vec<ItemResult> = Vec::with_capacity(qa_items.len());
    for (index, item) in qa_items.iter().enumerate() {
        let result = answer_one(&runtime, &store, &judge, &qa_config, item, &turn_map).await;
        match result {
            Ok(item_result) => items.push(item_result),
            Err(error) => {
                eprintln!("[qa {}/{}] error: {error}", index + 1, qa_items.len());
                items.push(ItemResult {
                    question: item.question.clone(),
                    category: item.category,
                    prediction: String::new(),
                    answer: item.answer.clone(),
                    evidence: item.evidence.clone(),
                    score: None,
                    review: None,
                    recall_accuracy: None,
                    context: Vec::new(),
                    recall_calls: 0,
                    error: Some(error),
                });
            }
        }
        if (index + 1) % 20 == 0 || index + 1 == qa_items.len() {
            eprintln!("[qa] {}/{} answered", index + 1, qa_items.len());
        }
    }

    let gate = match &options.baseline {
        Some(path) => {
            let baseline = report::load_baseline(path)?;
            Some(report::compare(path, &baseline, &items))
        }
        None => None,
    };

    let entries = store.list_entries().map_or(0, |entries| entries.len());
    let report = Report {
        schema: 1,
        generated_at: chrono::Local::now().format("%Y-%m-%dT%H:%M:%S").to_string(),
        dataset: report::DatasetMeta {
            path: options.dataset.display().to_string(),
            bytes: std::fs::metadata(&options.dataset).map_or(0, |meta| meta.len()),
            sample_id: sample.sample_id.clone(),
            days_total: sample.days.len(),
            qa_total: sample.qa.len(),
        },
        harness: report::HarnessMeta {
            model: qa_config.model.clone(),
            protocol: format!("{:?}", qa_config.protocol),
            base_url: qa_config.base_url.clone(),
            curator_model: factory.curator_model_name(&base_model),
            judge_model: judge_config.model.clone(),
            temperature: qa_config.temperature,
            max_output_tokens: qa_config.max_output_tokens.map(u64::from),
            thinking: qa_config.thinking,
            compaction: String::from(
                "off (compaction_instruction=None, context_window_tokens=None)",
            ),
            injection: String::from("off (context_provider unset; recall tool only)"),
            embedding: factory.has_embedder(),
            sessions_total: sample.days.len(),
            sessions_curated,
            qa_total: sample.qa.len(),
            qa_scored: items.iter().filter(|item| item.score.is_some()).count(),
            qa_failed: items.iter().filter(|item| item.error.is_some()).count(),
        },
        memory: report::MemoryMeta {
            entries,
            roots: factory
                .memory_store()
                .roots()
                .iter()
                .map(|root| root.display().to_string())
                .collect(),
            curator_written: ingestion.written,
            curator_rejected: ingestion.rejected,
        },
        gate,
        items: items.clone(),
    };

    let report_path = run_dir.join("report.json");
    let text = serde_json::to_string_pretty(&report)
        .map_err(|error| format!("serialize report: {error}"))?;
    std::fs::write(&report_path, text)
        .map_err(|error| format!("write {}: {error}", report_path.display()))?;

    let out_file = run_dir.join(format!("{model_key}_outputs.json"));
    report::write_out_file(&out_file, &sample.sample_id, &model_key, qa_items, &items)?;

    Ok(Outcome {
        report,
        report_path,
        out_file,
    })
}

/// What the ingestion pass produced.
struct Ingestion {
    curated: usize,
    written: usize,
    rejected: usize,
}

/// Write every day as a session jsonl and curate it.
async fn ingest(
    factory: &Arc<AgentFactory>,
    sample: &locomo_data::Sample,
    sessions_dir: &std::path::Path,
    base_model: &ModelConfig,
    day_limit: usize,
) -> Result<Ingestion, String> {
    std::fs::create_dir_all(sessions_dir)
        .map_err(|error| format!("create {}: {error}", sessions_dir.display()))?;
    let mut curated = 0usize;
    let mut written = 0usize;
    let mut rejected = 0usize;

    for day in &sample.days[..day_limit] {
        let name = locomo_data::session_name(day.number);
        let messages = locomo_data::day_messages(sample, day);
        let path = sessions_dir.join(format!("{name}.jsonl"));
        let session_store = JsonlSessionStore::open(&path)
            .map_err(|error| format!("open {}: {error}", path.display()))?;
        for message in &messages {
            session_store
                .append(message)
                .map_err(|error| format!("append {}: {error}", path.display()))?;
        }
        // The date as the session title: it is what a human sees in the session list, and the same
        // date is already stated in the transcript header (the curator reads that one).
        let _ = std::fs::write(
            sessions_dir.join(format!("{name}.title")),
            format!("Day {} - {}", day.number, day.date_time),
        );

        let outcome = factory
            .curate(&messages, &format!("{name}.jsonl"), base_model)
            .await
            .map_err(|error| format!("curate day {}: {error}", day.number))?;
        eprintln!(
            "[curate] {name} ({}) -> {} entries written, {} rejected",
            day.date_time,
            outcome.written.len(),
            outcome.rejected.len()
        );
        written += outcome.written.len();
        rejected += outcome.rejected.len();
        curated += 1;
    }
    Ok(Ingestion {
        curated,
        written,
        rejected,
    })
}

/// Answer one question through the minimal memory harness.
///
/// The path is deliberately the *product* path with everything else taken out: the same
/// `MemoryRuntime` the product drives (`set_query` + `prefetch_query_vector`) and the same `recall`
/// tool -- and **no** memory injection (`context_provider` unset, so the model only learns about
/// memory through the tool), **no** system prompt, **no** other tool, and **no** compaction
/// (`compaction_instruction` absent, `context_window_tokens` absent, so
/// `should_schedule_compaction` can never fire).
async fn answer_one(
    runtime: &Arc<MemoryRuntime>,
    store: &MemoryStore,
    judge: &Agent,
    config: &ModelConfig,
    item: &locomo_data::QaItem,
    turn_map: &locomo_data::TurnMap,
) -> Result<ItemResult, String> {
    let template = if item.category == CATEGORY_ABSTAIN {
        QA_PROMPT_ABSTAIN
    } else {
        QA_PROMPT
    };
    let prompt = render(template, &[("question", item.question.as_str())]);

    // Exactly what the product driver does before each round.
    runtime.set_query(item.question.clone());
    let _ = runtime.prefetch_query_vector().await;

    let mut tool_manager = ToolManager::new();
    tool_manager
        .register(RecallTool::new(Arc::clone(runtime)))
        .map_err(|error| format!("register recall: {error}"))?;

    let mut agent = Agent::builder()
        .model_config(config.clone())
        .tools(tool_manager)
        .build()
        .map_err(|error| format!("build agent: {error}"))?;

    let mut deltas = String::new();
    let mut final_text: Option<String> = None;
    let mut recall_calls = 0usize;
    let mut recall_outputs: Vec<String> = Vec::new();

    let mut stream = agent.run_stream(&prompt);
    while let Some(event) = stream.next().await {
        match event {
            Ok(AgentEvent::ContentDelta(delta)) => deltas.push_str(&delta),
            Ok(AgentEvent::ToolStarted { name, .. }) => {
                if name == "recall" {
                    recall_calls += 1;
                }
            }
            Ok(AgentEvent::ToolFinished { name, output, .. }) => {
                if name == "recall" {
                    recall_outputs.push(output);
                }
            }
            Ok(AgentEvent::Finished(result)) => {
                final_text = result
                    .messages
                    .iter()
                    .rev()
                    .find_map(|message| match message {
                        Message::Assistant {
                            content: Some(content),
                            ..
                        } if !content.trim().is_empty() => Some(content.clone()),
                        _ => None,
                    });
            }
            Ok(_) => {}
            Err(error) => return Err(format!("model call: {error}")),
        }
    }

    let prediction = final_text.unwrap_or(deltas).trim().to_owned();

    let score_value = match score::score_item(item.category, &prediction, item.answer.as_deref()) {
        Ok(value) => Some(value),
        Err(error) => return Err(format!("score: {error}")),
    };

    let review = judge_answer(judge, item, &prediction).await;

    // Mapped back to `dia_id`s: the deterministic retrieval top-k for this question, plus any entry
    // the model pulled in itself through `recall` (its rendered hits start with `## <entry id>`).
    // Nothing is injected into the request any more -- `context` is an independent recall measure.
    let mut context = recall_context(turn_map, runtime, item).await;
    if !recall_outputs.is_empty() {
        let recalled = recalled_ids(&recall_outputs);
        append_sources(turn_map, store, &recalled, &mut context);
    }
    context.sort_unstable();
    context.dedup();

    let recall_accuracy = if item.evidence.is_empty() {
        Some(1.0)
    } else {
        let hit = item
            .evidence
            .iter()
            .filter(|evidence| context.iter().any(|id| id == *evidence))
            .count();
        #[expect(clippy::cast_precision_loss, reason = "evidence lists are tiny")]
        Some(hit as f64 / item.evidence.len() as f64)
    };

    Ok(ItemResult {
        question: item.question.clone(),
        category: item.category,
        prediction,
        answer: item.answer.clone(),
        evidence: item.evidence.clone(),
        score: score_value,
        review,
        recall_accuracy,
        context,
        recall_calls,
        error: None,
    })
}

/// `dia_id`s behind the entries the deterministic top-k recall returns for this question.
async fn recall_context(
    turn_map: &locomo_data::TurnMap,
    runtime: &Arc<MemoryRuntime>,
    item: &locomo_data::QaItem,
) -> Vec<String> {
    let hits = runtime.recall(&item.question, RECALL_TOP_K).await;
    let mut sources = Vec::new();
    for hit in &hits {
        sources.extend(hit.entry.source.iter().cloned());
    }
    map_sources(turn_map, &sources)
}

fn append_sources(
    turn_map: &locomo_data::TurnMap,
    store: &MemoryStore,
    ids: &[String],
    context: &mut Vec<String>,
) {
    let Ok(entries) = store.list_entries() else {
        return;
    };
    let mut sources = Vec::new();
    for (_, entry) in entries {
        if ids.iter().any(|id| id == &entry.id) {
            sources.extend(entry.source.iter().cloned());
        }
    }
    context.extend(map_sources(turn_map, &sources));
}

/// Entry ids out of the `recall` tool's rendered text (`## <id> [type] (date, status)`).
fn recalled_ids(outputs: &[String]) -> Vec<String> {
    let mut ids = Vec::new();
    for output in outputs {
        for line in output.lines() {
            let Some(rest) = line.strip_prefix("## ") else {
                continue;
            };
            if let Some(id) = rest.split_whitespace().next() {
                ids.push(id.to_owned());
            }
        }
    }
    ids.sort_unstable();
    ids.dedup();
    ids
}

/// `session_01.jsonl#turn:3` sources -> `D1:3` `dia_id`s.
fn map_sources(turn_map: &locomo_data::TurnMap, sources: &[String]) -> Vec<String> {
    sources
        .iter()
        .filter_map(|source| turn_map.dia_id_for_source(source).map(str::to_owned))
        .collect()
}

/// The judge's agent: a tool-less, injection-free one-shot caller. `Agent::complete` never touches
/// `messages`, a session log, or the memory harness -- it is one plain model request.
fn build_judge(config: &ModelConfig) -> Result<Agent, String> {
    Agent::builder()
        .model_config(config.clone())
        .build()
        .map_err(|error| format!("build judge: {error}"))
}

/// Ask the judge whether the prediction means the same thing as the gold answer. A judge failure is
/// reported on stderr and never fails the run -- `None` just means "not reviewed".
async fn judge_answer(
    judge: &Agent,
    item: &locomo_data::QaItem,
    prediction: &str,
) -> Option<report::Review> {
    let gold = match (item.category, item.answer.as_deref()) {
        (CATEGORY_ABSTAIN, _) => ABSTAIN_GOLD,
        (_, Some(answer)) => answer,
        (_, None) => return None,
    };
    let prompt = render(
        JUDGE_PROMPT,
        &[
            ("question", item.question.as_str()),
            ("gold", gold),
            ("prediction", prediction),
        ],
    );
    let text = match judge.complete(&prompt).await {
        Ok(text) => text,
        Err(error) => {
            eprintln!("[judge] call failed for `{}`: {error}", item.question);
            return None;
        }
    };
    if let Some((correct, reason)) = parse_verdict(&text) {
        Some(report::Review { correct, reason })
    } else {
        eprintln!(
            "[judge] unparseable verdict for `{}`: {text}",
            item.question
        );
        None
    }
}

/// Pull `CORRECT` / `INCORRECT` out of the judge reply: the first non-empty line is the verdict and
/// the rest is the reason. `INCORRECT` is tested first because it contains `CORRECT`.
fn parse_verdict(text: &str) -> Option<(bool, String)> {
    let mut lines = text.lines().map(str::trim).filter(|line| !line.is_empty());
    let first = lines.next()?.to_ascii_uppercase();
    let correct = if first.contains("INCORRECT") {
        false
    } else if first.contains("CORRECT") {
        true
    } else {
        return None;
    };
    let reason = lines.collect::<Vec<_>>().join(" ");
    Some((correct, reason))
}

/// The judge's model config: the QA endpoint and credentials, but a deterministic, short reply
/// (temperature 0, no thinking, no compaction).
fn judge_model_config(base: &ModelConfig) -> ModelConfig {
    let mut config = base.clone();
    config.stream = false;
    config.thinking = false;
    config.temperature = Some(0.0);
    config.max_output_tokens = Some(300);
    config.context_window_tokens = None;
    config
}

/// The QA-round model config: the product's endpoint/credentials, but the *official* generation
/// parameters (non-streaming, no thinking, temperature 1.0, 1000 tokens).
fn qa_model_config(base: &ModelConfig) -> ModelConfig {
    let mut config = base.clone();
    config.stream = false;
    config.thinking = false;
    config.temperature = Some(1.0);
    config.max_output_tokens = Some(1000);
    // Compaction off, twice: without an instruction and without a window there is no budget to
    // exceed, so `should_schedule_compaction` returns false before it reads anything else.
    config.context_window_tokens = None;
    config
}

/// The prediction key the official scripts look for (`<model>_prediction`).
fn sanitize_key(model: &str) -> String {
    model
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .collect::<String>()
        .trim_matches('_')
        .to_owned()
}

#[cfg(test)]
mod tests {
    use super::parse_verdict;

    #[test]
    fn parse_verdict_takes_the_first_line_and_keeps_the_reason() {
        assert_eq!(
            parse_verdict("CORRECT\n7 May 2023 and 2023-05-07 are the same day"),
            Some((
                true,
                String::from("7 May 2023 and 2023-05-07 are the same day")
            ))
        );
        assert_eq!(parse_verdict("incorrect"), Some((false, String::new())));
        // the verdict may carry a short lead-in; `INCORRECT` must win over `CORRECT`
        assert_eq!(
            parse_verdict("Verdict: INCORRECT\nwrong day"),
            Some((false, String::from("wrong day")))
        );
        assert_eq!(parse_verdict("maybe"), None);
        assert_eq!(parse_verdict("   \n"), None);
    }
}
