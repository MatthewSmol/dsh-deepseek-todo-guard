//! Dependency-free project gatekeeper for the universal agent scaffold.
//!
//! Commands:
//!   verify - run the stack checks, scan unfinished markers and forbidden
//!            scripts, and enforce the AGENTS.md line budget.
//!   clean  - remove local build caches without a shell script.

use std::env;
use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Output, Stdio};

const AGENTS_LIMIT: usize = 120;
const MAX_DETAIL_LINES: usize = 20;
const MAX_LINE_WIDTH: usize = 300;
const MAX_SCANNED_FILES: usize = 50_000;
const MAX_FINDINGS: usize = 200;

const IGNORED_DIRS: &[&str] = &[
    "target",
    "build",
    "dist",
    "out",
    "node_modules",
    ".venv",
    "venv",
    "__pycache__",
    ".git",
    ".idea",
    ".vscode",
    "coverage",
    ".next",
    ".nuxt",
    "vendor",
    ".gradle",
    ".npm-cache",
    ".test-state",
    "dist.test",
];

const SOURCE_EXTS: &[&str] = &[
    "rs", "js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts", "py", "pyi",
    "go", "java", "kt", "kts", "gradle", "c", "h", "cc", "cpp", "cxx", "hpp",
    "hh", "cs", "fs", "fsx", "swift", "m", "mm", "rb", "php", "dart", "ex",
    "exs", "sh", "bash", "zsh", "fish", "html", "htm", "css", "scss", "sass",
    "less", "vue", "svelte", "lua", "scala", "sol", "sql", "proto",
];

struct Finding {
    path: String,
    line: usize,
    marker: String,
}

enum Runner {
    Cargo,
    Web,
    Gradle,
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    match args.as_slice() {
        [command] if command == "verify" => verify(),
        [command] if command == "clean" => clean(),
        [flag] if flag == "-h" || flag == "--help" => {
            print_usage();
            ExitCode::SUCCESS
        }
        [] => {
            print_usage();
            ExitCode::FAILURE
        }
        _ => {
            eprintln!("[xtask] unknown command or extra arguments: {}", args.join(" "));
            print_usage();
            ExitCode::FAILURE
        }
    }
}

fn print_usage() {
    eprintln!("xtask - dependency-free project gatekeeper");
    eprintln!();
    eprintln!("Usage:");
    eprintln!("  cargo run --quiet --manifest-path tools/xtask/Cargo.toml -- verify");
    eprintln!("  cargo run --quiet --manifest-path tools/xtask/Cargo.toml -- clean");
    eprintln!();
    eprintln!("Gates: tests, unfinished markers, forbidden scripts, AGENTS.md line budget.");
}

fn verify() -> ExitCode {
    let root = project_root();
    println!("[xtask] verify - {}", root.display());

    let tests_ok = gate_tests(&root);
    let stubs_ok = gate_stubs(&root);
    let scripts_ok = gate_scripts(&root);
    let agents_ok = gate_agents(&root);

    if tests_ok && stubs_ok && scripts_ok && agents_ok {
        println!("[xtask] PASS");
        ExitCode::SUCCESS
    } else {
        println!("[xtask] FAIL - fix every red gate before committing");
        ExitCode::FAILURE
    }
}

fn project_root() -> PathBuf {
    let cwd = env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    cwd.ancestors()
        .find(|candidate| candidate.join("AGENTS.md").is_file() && candidate.join("WORKFLOW.md").is_file())
        .map(Path::to_path_buf)
        .unwrap_or(cwd)
}

fn detect_runner(root: &Path) -> Option<Runner> {
    if root.join("Cargo.toml").is_file() {
        return Some(Runner::Cargo);
    }
    if root.join("package.json").is_file() {
        return Some(Runner::Web);
    }
    if root.join("build.gradle.kts").is_file() || root.join("build.gradle").is_file() {
        return Some(Runner::Gradle);
    }
    None
}

fn gate_tests(root: &Path) -> bool {
    match detect_runner(root) {
        None => {
            println!("[PASS] tests - no supported runner at root (skipped)");
            true
        }
        Some(Runner::Cargo) => run_single(root, "cargo test (Rust)", "cargo", &["test", "--quiet"]),
        Some(Runner::Web) => run_web(root),
        Some(Runner::Gradle) => {
            let program = root.join(if cfg!(windows) { "gradlew.bat" } else { "gradlew" });
            run_single(
                root,
                "gradlew testDebugUnitTest assembleDebug (Android)",
                program,
                &["testDebugUnitTest", "assembleDebug", "--quiet"],
            )
        }
    }
}

