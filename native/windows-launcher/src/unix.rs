use std::env;
use std::ffi::{c_char, c_int, CString, OsStr, OsString};
use std::io::{self, IsTerminal, Write};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};

use super::{
    child, config_home, frame, mint_launch_id, nonempty_env, prepare_cache, probe, read_payload,
    supported_version, takeover, version_ask, Rung, BANNER_TONES, BUNDLE_MISSING, NODE_MISSING,
    NODE_UNSUPPORTED,
};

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

fn same_file(a: &Path, b: &Path) -> bool {
    match (a.metadata(), b.metadata()) {
        (Ok(a), Ok(b)) => a.dev() == b.dev() && a.ino() == b.ino(),
        _ => false,
    }
}

fn shell_folder() -> PathBuf {
    let physical = env::current_dir().unwrap_or_default();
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
                && same_file(logical, &physical)
        })
        .unwrap_or(physical)
}

fn called_folder(called: &OsStr, search: Option<OsString>, folder: &Path) -> Option<PathBuf> {
    let named = if called.as_bytes().contains(&b'/') {
        PathBuf::from(called)
    } else {
        env::split_paths(&search?)
            .map(|dir| dir.join(called))
            .find(|candidate| runnable(candidate))?
    };
    let mut path = PathBuf::new();
    for part in folder.join(named).parent()?.components() {
        match part {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                path.pop();
            }
            part => path.push(part),
        }
    }
    Some(path)
}

fn bundle_as_called(resolved: PathBuf) -> PathBuf {
    env::args_os()
        .next()
        .and_then(|called| {
            let folder = env::current_dir().unwrap_or_default();
            called_folder(&called, env::var_os("PATH"), &folder)
        })
        .map(|folder| folder.join("mercury.mjs"))
        .filter(|called| called.is_absolute() && same_file(called, &resolved))
        .unwrap_or(resolved)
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
    #[cfg(target_os = "linux")]
    if let Rung::Vendored(node) = rung {
        if let Some(pack) = node.parent().and_then(Path::parent) {
            super::carried::adopt(pack);
        }
    }
    let bundle = dir.join("mercury.mjs");
    if !bundle.is_file() {
        return Err(BUNDLE_MISSING.replace("{dir}", &dir.to_string_lossy()));
    }
    let bundle = bundle_as_called(bundle);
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
        let _ = child(node, &[], &verifier, &["--launcher".into()]).status();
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
        child(node, &[super::UI_HEAP_ARG], &bundle, args).exec()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_called_folder_is_read_from_the_name_the_launcher_was_started_by() {
        let base = env::temp_dir().join(format!("mercury launcher called {}", std::process::id()));
        let bin = base.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let program = bin.join("mercury");
        std::fs::copy(env::current_exe().unwrap(), &program).unwrap();
        let folder = Path::new("/work/here");
        let from = |called: &str, search: Option<&Path>| {
            called_folder(OsStr::new(called), search.map(|dir| dir.as_os_str().to_os_string()), folder)
        };
        assert_eq!(from("/opt/profile/libexec/mercury/mercury", None), Some(PathBuf::from("/opt/profile/libexec/mercury")));
        assert_eq!(from("./mercury", None), Some(PathBuf::from("/work/here")));
        assert_eq!(from("bin/../libexec/mercury", None), Some(PathBuf::from("/work/here/libexec")));
        assert_eq!(from("../../../../mercury", None), Some(PathBuf::from("/")));
        assert_eq!(from("mercury", Some(&bin)), Some(bin.clone()));
        assert_eq!(from("mercury", Some(&base)), None);
        assert_eq!(from("mercury", None), None);
        std::fs::remove_dir_all(&base).unwrap();
    }
}
