//! In-repo evaluation harness (`--features eval`, binary `reinsman-eval`).
//!
//! # Why this exists
//!
//! The product question is: *did this change make the memory module better or worse?* Measuring that
//! through the full product drags in variables we are not judging (persona / system prompt / tools /
//! skills / todo ledger / subagents / **context compaction**). So the harness drives **only** the
//! harness + memory path:
//!
//! - the **real** `AgentFactory` (real settings, real curator, real `MemoryStore`) with its *state*
//!   confined to a scratch data root (`AssemblyRoots`) -- it reads the user`s `config.toml` for model
//!   credentials but never touches `~/.reinsman/memory` or the user's sessions;
//! - the **real** curator path (`AgentFactory::curate`), so "what gets remembered" is the product's
//!   own behaviour, not a re-implementation;
//! - the **real** QA round: one SDK `Agent` with the `recall` tool only -- no memory injection
//!   (`context_provider` unset), no system prompt, no other tools, and compaction switched off
//!   twice (`compaction_instruction: None` + `context_window_tokens: None`);
//! - each case is graded by an LLM judge (`Agent::complete`, temperature 0) that reads the
//!   question, the gold answer and the model answer and calls it `CORRECT` / `INCORRECT`. The run
//!   report is the per-case list of those verdicts; **no aggregate score is computed**. (The
//!   official lexical F1 port in [`score`] is still written per case into the out-file so the
//!   official script can read the file, but it is not what the harness reports.)
//!
//! ```text
//! cargo eval locomo --dataset /tmp/locomo/data/locomo10.json --sample conv-26
//! ```
//!
//! Exit codes: `0` ok, `1` the regression gate fired, `2` the run itself failed.

pub mod locomo;
pub mod porter;
pub mod score;

use std::path::PathBuf;
use std::process::ExitCode;

/// `0`: the run finished and the gate (if any) passed.
pub const EXIT_OK: u8 = 0;
/// `1`: the run finished but a case the baseline called `CORRECT` is not `CORRECT` any more.
pub const EXIT_REGRESSION: u8 = 1;
/// `2`: the run could not complete.
pub const EXIT_FAILURE: u8 = 2;

const USAGE: &str = "\
reinsman-eval -- in-repo eval harness (feature `eval`)

USAGE:
  reinsman-eval locomo --dataset <locomo10.json> [options]
  reinsman-eval porter  < words.txt
  reinsman-eval score   < pairs.jsonl

LOCOMO OPTIONS:
  --dataset <path>      path to LoCoMo `locomo10.json` (required)
  --sample <id>         sample to run (default: conv-26)
  --out <dir>           output root (default: ./eval-out)
  --config-root <dir>   where `config.toml` is read from (default: the real `~/.reinsman`)
  --max-sessions <n>    only ingest the first n days (smoke runs)
  --max-qa <n>          only answer the first n questions (smoke runs)
  --baseline <json>     compare case verdicts against a previous `report.json`; exit 1 when a
                        case that was CORRECT there is not CORRECT here
  --reset               wipe this sample's previous run directory first

OTHER:
  porter                read words on stdin, print one stem per line (for diffing against nltk)
";

/// Entry point of the `reinsman-eval` binary.
#[must_use]
pub fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("locomo") => match locomo_cli(&args[1..]) {
            Ok(code) => ExitCode::from(code),
            Err(error) => {
                eprintln!("reinsman-eval: {error}");
                ExitCode::from(EXIT_FAILURE)
            }
        },
        Some("porter") => {
            run_porter();
            ExitCode::from(EXIT_OK)
        }
        Some("score") => match run_score() {
            Ok(()) => ExitCode::from(EXIT_OK),
            Err(error) => {
                eprintln!("reinsman-eval: {error}");
                ExitCode::from(EXIT_FAILURE)
            }
        },
        Some("help" | "--help" | "-h") => {
            print!("{USAGE}");
            ExitCode::from(EXIT_OK)
        }
        Some(other) => {
            eprintln!("reinsman-eval: unknown command `{other}`\n");
            eprint!("{USAGE}");
            ExitCode::from(EXIT_FAILURE)
        }
        None => {
            eprint!("{USAGE}");
            ExitCode::from(EXIT_FAILURE)
        }
    }
}

/// `reinsman-eval porter < words.txt`: one stem per line, so the port can be diffed word-for-word
/// against `nltk.stem.PorterStemmer` (`python3 -c '...'`).
fn run_porter() {
    use std::io::{BufRead as _, Write as _};

    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        for word in line.split_whitespace() {
            let _ = writeln!(stdout, "{}", porter::stem(word));
        }
    }
}

