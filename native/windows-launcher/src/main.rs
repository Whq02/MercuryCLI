#![cfg_attr(windows, windows_subsystem = "console")]

#[cfg(unix)]
mod frame;
#[cfg(any(target_os = "linux", test))]
mod carried;
mod json;
#[cfg_attr(unix, path = "unix.rs")]
#[cfg_attr(windows, path = "windows.rs")]
mod host;

use std::env;
use std::ffi::{OsStr, OsString};
use std::io;
use std::path::{Path, PathBuf};
use std::process::{self, Command, Output, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

include!(concat!(env!("OUT_DIR"), "/policy.rs"));

const VERSION_ASKS: &[&str] = &["--version", "-v", "-V", "version"];

fn nonempty_env(key: &str) -> Option<OsString> {
    env::var_os(key).filter(|v| !v.is_empty())
}

enum Rung {
    Named(OsString),
    Vendored(PathBuf),
    Path(OsString),
}

impl Rung {
    fn binary(&self) -> &OsStr {
        match self {
            Rung::Named(node) | Rung::Path(node) => node,
            Rung::Vendored(node) => node.as_os_str(),
        }
    }
}

fn node_rung(dir: &Path) -> Option<Rung> {
    if let Some(node) = nonempty_env("MERCURY_NODE") {
        return host::runnable(Path::new(&node)).then_some(Rung::Named(node));
    }
    let vendored = VENDORED_RUNTIME
        .iter()
        .fold(dir.to_path_buf(), |path, part| path.join(part));
    if host::runnable(&vendored) {
        return Some(Rung::Vendored(vendored));
    }
    host::node_on_path().map(Rung::Path)
}

fn supported_version(version: &str) -> bool {
    let parts = version.split('.').collect::<Vec<_>>();
    if parts.len() != 3
        || parts
            .iter()
            .any(|p| p.is_empty() || !p.bytes().all(|c| c.is_ascii_digit()))
    {
        return false;
    }
    let values = parts
        .iter()
        .map(|p| p.parse::<u32>())
        .collect::<Result<Vec<_>, _>>();
    match values {
        Ok(v) => v[0] == NODE_MINIMUM.0 && (v[0], v[1], v[2]) >= NODE_MINIMUM,
        Err(_) => false,
    }
}

struct Payload {
    version: Option<String>,
    runtime: Option<String>,
    #[cfg(unix)]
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
        #[cfg(unix)]
        build_tree: text(manifest.as_ref().and_then(|m| m.get("buildTree"))),
    }
}

fn version_ask(args: &[OsString]) -> bool {
    matches!(args, [only] if VERSION_ASKS.iter().any(|ask| only == OsStr::new(ask)))
}

fn takeover(args: &[OsString]) -> bool {
    !args.first().is_some_and(|a| {
        a.to_string_lossy().starts_with('-') || SKIP_VERBS.iter().any(|v| a == OsStr::new(v))
    }) && !args
        .iter()
        .any(|a| SKIP_FLAGS.iter().any(|f| a == OsStr::new(f)))
}

fn config_home() -> Option<PathBuf> {
    nonempty_env("MERCURY_CONFIG_DIR")
        .or_else(|| nonempty_env("MERCURY_HOME"))
        .map(PathBuf::from)
        .or_else(host::default_home)
}

fn install_dry_run(args: &[OsString]) -> bool {
    args.first().is_some_and(|a| a == OsStr::new("install"))
        && args
            .iter()
            .skip(1)
            .take_while(|a| *a != OsStr::new("--"))
            .any(|a| *a == OsStr::new("--dry-run"))
}

fn prepare_cache(dry_run: bool, enable_default: bool) {
    if dry_run {
        env::remove_var("NODE_COMPILE_CACHE");
        env::set_var("NODE_DISABLE_COMPILE_CACHE", "1");
        return;
    }
    if !enable_default
        || nonempty_env("NODE_COMPILE_CACHE").is_some()
        || nonempty_env("NODE_DISABLE_COMPILE_CACHE").is_some()
    {
        return;
    }
    if let Some(cache) = config_home()
        .map(|h| h.join("compile-cache"))
        .filter(|c| host::cache_usable(c))
    {
        env::set_var("NODE_COMPILE_CACHE", cache);
    }
}

fn child(node: &OsStr, options: &[&str], script: &Path, args: &[OsString]) -> Command {
    let mut command = Command::new(node);
    command.args(options).arg(script).args(args);
    command
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());
    command
}

