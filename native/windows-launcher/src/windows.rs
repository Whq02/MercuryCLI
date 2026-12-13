use std::env;
use std::ffi::{c_void, OsString};
use std::io::{self, IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;

use super::{
    child, config_home, mint_launch_id, nonempty_env, prepare_cache, probe, read_payload,
    supported_version, takeover, version_ask, Rung, NODE_MINIMUM, NODE_RANGE,
};

const STABLE_FOLDER: [&str; 2] = ["Mercury", "bin"];
const VERSION_ENTRIES: [&str; 2] = ["mercury.exe", "mercury.cmd"];
const WAITED_BY: &str = "MERCURY_WAITED_BY";
const WAITING_PARENT: &str = "parent";
const PAGE_FOUND: &str = "MERCURY_WIN32_CONSOLE_PAGE";

static PAGES_FOUND: OnceLock<(u32, u32)> = OnceLock::new();

const RESET: &str = "\x1b[?2026l\x1b[0m\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1004l\x1b[?2004l\x1b[?1007l\x1b[?1049l\x1b[?1004l\x1b[?25h\x1b]111\x07";

#[link(name = "kernel32")]
extern "system" {
    fn SetConsoleCtrlHandler(handler: Option<unsafe extern "system" fn(u32) -> i32>, add: i32)
        -> i32;
    fn SetConsoleCP(code_page: u32) -> i32;
    fn SetConsoleOutputCP(code_page: u32) -> i32;
    fn GetConsoleCP() -> u32;
    fn GetConsoleOutputCP() -> u32;
    fn GetCurrentProcess() -> *mut c_void;
}

#[repr(C)]
struct BasicInformation {
    exit_status: i32,
    peb: *mut c_void,
    affinity: usize,
    base_priority: i32,
    process: usize,
    parent: usize,
}

#[link(name = "ntdll")]
extern "system" {
    fn NtQueryInformationProcess(
        process: *mut c_void,
        class: u32,
        information: *mut c_void,
        length: u32,
        returned: *mut u32,
    ) -> i32;
}

fn parent_process() -> Option<u32> {
    let mut information = BasicInformation {
        exit_status: 0,
        peb: std::ptr::null_mut(),
        affinity: 0,
        base_priority: 0,
        process: 0,
        parent: 0,
    };
    let status = unsafe {
        NtQueryInformationProcess(
            GetCurrentProcess(),
            0,
            (&mut information as *mut BasicInformation).cast(),
            std::mem::size_of::<BasicInformation>() as u32,
            std::ptr::null_mut(),
        )
    };
    u32::try_from(information.parent)
        .ok()
        .filter(|parent| status >= 0 && *parent != 0)
}

fn name_the_waiter() {
    let named = env::var(WAITED_BY).unwrap_or_default();
    let waiters = named
        .split(';')
        .filter(|entry| !entry.is_empty())
        .filter_map(|entry| {
            if entry == WAITING_PARENT {
                parent_process().map(|parent| parent.to_string())
            } else {
                Some(entry.to_owned())
            }
        })
        .chain(std::iter::once(std::process::id().to_string()))
        .collect::<Vec<_>>();
    env::set_var(WAITED_BY, waiters.join(";"));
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

fn stable_folder() -> Option<PathBuf> {
    let local = nonempty_env("LOCALAPPDATA").map(PathBuf::from).or_else(|| {
        nonempty_env("USERPROFILE")
            .map(|profile| PathBuf::from(profile).join("AppData").join("Local"))
    })?;
    Some(STABLE_FOLDER.iter().fold(local, |path, part| path.join(part)))
}

pub fn stands_as_stable_command(dir: &Path) -> bool {
    stable_folder()
        .and_then(|folder| std::fs::canonicalize(folder).ok())
        .is_some_and(|folder| folder == dir)
}

fn current_version(root: &Path) -> Result<String, String> {
    let pointer = root.join("current.txt");
    let text = std::fs::read_to_string(&pointer).map_err(|_| {
        format!(
            "mercury: no managed install at {} — run `mercury install` from an extracted release archive\n",
            root.display()
        )
    })?;
    let version = text
        .trim_start_matches('\u{feff}')
        .lines()
        .find(|line| !line.trim().is_empty())
        .map(|line| line.replace('"', "").trim().to_owned())
        .filter(|version| !version.is_empty())
        .ok_or_else(|| {
            format!(
                "mercury: {} is empty — run `mercury update`, or set it to an installed version directory name\n",
                pointer.display()
            )
        })?;
    if version.contains(['\\', '/']) || version.contains("..") {
        return Err("mercury: current.txt must hold a version directory name, not a path — edit it to an installed version directory name\n".into());
    }
    Ok(version)
}

pub fn follow_current_version(args: &[OsString]) -> Result<i32, String> {
    let root = nonempty_env("MERCURY_VERSIONS_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            config_home()
                .unwrap_or_else(|| PathBuf::from("\\.mercury"))
                .join("versions")
        });
    let version = current_version(&root)?;
    let dir = root.join(version);
    let entry = VERSION_ENTRIES
        .iter()
        .map(|name| dir.join(name))
        .find(|path| path.is_file())
        .ok_or_else(|| {
            format!(
                "mercury: current.txt does not name an installed version under {} — edit it to an installed version directory name\n",
                root.display()
            )
        })?;
    Command::new(&entry)
        .args(args)
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .status()
        .map(|status| status.code().unwrap_or(1))
        .map_err(|e| format!("mercury: could not start {}: {e}\n", entry.display()))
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
        let found = GetConsoleOutputCP();
        if found != 0 && env::var_os(PAGE_FOUND).is_none() {
            env::set_var(PAGE_FOUND, found.to_string());
        }
        let found_input = GetConsoleCP();
        if found != 0 && found_input != 0 {
            let _ = PAGES_FOUND.set((found_input, found));
        }
        if SetConsoleCP(65001) != 0 && SetConsoleOutputCP(65001) != 0 {
            env::set_var("MERCURY_WIN32_UTF8_PRESET", "1");
        }
    }
    name_the_waiter();
    Ok(())
}