/// `reinsman-eval score`: read `{"category", "prediction", "answer"}` JSON objects (one per line) on
/// stdin and print one score per line. Exists so the scoring port can be diffed directly against the
/// official `evaluation.py` on real LoCoMo answers.
fn run_score() -> Result<(), String> {
    use std::io::{BufRead as _, Write as _};

    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout().lock();
    for (index, line) in stdin.lock().lines().enumerate() {
        let line = line.map_err(|error| format!("read stdin: {error}"))?;
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let value: serde_json::Value =
            serde_json::from_str(line).map_err(|error| format!("line {}: {error}", index + 1))?;
        let category = value
            .get("category")
            .and_then(serde_json::Value::as_u64)
            .and_then(|category| u8::try_from(category).ok())
            .ok_or_else(|| format!("line {}: missing `category`", index + 1))?;
        let prediction = value
            .get("prediction")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default();
        let answer = value
            .get("answer")
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned);
        let score = score::score_item(category, prediction, answer.as_deref())
            .map_err(|error| format!("line {}: {error}", index + 1))?;
        let _ = writeln!(stdout, "{score}");
    }
    Ok(())
}

fn locomo_cli(args: &[String]) -> Result<u8, String> {
    let _ = dotenvy::dotenv();

    let mut dataset: Option<PathBuf> = None;
    let mut sample_id = String::from("conv-26");
    let mut out_dir: Option<PathBuf> = None;
    let mut config_root: Option<PathBuf> = None;
    let mut max_sessions: Option<usize> = None;
    let mut max_qa: Option<usize> = None;
    let mut baseline: Option<PathBuf> = None;
    let mut reset = false;

    let mut index = 0;
    while index < args.len() {
        let flag = args[index].as_str();
        match flag {
            "--reset" => reset = true,
            "--dataset" => dataset = Some(PathBuf::from(next_value(args, &mut index)?)),
            "--sample" => sample_id = next_value(args, &mut index)?,
            "--out" => out_dir = Some(PathBuf::from(next_value(args, &mut index)?)),
            "--config-root" => config_root = Some(PathBuf::from(next_value(args, &mut index)?)),
            "--max-sessions" => {
                max_sessions = Some(parse_count(&next_value(args, &mut index)?, flag)?);
            }
            "--max-qa" => {
                max_qa = Some(parse_count(&next_value(args, &mut index)?, flag)?);
            }
            "--baseline" => baseline = Some(PathBuf::from(next_value(args, &mut index)?)),
            other => return Err(format!("unknown option `{other}`")),
        }
        index += 1;
    }

    let options = locomo::RunOptions {
        dataset: dataset.ok_or_else(|| String::from("--dataset <path> is required"))?,
        sample_id,
        out_dir: match out_dir {
            Some(dir) => dir,
            None => std::env::current_dir()
                .map_err(|error| format!("current dir: {error}"))?
                .join("eval-out"),
        },
        config_root: config_root.unwrap_or_else(crate::infra::storage::global_root),
        max_sessions,
        max_qa,
        baseline,
        reset,
    };

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .map_err(|error| format!("tokio runtime: {error}"))?;

    let outcome = runtime.block_on(locomo::run(&options))?;
    print_summary(&outcome);
    let regressed = outcome
        .report
        .gate
        .as_ref()
        .is_some_and(|gate| !gate.regressions.is_empty());
    Ok(if regressed { EXIT_REGRESSION } else { EXIT_OK })
}

fn next_value(args: &[String], index: &mut usize) -> Result<String, String> {
    *index += 1;
    args.get(*index)
        .cloned()
        .ok_or_else(|| format!("`{}` expects a value", args[*index - 1]))
}

fn parse_count(value: &str, flag: &str) -> Result<usize, String> {
    value
        .parse()
        .map_err(|_ignored| format!("`{flag}` expects a positive integer"))
}

/// Collapse a multi-line model answer onto a single line.
fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn print_summary(outcome: &locomo::Outcome) {
    let report = &outcome.report;
    println!(
        "\n== LoCoMo {} -- {} ==",
        report.dataset.sample_id, report.harness.model
    );
    println!(
        "sessions curated {}/{}  memory entries {}  QA answered {}/{}",
        report.harness.sessions_curated,
        report.harness.sessions_total,
        report.memory.entries,
        report.harness.qa_scored,
        report.harness.qa_total,
    );
    println!("\ncase review:");
    for (index, item) in report.items.iter().enumerate() {
        let verdict = match &item.review {
            Some(review) if review.correct => "CORRECT  ",
            Some(_) => "INCORRECT",
            None => "UNJUDGED ",
        };
        println!("[{:>3}] {verdict}  {}", index + 1, item.question);
        println!(
            "      gold: {} | model: {}",
            item.answer.as_deref().unwrap_or("(none)"),
            one_line(&item.prediction)
        );
        if let Some(review) = &item.review {
            let reason = one_line(&review.reason);
            if !reason.is_empty() {
                println!("      why:  {reason}");
            }
        }
        if let Some(error) = &item.error {
            println!("      error: {}", one_line(error));
        }
    }
    if let Some(gate) = &report.gate {
        println!("\ngate vs {}", gate.baseline);
        if gate.regressions.is_empty() {
            println!("  verdict: pass");
        } else {
            println!("  verdict: REGRESSION");
            for line in &gate.regressions {
                println!("    - {line}");
            }
        }
    }
    println!("\nreport:   {}", outcome.report_path.display());
    println!("out file: {}", outcome.out_file.display());
}
