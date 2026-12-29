//! Centralized diagnostic output for the application layer.
//!
//! **Why this exists**: the TUI owns the terminal. It draws with ratatui on the
//! alternate screen, so anything written to stderr while it runs lands on top of
//! the rendered frame and scrambles the layout. Background side jobs (memory
//! curation, cloud sync, vector refresh) are best-effort and log without being
//! asked; in TUI mode that output must not reach the terminal.
//!
//! The rule is therefore: **never `eprintln!` from a path that can run while an
//! interface owns the terminal** -- go through [`emit`] instead. It writes to
//! stderr normally (CLI / desktop / server, where stderr is a log) and drops the
//! line while a terminal-owning interface (the TUI) has claimed the terminal.

use std::sync::atomic::{AtomicBool, Ordering};

/// Set once the TUI has taken over the terminal (`interface::run`).
static TERMINAL_OWNED: AtomicBool = AtomicBool::new(false);

/// Declare that an interface owns the terminal from now on, so diagnostics stop
/// being written to stderr and scrambling the frame.
pub fn claim_terminal(owned: bool) {
    TERMINAL_OWNED.store(owned, Ordering::Relaxed);
}

/// Whether an interface currently owns the terminal.
pub fn terminal_owned() -> bool {
    TERMINAL_OWNED.load(Ordering::Relaxed)
}

/// Emit one diagnostic line: to stderr normally, dropped when an interface owns
/// the terminal.
pub fn emit(args: std::fmt::Arguments<'_>) {
    if terminal_owned() {
        return;
    }
    eprintln!("{args}");
}

/// [`emit`] as a macro, so call sites keep `eprintln!`-like formatting without
/// building a `String` on the suppressed path.
macro_rules! info {
    ($($arg:tt)*) => {
        $crate::infra::log::emit(format_args!($($arg)*))
    };
}
pub(crate) use info;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claim_terminal_toggles_the_gate() {
        // The flag is process-global, so restore it to keep sibling tests unaffected.
        let before = terminal_owned();
        claim_terminal(true);
        assert!(terminal_owned());
        claim_terminal(false);
        assert!(!terminal_owned());
        claim_terminal(before);
    }
}