fn run_single(root: &Path, label: &str, program: impl AsRef<OsStr>, args: &[&str]) -> bool {
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(root)
        .stdin(Stdio::null())
        .env("NO_COLOR", "1")
        .env("CARGO_TERM_COLOR", "never")
        .env("RUST_BACKTRACE", "0");

    match command.output() {
        Ok(output) if output.status.success() => {
            println!("[PASS] tests - {label}");
            true
        }
        Ok(output) => {
            let code = output
                .status
                .code()
                .map_or_else(|| "signal".to_string(), |code| code.to_string());
            println!("[FAIL] tests - {label} (exit {code})");
            report_details(&output);
            false
        }
        Err(error) => {
            println!("[FAIL] tests - could not start {label}: {error}");
            false
        }
    }
}

fn run_web(root: &Path) -> bool {
    let npx = if cfg!(windows) { "npx.cmd" } else { "npx" };
    let checks: [(&str, &[&str]); 3] = [
        ("tsc --noEmit", &["tsc", "--noEmit"]),
        ("vitest run", &["vitest", "run"]),
        ("vite build", &["vite", "build", "--logLevel", "error"]),
    ];
    let mut failures: Vec<(&str, Output)> = Vec::new();

    for (label, args) in checks {
        let mut command = Command::new(npx);
        command
            .args(args)
            .current_dir(root)
            .stdin(Stdio::null())
            .env("NO_COLOR", "1");
        match command.output() {
            Ok(output) if output.status.success() => {}
            Ok(output) => failures.push((label, output)),
            Err(error) => {
                println!("[FAIL] tests - could not start npx {label}: {error}");
                return false;
            }
        }
    }

    if failures.is_empty() {
        println!("[PASS] tests - web (tsc, vitest, vite build)");
        return true;
    }

    println!("[FAIL] tests - web ({} check(s) failed)", failures.len());
    for (label, output) in &failures {
        println!("  check: {label}");
        report_details(output);
    }
    false
}

fn report_details(output: &Output) {
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let mut printed = 0usize;

    for line in stdout.lines().chain(stderr.lines()) {
        if !is_failure_line(line) {
            continue;
        }
        println!("  {}", shorten(line));
        printed += 1;
        if printed >= MAX_DETAIL_LINES {
            println!("  ... more failure lines omitted");
            break;
        }
    }
    if printed == 0 {
        println!("  no error/FAILED lines captured; rerun the check for details");
    }
}

fn is_failure_line(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    if lower.contains("0 failed") || lower.contains("all tests passed") {
        return false;
    }
    lower.contains("error")
        || lower.contains("failed")
        || lower.contains("panic")
        || lower.contains("assertion")
        || lower.contains("traceback")
        || line.contains('✗')
        || line.contains('×')
}

fn gate_stubs(root: &Path) -> bool {
    let markers = stub_markers();
    let mut scanned = 0usize;
    let mut findings = Vec::new();
    walk_sources(root, root, &markers, &mut scanned, &mut findings, 0);
    findings.sort_by(|left, right| {
        left.path
            .cmp(&right.path)
            .then(left.line.cmp(&right.line))
            .then(left.marker.cmp(&right.marker))
    });

    if findings.is_empty() {
        println!("[PASS] stubs - 0 markers in {scanned} source file(s)");
        return true;
    }

    println!("[FAIL] stubs - {} marker(s) in {scanned} source file(s)", findings.len());
    for finding in findings.iter().take(MAX_DETAIL_LINES) {
        println!("  {}:{}: {}", finding.path, finding.line, finding.marker);
    }
    if findings.len() > MAX_DETAIL_LINES {
        println!("  ... more findings omitted");
    }
    false
}

fn stub_markers() -> [String; 3] {
    [
        ["F", "I", "X", "M", "E"].concat(),
        ["unimplemented", "!()"].concat(),
        ["todo", "!()"].concat(),
    ]
}

fn is_empty_onclick(line: &str) -> bool {
    let compact: String = line.chars().filter(|character| !character.is_whitespace()).collect();
    let assigned = ["on", "Click", "=", "{", "}"].concat();
    if compact.contains(&assigned) {
        return true;
    }
    let arrow = ["on", "Click", "=", "(", ")", "=", ">", "{", "}", "}"].concat();
    compact.contains(&arrow)
}

