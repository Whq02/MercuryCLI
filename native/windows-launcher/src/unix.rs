use std::env;
use std::ffi::{c_char, c_int, CString, OsStr, OsString};
use std::io::{self, IsTerminal, Write};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};

use super::{
    child, config_home, frame, json, mint_launch_id, nonempty_env, prepare_cache, probe,
    supported_version, takeover, Rung, BANNER_TONES, BUNDLE_MISSING, NODE_MISSING,
    NODE_UNSUPPORTED,
};

const VERSION_ASKS: &[&str] = &["--version", "-v", "-V", "version"];
const RUNTIME_GONE: &str = "mercury: the runtime stopped before it took the screen\n         run MERCURY_SPLASH=off mercury to read what it said\n";
const X_OK: c_int = 1;

extern "C" {
    fn access(path: *const c_char, mode: c_int) -> c_int;
}

pub fn runnable(path: &Path) -> bool {
    path.is_file()
        && CString::new(path.as_os_str().as_bytes())
            .is_ok_and(|c| unsafe { access(c.as_ptr(), X_OK) } == 0)
}

pub fn node_on_path() -> Option<OsString> {
    env::split_paths(&env::var_os("PATH")?)
        .map(|dir| dir.join("node"))
        .find(|candidate| runnable(candidate))
        .map(PathBuf::into_os_string)
}

pub fn default_home() -> Option<PathBuf> {
    nonempty_env("HOME").map(|home| PathBuf::from(home).join(".mercury"))
}

pub fn cache_usable(_cache: &Path) -> bool {
    true
}

pub fn prepare() -> Result<(), String> {
    Ok(())
}

pub fn node_missing(dir: &Path) -> String {
    NODE_MISSING.replace("{dir}", &dir.to_string_lossy())
}

fn node_unsupported(version: &str, node: &OsStr) -> String {
    let found = if version.is_empty() {
        "none".to_string()
    } else {
        format!("v{version}")
    };
    NODE_UNSUPPORTED
        .replace("{found}", &found)
        .replace("{node}", &node.to_string_lossy())
}

struct Payload {
    version: Option<String>,
    runtime: Option<String>,
    build_tree: Option<String>,
}

fn read_payload(dir: &Path) -> Payload {
    let manifest = std::fs::read_to_string(dir.join("manifest.json"))
        .ok()
        .and_then(|text| json::parse(&text));
    let text = |value: Option<&json::Value>| value.and_then(json::Value::text).map(String::from);
    let runtime = manifest.as_ref().and_then(|m| m.get("runtime"));
    Payload {
        version: text(manifest.as_ref().and_then(|m| m.get("version"))),
        runtime: runtime
            .filter(|r| r.get("vendored") == Some(&json::Value::Bool(true)))
            .and_then(|r| text(r.get("version"))),
        build_tree: text(manifest.as_ref().and_then(|m| m.get("buildTree"))),
    }
}

fn version_ask(args: &[OsString]) -> bool {
    matches!(args, [only] if VERSION_ASKS.iter().any(|ask| only == OsStr::new(ask)))
}

enum EnterScreen {
    Delegated,
    Wordmark,
    None,
}

fn enter_screen(dir: &Path, take: bool) -> EnterScreen {
    let mode = env::var("MERCURY_SPLASH");
    if !take
        || !io::stdin().is_terminal()
        || !io::stdout().is_terminal()
        || env::var("MERCURY_NO_BANNER").as_deref() == Ok("1")
        || mode.as_deref() == Ok("off")
    {
        return EnterScreen::None;
    }
    if mode.as_deref() != Ok("static")
        && dir.join("splash.mjs").is_file()
        && dir.join("splash-core.mjs").is_file()
    {
        EnterScreen::Delegated
    } else {
        EnterScreen::Wordmark
    }
}

fn wordmark_depth() -> usize {
    let var = |key: &str| env::var(key).unwrap_or_default();
    if let Ok(force) = env::var("FORCE_COLOR") {
        return match force.as_str() {
            "" | "1" | "true" => 1,
            "2" => 2,
            "3" => 3,
            _ => 0,
        };
    }
    if !var("NO_COLOR").is_empty() {
        return 0;
    }
    let term = var("TERM");
    match term.as_str() {
        "" | "dumb" => return 0,
        "linux" => return 1,
        _ => {}
    }
    let facts = format!("{}:{}:{term}", var("COLORTERM"), var("TERM_PROGRAM"));
    let truecolor = ["truecolor:", "24bit:"].iter().any(|p| facts.starts_with(p))
        || [":iTerm.app:", ":WezTerm:", ":vscode:", ":ghostty:"]
            .iter()
            .any(|p| facts.contains(p))
        || [":xterm-kitty", ":xterm-ghostty", ":wezterm"]
            .iter()
            .any(|p| facts.ends_with(p));
    if truecolor {
        3
    } else if facts.contains("256color") {
        2
    } else {
        1
    }
}

