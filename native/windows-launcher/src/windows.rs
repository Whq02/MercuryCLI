use std::env;
use std::ffi::OsString;
use std::io::{self, IsTerminal, Write};
use std::path::{Path, PathBuf};

use super::{
    child, mint_launch_id, nonempty_env, prepare_cache, probe, supported_version, takeover, Rung,
    NODE_MINIMUM, NODE_RANGE,
};

const RESET: &str = "\x1b[?2026l\x1b[0m\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1004l\x1b[?2004l\x1b[?1007l\x1b[?1049l\x1b[?1004l\x1b[?25h\x1b]111\x07";

#[link(name = "kernel32")]
extern "system" {
    fn SetConsoleCtrlHandler(handler: Option<unsafe extern "system" fn(u32) -> i32>, add: i32)
        -> i32;
    fn SetConsoleCP(code_page: u32) -> i32;
    fn SetConsoleOutputCP(code_page: u32) -> i32;
}

unsafe extern "system" fn control(event: u32) -> i32 {
    i32::from(event == 0 || event == 1)
}

pub fn runnable(path: &Path) -> bool {
    path.is_file()
}

pub fn node_on_path() -> Option<OsString> {
    Some(OsString::from("node.exe"))
}

pub fn default_home() -> Option<PathBuf> {
    nonempty_env("USERPROFILE").map(|profile| PathBuf::from(profile).join(".mercury"))
}

pub fn cache_usable(cache: &Path) -> bool {
    let text = cache.to_string_lossy();
    text.encode_utf16().count() <= 200 || text.starts_with("\\\\?\\")
}

pub fn prepare() -> Result<(), String> {
    env::set_var("NoDefaultCurrentDirectoryInExePath", "1");
    unsafe {
        if SetConsoleCtrlHandler(Some(control), 1) == 0 {
            return Err(format!(
                "mercury: could not listen for console events: {}\n",
                io::Error::last_os_error()
            ));
        }
        if SetConsoleCP(65001) != 0 && SetConsoleOutputCP(65001) != 0 {
            env::set_var("MERCURY_WIN32_UTF8_PRESET", "1");
        }
    }
    Ok(())
}

pub fn node_missing(_dir: &Path) -> String {
    format!("mercury: no usable Node runtime — MERCURY_NODE must name an existing Node binary, or re-extract the archive for vendor/node/node.exe, or install Node {} ({NODE_RANGE}) on PATH\n", NODE_MINIMUM.0)
}

fn heal() {
    let _ = io::stdout().write_all(RESET.as_bytes());
    let _ = io::stdout().flush();
}

pub fn boot(dir: &Path, rung: &Rung, args: &[OsString], dry_run: bool) -> Result<i32, String> {
    let node = rung.binary();
    let said = probe(node).map_err(|_| node_missing(dir))?;
    let version = String::from_utf8_lossy(&said.stdout);
    if !said.status.success() || !supported_version(version.trim()) {
        return Err(format!("mercury: Node {} ({NODE_RANGE}) is required, found {}; point MERCURY_NODE at a supported binary or re-extract the release archive\n", NODE_MINIMUM.0, version.trim()));
    }
    let bundle = dir.join("mercury.mjs");
    if !bundle.is_file() {
        return Err("mercury: mercury.mjs is missing beside this launcher\n".into());
    }
    let take = io::stdin().is_terminal() && io::stdout().is_terminal() && takeover(args);
    let verifier = dir.join("verify-artifact.mjs");
    if take && verifier.is_file() {
        let _ = child(node, &verifier, &["--launcher".into()]).status();
    }
    prepare_cache(dry_run, true);
    let splash = dir.join("splash.mjs");
    let exit_code = |status: std::process::ExitStatus| status.code().unwrap_or(1);
    if take
        && splash.is_file()
        && env::var("MERCURY_NO_BANNER").as_deref() != Ok("1")
        && !matches!(env::var("MERCURY_SPLASH").as_deref(), Ok("off" | "static"))
    {
        mint_launch_id();
        match child(node, &splash, &[]).status().map(exit_code) {
            Ok(130) => return Ok(0),
            Ok(code @ (0 | 20)) => {
                env::set_var("MERCURY_SPLASH_HANDOFF", "1");
                if code == 0 && env::var("MERCURY_FULLSCREEN").as_deref() != Ok("0") {
                    env::set_var("MERCURY_ALT_HELD", "1");
                }
            }
            _ => heal(),
        }
    }
    let result = child(node, &bundle, args).status().map(exit_code);
    if io::stdout().is_terminal() && !matches!(result, Ok(0)) {
        heal();
    }
    result.map_err(|e| format!("mercury: could not start Node: {e}\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_cache_paths_do_not_arm_node() {
        assert!(cache_usable(Path::new("short")));
        assert!(!cache_usable(Path::new(&"x".repeat(201))));
        assert!(cache_usable(Path::new(&format!("\\\\?\\{}", "x".repeat(201)))));
    }
}
