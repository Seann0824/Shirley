//! Thin shell for the `reinsman-eval` binary (feature `eval`).

fn main() -> std::process::ExitCode {
    reinsman::run_eval()
}