fn shell_folder() -> PathBuf {
    let physical = env::current_dir().unwrap_or_default();
    let same = |a: &Path, b: &Path| match (a.metadata(), b.metadata()) {
        (Ok(a), Ok(b)) => a.dev() == b.dev() && a.ino() == b.ino(),
        _ => false,
    };
    nonempty_env("PWD")
        .map(PathBuf::from)
        .filter(|logical| {
            logical.is_absolute()
                && !logical.components().any(|part| {
                    matches!(
                        part,
                        std::path::Component::CurDir | std::path::Component::ParentDir
                    )
                })
                && same(logical, &physical)
        })
        .unwrap_or(physical)
}

fn wordmark() {
    let (red, muted, reset) = match wordmark_depth() {
        0 => ("", "", ""),
        depth => (BANNER_TONES[depth - 1].0, BANNER_TONES[depth - 1].1, "\x1b[0m"),
    };
    let mut out = io::stdout();
    let _ = write!(out, "\n  {red}✦ MERCURY{reset} {muted}· ");
    let _ = out.write_all(shell_folder().as_os_str().as_bytes());
    let _ = write!(out, "{reset}\n\n");
    let _ = out.flush();
}

pub fn boot(dir: &Path, rung: &Rung, args: &[OsString], dry_run: bool) -> Result<i32, String> {
    let node = rung.binary();
    let payload = read_payload(dir);
    let recorded = match (rung, &payload.runtime) {
        (Rung::Vendored(_), Some(version)) => Some(version.clone()),
        _ => None,
    };
    let version = match &recorded {
        Some(version) => version.clone(),
        None => match probe(node) {
            Ok(said) if said.status.success() => {
                String::from_utf8_lossy(&said.stdout).trim().to_string()
            }
            _ => String::new(),
        },
    };
    if !supported_version(&version) {
        return Err(node_unsupported(&version, node));
    }
    let bundle = dir.join("mercury.mjs");
    if !bundle.is_file() {
        return Err(BUNDLE_MISSING.replace("{dir}", &dir.to_string_lossy()));
    }
    if let (Some(_), Some(product)) = (&recorded, &payload.version) {
        if version_ask(args) && nonempty_env("MERCURY_FEATURE_TRACE").is_none() {
            println!("Mercury {product}");
            return Ok(0);
        }
    }
    let take = takeover(args);
    let screen = enter_screen(dir, take);
    let verifier = dir.join("verify-artifact.mjs");
    if take
        && !matches!(screen, EnterScreen::Delegated)
        && io::stdin().is_terminal()
        && io::stderr().is_terminal()
        && verifier.is_file()
    {
        let _ = child(node, &verifier, &["--launcher".into()]).status();
    }
    prepare_cache(dry_run, true);
    match screen {
        EnterScreen::Delegated => {
            mint_launch_id();
            env::set_var("MERCURY_SPLASH_DELEGATED", "1");
            let guard = config_home()
                .zip(payload.build_tree)
                .and_then(|(home, build)| frame::current_memo(&home, &build))
                .and_then(|memo| frame::paint(&memo, RUNTIME_GONE));
            env::set_var(
                "MERCURY_LAUNCH_FRAME",
                guard.map_or("ask".into(), |fd| fd.to_string()),
            );
        }
        EnterScreen::Wordmark => wordmark(),
        EnterScreen::None => {}
    }
    Err(format!(
        "mercury: could not start Node: {}\n",
        child(node, &bundle, args).exec()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_ask_is_the_one_argument_form() {
        for ask in VERSION_ASKS {
            assert!(version_ask(&[ask.into()]));
            assert!(!version_ask(&[ask.into(), "--json".into()]));
            assert!(!version_ask(&["run".into(), ask.into()]));
        }
        assert!(!version_ask(&[]));
        assert!(!version_ask(&["--Version".into()]));
    }
}
