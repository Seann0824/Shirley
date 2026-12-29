fn main() {
    // Tauri 2.7 only emits `rerun-if-changed` for `tauri.conf.json` / `capabilities`,
    // **not for `bundle.icon`**. A macOS dev build embeds the bytes of `icons/icon.icns`
    // directly into the binary and sets it as the Dock icon at startup -- so without this line,
    // after re-exporting the icon, `cargo build` is a no-op and the Dock stays on the old icon.
    println!("cargo:rerun-if-changed=icons");

    // Only when the `desktop` feature is enabled do we let Tauri generate the context / resource bindings.
    // The default (TUI-only) build never touches the webview toolchain.
    #[cfg(feature = "desktop")]
    {
        build_web_bundle();
        tauri_build::build();
    }

    // Dictation needs the microphone, and macOS gates that on a usage description (TCC). A
    // bundled `.app` reads it from its Info.plist, but `cargo desktop` runs the bare binary --
    // for those, macOS reads the `__TEXT,__info_plist` Mach-O section instead. Without either,
    // `getUserMedia` is rejected with `NotAllowedError` and the composer just says
    // "Microphone permission denied." (see `docs/voice-input.md`).
    #[cfg(all(target_os = "macos", feature = "desktop"))]
    {
        let plist = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("Info.plist");
        println!("cargo:rerun-if-changed=Info.plist");
        println!("cargo:rerun-if-changed=Entitlements.plist");
        println!(
            "cargo:rustc-link-arg-bins=-Wl,-sectcreate,__TEXT,__info_plist,{}",
            plist.display()
        );
    }
}

/// Build the React bundle that Tauri embeds **at compile time**, so `cargo desktop` is the only
/// command needed for the desktop interface.
///
/// Two reasons this lives here rather than in a shell script:
///
/// - `tauri::generate_context!()` reads `build.frontendDist`
///   (`src/interface/desktop/web/dist`) while compiling `interface/desktop/shell.rs`, and
///   `tauri-codegen` **panics** with "The `frontendDist` configuration is set to ... but this
///   path doesn't exist" when the directory is missing. `dist/` is gitignored, so a fresh clone
///   could not compile `--features desktop` at all.
/// - Nothing told cargo to recompile after the frontend changed: `tauri-build` only watches
///   `tauri.conf.json` / `capabilities`, so editing `web/src` left the old bundle embedded
///   ("I changed the UI but the window shows the old one").
///
/// We watch the **sources** and never `dist`: this script writes `dist`, so watching our own
/// output would make cargo re-run the script on every build, forever.
#[cfg(feature = "desktop")]
fn build_web_bundle() {
    use std::path::Path;

    /// Paths (relative to `crates/reinsman`) whose change re-runs this script -> fresh bundle.
    const SOURCES: [&str; 7] = [
        "src/interface/desktop/web/src",
        "src/interface/desktop/web/public",
        "src/interface/desktop/web/index.html",
        "src/interface/desktop/web/package.json",
        "src/interface/desktop/web/package-lock.json",
        "src/interface/desktop/web/tsconfig.json",
        "src/interface/desktop/web/vite.config.ts",
    ];
    for path in SOURCES {
        println!("cargo:rerun-if-changed={path}");
    }

    let web = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/interface/desktop/web");
    let index = web.join("dist").join("index.html");
    let npm = if cfg!(windows) { "npm.cmd" } else { "npm" };

    if !succeeds(npm, &web, &["--version"]) {
        // No npm on this machine. A previously built bundle is still perfectly embeddable, so
        // reuse it -- but say so out loud instead of degrading silently.
        if index.exists() {
            println!("cargo:warning=npm not found; reusing the existing web/dist bundle");
            return;
        }
        panic!(
            "the frontend bundle is missing and `npm` is not available. Install Node.js and run \
             `cargo desktop` again, or build it by hand: cd crates/reinsman/src/interface/desktop/web \
             && npm install && npm run build"
        );
    }

    if !web.join("node_modules").exists() {
        println!("cargo:warning=installing frontend dependencies (npm install)");
        run(npm, &web, &["install"]);
    }
    println!("cargo:warning=building the frontend bundle (npm run build)");
    run(npm, &web, &["run", "build"]);

    assert!(
        index.exists(),
        "`npm run build` finished but {} is still missing",
        index.display()
    );
}

/// Run a command in `cwd`, panicking with its captured output when it fails (npm is quiet on
/// success and verbose only on failure, and cargo swallows build-script stdout unless `-vv`).
#[cfg(feature = "desktop")]
fn run(npm: &str, cwd: &std::path::Path, args: &[&str]) {
    use std::process::Command;

    let output = Command::new(npm)
        .args(args)
        .current_dir(cwd)
        .output()
        .unwrap_or_else(|error| panic!("failed to run `{npm} {}`: {error}", args.join(" ")));
    assert!(
        output.status.success(),
        "`{npm} {}` failed ({})\n--- stdout ---\n{}\n--- stderr ---\n{}",
        args.join(" "),
        output.status,
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

/// Whether a command exists and exits 0 -- used only to probe for `npm`.
#[cfg(feature = "desktop")]
fn succeeds(npm: &str, cwd: &std::path::Path, args: &[&str]) -> bool {
    use std::process::{Command, Stdio};

    Command::new(npm)
        .args(args)
        .current_dir(cwd)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}