fn walk_sources(
    directory: &Path,
    root: &Path,
    markers: &[String],
    scanned: &mut usize,
    findings: &mut Vec<Finding>,
    depth: usize,
) {
    if depth > 32 || *scanned >= MAX_SCANNED_FILES || findings.len() >= MAX_FINDINGS {
        return;
    }
    let Ok(read_dir) = fs::read_dir(directory) else {
        return;
    };
    let mut entries: Vec<_> = read_dir.filter_map(Result::ok).collect();
    entries.sort_by_key(|entry| entry.file_name());

    for entry in entries {
        if *scanned >= MAX_SCANNED_FILES || findings.len() >= MAX_FINDINGS {
            return;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        if file_type.is_dir() {
            if !is_ignored_dir(&entry.file_name()) {
                walk_sources(&path, root, markers, scanned, findings, depth + 1);
            }
        } else if file_type.is_file() && is_source_file(&path) {
            *scanned += 1;
            scan_source_file(&path, root, markers, findings);
        }
    }
}

fn scan_source_file(path: &Path, root: &Path, markers: &[String], findings: &mut Vec<Finding>) {
    let Ok(file) = File::open(path) else {
        return;
    };
    let relative = relative_path(path, root);

    for (index, line) in BufReader::new(file).lines().enumerate() {
        if findings.len() >= MAX_FINDINGS {
            break;
        }
        let Ok(line) = line else {
            break;
        };
        for marker in markers {
            if line.contains(marker.as_str()) {
                findings.push(Finding {
                    path: relative.clone(),
                    line: index + 1,
                    marker: marker.clone(),
                });
            }
        }
        if is_empty_onclick(&line) {
            findings.push(Finding {
                path: relative.clone(),
                line: index + 1,
                marker: "empty onClick handler".to_string(),
            });
        }
    }
}

fn is_ignored_dir(name: &OsStr) -> bool {
    name.to_str()
        .is_some_and(|name| IGNORED_DIRS.contains(&name))
}

fn is_source_file(path: &Path) -> bool {
    path.extension()
        .and_then(OsStr::to_str)
        .is_some_and(|extension| {
            SOURCE_EXTS
                .iter()
                .any(|known| extension.eq_ignore_ascii_case(known))
        })
}

fn gate_scripts(root: &Path) -> bool {
    let mut found = Vec::new();
    let mut visited = 0usize;
    walk_scripts(root, root, &mut found, 0, &mut visited);

    if found.is_empty() {
        println!("[PASS] scripts - 0 .sh/.py files");
        return true;
    }

    println!("[FAIL] scripts - {} forbidden script file(s)", found.len());
    for path in found.iter().take(MAX_DETAIL_LINES) {
        println!("  {path}");
    }
    if found.len() > MAX_DETAIL_LINES {
        println!("  ... more script files omitted");
    }
    false
}

fn walk_scripts(
    directory: &Path,
    root: &Path,
    found: &mut Vec<String>,
    depth: usize,
    visited: &mut usize,
) {
    if depth > 32 || found.len() >= MAX_FINDINGS {
        return;
    }
    let Ok(read_dir) = fs::read_dir(directory) else {
        return;
    };
    let mut entries: Vec<_> = read_dir.filter_map(Result::ok).collect();
    entries.sort_by_key(|entry| entry.file_name());

    for entry in entries {
        if *visited >= MAX_SCANNED_FILES || found.len() >= MAX_FINDINGS {
            return;
        }
        *visited += 1;
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        if file_type.is_dir() {
            if !is_ignored_dir(&entry.file_name()) {
                walk_scripts(&path, root, found, depth + 1, visited);
            }
        } else if file_type.is_file() {
            let extension = path
                .extension()
                .and_then(OsStr::to_str)
                .unwrap_or("")
                .to_ascii_lowercase();
            if extension == "sh" || extension == "py" {
                found.push(relative_path(&path, root));
            }
        }
    }
}

fn gate_agents(root: &Path) -> bool {
    let path = root.join("AGENTS.md");
    match fs::read_to_string(&path) {
        Ok(contents) => {
            let lines = contents.lines().count();
            if lines <= AGENTS_LIMIT {
                println!("[PASS] AGENTS.md - {lines}/{AGENTS_LIMIT} lines");
                true
            } else {
                println!("[FAIL] AGENTS.md - {lines}/{AGENTS_LIMIT} lines");
                println!("  move history to docs/HISTORY.md and trim the passport");
                false
            }
        }
        Err(error) => {
            println!("[FAIL] AGENTS.md - cannot read {}: {error}", path.display());
            false
        }
    }
}

fn clean() -> ExitCode {
    let root = project_root();
    println!("[xtask] clean - {}", root.display());

    let candidates = [
        "target",
        "build",
        "dist",
        "out",
        "coverage",
        ".gradle",
        "tools/xtask/target",
        "node_modules/.vite",
    ];
    let mut removed = 0usize;
    let mut failed = 0usize;

    for relative in candidates {
        let path = root.join(relative);
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            continue;
        };
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            continue;
        }
        match fs::remove_dir_all(&path) {
            Ok(()) => {
                println!("[PASS] removed {relative}");
                removed += 1;
            }
            Err(error) => {
                println!("[FAIL] cannot remove {relative}: {error}");
                failed += 1;
            }
        }
    }

    if failed > 0 {
        println!("[xtask] clean - {removed} removed, {failed} failed");
        ExitCode::FAILURE
    } else {
        println!("[xtask] clean - {removed} path(s) removed");
        ExitCode::SUCCESS
    }
}

fn relative_path(path: &Path, root: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

fn shorten(line: &str) -> String {
    if line.chars().count() <= MAX_LINE_WIDTH {
        return line.to_string();
    }
    let mut shortened: String = line.chars().take(MAX_LINE_WIDTH).collect();
    shortened.push_str("...");
    shortened
}