pub fn give_back() {
    if let Some(&(input, output)) = PAGES_FOUND.get() {
        unsafe {
            SetConsoleCP(input);
            SetConsoleOutputCP(output);
        }
    }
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
    let payload = read_payload(dir);
    let recorded = match rung {
        Rung::Vendored(_) => payload.runtime.as_deref(),
        _ => None,
    };
    let unsupported = |version: &str| {
        format!("mercury: Node {} ({NODE_RANGE}) is required, found {}; point MERCURY_NODE at a supported binary or re-extract the release archive\n", NODE_MINIMUM.0, version)
    };
    let probed;
    let version = match recorded {
        Some(version) => version,
        None => {
            let said = probe(node).map_err(|_| node_missing(dir))?;
            probed = String::from_utf8_lossy(&said.stdout).trim().to_owned();
            if !said.status.success() {
                return Err(unsupported(&probed));
            }
            &probed
        }
    };
    if !supported_version(version) {
        return Err(unsupported(version));
    }
    let bundle = dir.join("mercury.mjs");
    if !bundle.is_file() {
        return Err("mercury: mercury.mjs is missing beside this launcher\n".into());
    }
    if let (Some(_), Some(product)) = (recorded, &payload.version) {
        if version_ask(args) && nonempty_env("MERCURY_FEATURE_TRACE").is_none() {
            println!("Mercury {product}");
            return Ok(0);
        }
    }
    let take = io::stdin().is_terminal() && io::stdout().is_terminal() && takeover(args);
    let delegate = take
        && env::var_os("MERCURY_SPLASH_HANDOFF").is_none()
        && env::var_os("MERCURY_ALT_HELD").is_none()
        && env::var("MERCURY_NO_BANNER").as_deref() != Ok("1")
        && !matches!(env::var("MERCURY_SPLASH").as_deref(), Ok("off" | "static"))
        && dir.join("splash.mjs").is_file()
        && dir.join("splash-core.mjs").is_file();
    let splash_verifies = delegate
        && io::stderr().is_terminal()
        && env::var("MERCURY_SPLASH_ONESHOT").as_deref() != Ok("1");
    if take && !splash_verifies {
        let verifier = dir.join("verify-artifact.mjs");
        if verifier.is_file() {
            let _ = child(node, &[], &verifier, &["--launcher".into()]).status();
        }
    }
    if delegate {
        mint_launch_id();
        env::set_var("MERCURY_SPLASH_DELEGATED", "1");
    }
    prepare_cache(dry_run, true);
    let result = child(node, &[super::UI_HEAP_ARG], &bundle, args)
        .status()
        .map(|s| s.code().unwrap_or(1));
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
