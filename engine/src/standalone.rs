//! Reuse the workers' stdin/stdout protocols in the desktop executable.
mod agent;
mod desktop;
#[path = "bin/niten-diff.rs"]
mod diff;
#[path = "main.rs"]
mod engine;
mod folder;
#[path = "bin/niten-fsh.rs"]
mod fsh;
mod guide;
#[path = "bin/niten-packages.rs"]
mod packages;
mod registry;
mod review;
mod revision;
mod snapshot;
mod store;
#[cfg(windows)]
mod windows;
mod writer;

// The validation engine's terminology module refers to crate::remote.
use engine::remote;

fn main() {
    match std::env::args_os()
        .nth(1)
        .as_deref()
        .and_then(std::ffi::OsStr::to_str)
    {
        Some("--choose-ig-folder") => folder::choose(),
        Some("--worker-engine") => engine::main(),
        Some("--worker-diff") => diff::main(),
        Some("--worker-fsh") => fsh::main(),
        Some("--worker-packages") => packages::main(),
        Some("mcp") => agent::mcp::serve(),
        Some(command) if !command.starts_with('-') => agent::cli(command),
        _ => desktop::run(),
    }
}