fn probe(node: &OsStr) -> io::Result<Output> {
    Command::new(node)
        .args(["-p", "process.versions.node"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
}

fn mint_launch_id() {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    env::set_var(
        "MERCURY_LAUNCH_ID",
        format!("exe-{}-{stamp}", process::id()),
    );
}

fn launch() -> Result<i32, String> {
    let exe = env::current_exe()
        .and_then(std::fs::canonicalize)
        .map_err(|e| format!("mercury: {e}\n"))?;
    let dir = exe
        .parent()
        .ok_or("mercury: the launcher has no parent folder\n")?;
    host::prepare()?;
    let args = env::args_os().skip(1).collect::<Vec<_>>();
    #[cfg(windows)]
    if host::stands_as_stable_command(dir) {
        return host::follow_current_version(&args);
    }
    let dry_run = install_dry_run(&args);
    let rung = node_rung(dir).ok_or_else(|| host::node_missing(dir))?;
    prepare_cache(dry_run, false);
    host::boot(dir, &rung, &args, dry_run)
}

#[cfg(any(windows, test))]
fn said_started_in(room: &Path) -> bool {
    room.file_name()
        .is_some_and(|name| name.to_string_lossy().starts_with("mercury-native-"))
        && room.is_dir()
        && std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(room.join("started"))
            .is_ok()
}

fn main() {
    #[cfg(windows)]
    if let Some(room) = nonempty_env("MERCURY_SA_STARTED") {
        env::remove_var("MERCURY_SA_STARTED");
        if !said_started_in(Path::new(&room)) {
            process::exit(1);
        }
    }
    let launched = launch();
    #[cfg(windows)]
    host::give_back();
    match launched {
        Ok(code) => process::exit(code),
        Err(refusal) => {
            eprint!("{refusal}");
            process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_policy() {
        let (major, minor, patch) = NODE_MINIMUM;
        assert!(supported_version(&format!("{major}.{minor}.{patch}")));
        assert!(!supported_version(&format!("{}.0.0", major + 1)));
        assert!(!supported_version(&format!("{major}.{minor}.{patch}-rc.1")));
        assert!(!supported_version("none"));
        if minor > 0 {
            assert!(!supported_version(&format!("{major}.{}.999", minor - 1)));
        }
    }

    #[test]
    fn the_start_is_said_only_in_a_room_made_for_it() {
        let base = env::temp_dir().join(format!("mercury launcher rooms {}", process::id()));
        std::fs::create_dir_all(&base).unwrap();
        let room = base.join("mercury-native-1");
        assert!(!said_started_in(&room));
        assert!(!room.exists());
        std::fs::create_dir(&room).unwrap();
        assert!(said_started_in(&room));
        assert_eq!(std::fs::read(room.join("started")).unwrap(), b"");
        std::fs::write(room.join("started"), "another launch's").unwrap();
        assert!(!said_started_in(&room));
        assert_eq!(std::fs::read(room.join("started")).unwrap(), b"another launch's");
        let other = base.join("documents");
        std::fs::create_dir(&other).unwrap();
        assert!(!said_started_in(&other));
        assert!(!other.join("started").exists());
        let file = base.join("mercury-native-2");
        std::fs::write(&file, "kept").unwrap();
        assert!(!said_started_in(&file));
        assert_eq!(std::fs::read(&file).unwrap(), b"kept");
        std::fs::remove_dir_all(&base).unwrap();
    }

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

    #[test]
    fn splash_skip_policy() {
        assert!(takeover(&[]));
        assert!(takeover(&["a prompt".into()]));
        for verb in SKIP_VERBS {
            assert!(!takeover(&[verb.into()]));
        }
        for flag in SKIP_FLAGS {
            assert!(!takeover(&["a prompt".into(), flag.into()]));
        }
        assert!(!takeover(&["--anything".into()]));
    }

    #[test]
    fn install_dry_run_policy() {
        assert!(install_dry_run(&["install".into(), "--dry-run".into()]));
        assert!(install_dry_run(&[
            "install".into(),
            "--dry-run".into(),
            "--json".into(),
        ]));
        assert!(install_dry_run(&[
            "install".into(),
            "--json".into(),
            "--dry-run".into(),
        ]));
        assert!(install_dry_run(&[
            "install".into(),
            "--dry-run".into(),
            "--".into(),
            "extra".into(),
        ]));
        assert!(!install_dry_run(&[]));
        assert!(!install_dry_run(&["install".into()]));
        assert!(!install_dry_run(&[
            "install".into(),
            "--".into(),
            "--dry-run".into(),
        ]));
        assert!(!install_dry_run(&[
            "install".into(),
            "--json".into(),
            "--".into(),
            "--dry-run".into(),
        ]));
        assert!(!install_dry_run(&["install".into(), "--dry-run=1".into()]));
        assert!(!install_dry_run(&[
            "install the package with --dry-run".into(),
        ]));
        assert!(!install_dry_run(&["run".into(), "--dry-run".into()]));
        assert!(!install_dry_run(&["--dry-run".into(), "install".into()]));
        assert!(!install_dry_run(&["INSTALL".into(), "--dry-run".into()]));
    }
}
