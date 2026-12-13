use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

struct Fixture(PathBuf);

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

const VENDORED_NODE: &[&str] = if cfg!(windows) {
    &["vendor", "node", "node.exe"]
} else {
    &["vendor", "node", "bin", "node"]
};

fn payload(name: &str) -> (Fixture, PathBuf, PathBuf) {
    let root = Fixture(std::env::temp_dir().join(format!("{name} {}", std::process::id())));
    let stub = VENDORED_NODE
        .iter()
        .fold(root.0.clone(), |path, part| path.join(part));
    fs::create_dir_all(stub.parent().unwrap()).unwrap();
    let exe = root.0.join(if cfg!(windows) {
        "mercury.exe"
    } else {
        "mercury"
    });
    fs::copy(env!("CARGO_BIN_EXE_mercury"), &exe).unwrap();
    let built = Command::new("rustc")
        .arg(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/node.rs"))
        .arg("-o")
        .arg(&stub)
        .status()
        .unwrap();
    assert!(built.success());
    fs::write(root.0.join("mercury.mjs"), "").unwrap();
    (root, exe, stub)
}

fn supported_node_version() -> String {
    let policy = Command::new("node")
        .args(["-p", "process.versions.node"])
        .output()
        .unwrap();
    assert!(policy.status.success());
    String::from_utf8(policy.stdout).unwrap().trim().to_string()
}

fn starts(log: &Path) -> Vec<String> {
    fs::read_to_string(log)
        .map(|text| text.lines().map(String::from).collect())
        .unwrap_or_default()
}

#[test]
fn the_recorded_runtime_boots_without_a_probe_and_answers_the_version_ask_natively() {
    let (root, exe, stub) = payload("mercury recorded runtime");
    let version = supported_node_version();
    let log = root.0.join("starts.log");
    let record = |runtime: &str| {
        fs::write(
            root.0.join("manifest.json"),
            format!(r#"{{"version":"9.8.7-proof","runtime":{{"vendored":true,"version":"{runtime}"}}}}"#),
        )
        .unwrap();
    };
    let command = |args: &[&str]| {
        let _ = fs::remove_file(&log);
        let mut cmd = Command::new(&exe);
        cmd.current_dir(&root.0)
            .args(args)
            .env_remove("MERCURY_NODE")
            .env_remove("MERCURY_HOME")
            .env_remove("MERCURY_FEATURE_TRACE")
            .env_remove("NODE_COMPILE_CACHE")
            .env_remove("NODE_DISABLE_COMPILE_CACHE")
            .env("MERCURY_CONFIG_DIR", root.0.join("home"))
            .env("STUB_STARTS", &log)
            .env("STUB_NODE_VERSION", &version)
            .env("STUB_NODE_EXIT", "0")
            .stdin(Stdio::null());
        cmd
    };
    record(&version);

    let boot = command(&["run", "it"]).output().unwrap();
    assert_eq!(boot.status.code(), Some(0));
    let started = starts(&log);
    assert_eq!(started.len(), 1, "{started:?}");
    assert!(started[0].ends_with("mercury.mjs\trun\tit"), "{started:?}");

    for ask in ["--version", "-v", "-V", "version"] {
        let answer = command(&[ask]).output().unwrap();
        assert_eq!(answer.status.code(), Some(0));
        assert_eq!(String::from_utf8(answer.stdout).unwrap(), "Mercury 9.8.7-proof\n");
        assert_eq!(String::from_utf8(answer.stderr).unwrap(), "");
        assert_eq!(starts(&log), Vec::<String>::new());
    }

    let traced = command(&["--version"])
        .env("MERCURY_FEATURE_TRACE", root.0.join("trace.tsv"))
        .output()
        .unwrap();
    assert_eq!(traced.status.code(), Some(0));
    assert_eq!(starts(&log).len(), 1);

    let longer = command(&["--version", "--json"]).output().unwrap();
    assert_eq!(longer.status.code(), Some(0));
    assert_eq!(starts(&log).len(), 1);

    #[cfg(windows)]
    {
        let reread = command(&["--version", "--"]).output().unwrap();
        assert_eq!(reread.status.code(), Some(0));
        assert_eq!(starts(&log).len(), 1, "the post-upgrade read must reach Node");
    }

    let named = command(&["--version"])
        .env("MERCURY_NODE", &stub)
        .output()
        .unwrap();
    assert_eq!(named.status.code(), Some(0));
    let started = starts(&log);
    assert_eq!(started.len(), 2, "{started:?}");
    assert_eq!(started[0], "-p\tprocess.versions.node");

    let pinned_missing = command(&["--version"])
        .env("MERCURY_NODE", root.0.join("no-such-node"))
        .output()
        .unwrap();
    assert_eq!(pinned_missing.status.code(), Some(1));
    assert_eq!(String::from_utf8(pinned_missing.stdout).unwrap(), "");
    let words = String::from_utf8(pinned_missing.stderr).unwrap();
    assert!(words.contains("MERCURY_NODE") && words.contains("PATH") && words.contains("vendor"), "{words}");

    record("18.0.0");
    let old = command(&["--version"]).output().unwrap();
    assert_eq!(old.status.code(), Some(1));
    assert_eq!(String::from_utf8(old.stdout).unwrap(), "");
    assert!(String::from_utf8(old.stderr).unwrap().contains("18.0.0"));
    assert_eq!(starts(&log), Vec::<String>::new());

    record(&version);
    fs::remove_file(root.0.join("mercury.mjs")).unwrap();
    let absent = command(&["--version"]).output().unwrap();
    assert_eq!(absent.status.code(), Some(1));
    assert_eq!(String::from_utf8(absent.stdout).unwrap(), "");
    assert!(String::from_utf8(absent.stderr).unwrap().contains("mercury.mjs is missing"));
}

#[cfg(windows)]
#[test]
fn console_takeover_starts_the_runtime_first_and_static_keeps_the_verifier() {
    let (root, exe, _) = payload("mercury console delegation");
    let version = supported_node_version();
    fs::write(root.0.join("manifest.json"), format!(r#"{{"version":"9.8.7-proof","runtime":{{"vendored":true,"version":"{version}"}}}}"#)).unwrap();
    for asset in ["splash.mjs", "splash-core.mjs", "verify-artifact.mjs"] {
        fs::write(root.0.join(asset), "").unwrap();
    }
    let log = root.0.join("starts.log");
    let state = root.0.join("state.txt");
    let enter = |mode: &str, held: bool| {
        let _ = fs::remove_file(&log);
        let _ = fs::remove_file(&state);
        let mut cmd = Command::new("powershell.exe");
        cmd.args(["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop'; $p=Start-Process -FilePath $env:STUB_LAUNCHER -WindowStyle Hidden -PassThru; if (!$p.WaitForExit(30000)) { taskkill.exe /PID $p.Id /T /F; exit 124 }; exit $p.ExitCode"])
            .current_dir(&root.0)
            .env("STUB_LAUNCHER", &exe)
            .env("STUB_STARTS", &log)
            .env("STUB_CONSOLE_STATE", &state)
            .env("STUB_NODE_VERSION", &version)
            .env("MERCURY_CONFIG_DIR", root.0.join("home"))
            .env("MERCURY_SPLASH", mode);
        for name in ["MERCURY_NODE", "MERCURY_NO_BANNER", "MERCURY_SPLASH_ONESHOT", "MERCURY_LAUNCH_ID", "MERCURY_SPLASH_DELEGATED", "MERCURY_SPLASH_HANDOFF", "MERCURY_ALT_HELD"] {
            cmd.env_remove(name);
        }
        if held { cmd.env("MERCURY_ALT_HELD", "1"); }
        let got = cmd.output().unwrap();
        assert!(got.status.success(), "{got:?}");
        (starts(&log), fs::read_to_string(&state).unwrap())
    };
    let (animated, owner) = enter("on", false);
    assert_eq!(animated.len(), 1, "windows.rs::boot must delegate the animated screen without a preparatory Node start: {animated:?}");
    assert!(animated[0].ends_with("mercury.mjs"), "{animated:?}");
    assert_eq!(owner, "tty=true\ndelegated=1\nlaunch_id=true\nhandoff=false\nalt=false\n");
    for (mode, held) in [("static", false), ("on", true)] {
        let (plain, owner) = enter(mode, held);
        assert_eq!(plain.len(), 2, "{plain:?}");
        assert!(plain[0].ends_with("verify-artifact.mjs\t--launcher") && plain[1].ends_with("mercury.mjs"), "{plain:?}");
        assert_eq!(owner, format!("tty=true\ndelegated=\nlaunch_id=false\nhandoff=false\nalt={held}\n"));
    }
}

#[test]
fn native_launcher_forwards_arguments_stdio_and_exit_codes() {
    let (root, exe, stub) = payload("mercury launcher 雪");
    let version = supported_node_version();
    let args = [
        "run",
        "",
        "two words",
        "雪 café",
        "%NAME% ! ^ & | < > ( )",
        "a\"b",
        "C:\\trailing slash\\",
        "line one\nline two",
        "--",
        "--version",
    ];
    let command = || {
        let mut cmd = Command::new(&exe);
        cmd.current_dir(&root.0)
            .env_remove("MERCURY_NODE")
            .env_remove("MERCURY_HOME")
            .env_remove("MERCURY_CRITTER")
            .env_remove("NODE_COMPILE_CACHE")
            .env_remove("NODE_DISABLE_COMPILE_CACHE")
            .env("MERCURY_CONFIG_DIR", root.0.join("home"))
            .env("MERCURY_SPLASH", "off")
            .env("STUB_NODE_VERSION", &version)
            .env("STUB_NODE_EXIT", "0");
        cmd
    };
    let codes: &[i32] = if cfg!(windows) {
        &[0, 37, 211, 0xc000013a_u32 as i32]
    } else {
        &[0, 37, 211]
    };
    for &code in codes {
        let mut run = command()
            .args(args)
            .env("STUB_NODE_EXIT", code.to_string())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        run.stdin
            .take()
            .unwrap()
            .write_all(b"input kept\n")
            .unwrap();
        let output = run.wait_with_output().unwrap();
        assert_eq!(output.status.code(), Some(code));
        let text = String::from_utf8(output.stdout).unwrap();
        let expected = args
            .iter()
            .map(|arg| {
                let hex = arg
                    .as_bytes()
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect::<String>();
                format!("arg={hex}")
            })
            .collect::<Vec<_>>();
        assert_eq!(
            text.lines()
                .filter(|line| line.starts_with("arg="))
                .collect::<Vec<_>>(),
            expected
        );
        assert!(text.contains("stdin=input kept\n"));
        assert!(text.contains(&format!(
            "cache={}",
            root.0.join("home").join("compile-cache").display()
        )));
        let cwd = text
            .lines()
            .find_map(|line| line.strip_prefix("cwd="))
            .unwrap();
        assert_eq!(
            fs::canonicalize(cwd).unwrap(),
            fs::canonicalize(&root.0).unwrap()
        );
        assert_eq!(String::from_utf8(output.stderr).unwrap(), "stub stderr\n");
    }
    let override_node = root.0.join("chosen node.exe");
    fs::rename(&stub, &override_node).unwrap();
    let explicit = command()
        .env("MERCURY_NODE", &override_node)
        .output()
        .unwrap();
    assert!(explicit.status.success());
    let missing = command()
        .env("MERCURY_NODE", root.0.join("missing.exe"))
        .output()
        .unwrap();
    assert_eq!(missing.status.code(), Some(1));
    assert!(String::from_utf8(missing.stderr)
        .unwrap()
        .contains("MERCURY_NODE"));
    let old = command()
        .env("MERCURY_NODE", &override_node)
        .env("STUB_NODE_VERSION", "18.0.0")
        .output()
        .unwrap();
    assert_eq!(old.status.code(), Some(1));
    let own_cache = command()
        .env("MERCURY_NODE", &override_node)
        .env("NODE_COMPILE_CACHE", "chosen-cache")
        .output()
        .unwrap();
    assert!(String::from_utf8(own_cache.stdout)
        .unwrap()
        .contains("cache=chosen-cache"));
    let disabled = command()
        .env("MERCURY_NODE", &override_node)
        .env("NODE_DISABLE_COMPILE_CACHE", "1")
        .output()
        .unwrap();
    assert!(String::from_utf8(disabled.stdout)
        .unwrap()
        .lines()
        .any(|line| line == "cache="));
    let probe_log = root.0.join("probe.log");
    let dry = command()
        .args(["install", "--dry-run"])
        .env("MERCURY_NODE", &override_node)
        .env("NODE_COMPILE_CACHE", "inherited-cache")
        .env("STUB_PROBE_LOG", &probe_log)
        .output()
        .unwrap();
    assert!(dry.status.success());
    let dry_text = String::from_utf8(dry.stdout).unwrap();
    assert!(dry_text.lines().any(|line| line == "cache="));
    assert!(dry_text.lines().any(|line| line == "disable=1"));
    assert_eq!(fs::read_to_string(&probe_log).unwrap(), "cache=\ndisable=1\n");
    let non_dry = command()
        .args(["install"])
        .env("MERCURY_NODE", &override_node)
        .env("STUB_PROBE_LOG", &probe_log)
        .output()
        .unwrap();
    assert!(non_dry.status.success());
    let non_dry_text = String::from_utf8(non_dry.stdout).unwrap();
    assert!(non_dry_text.lines().any(|line| {
        line == format!(
            "cache={}",
            root.0.join("home").join("compile-cache").display()
        )
    }));
    assert!(non_dry_text.lines().any(|line| line == "disable="));
    assert_eq!(fs::read_to_string(&probe_log).unwrap(), "cache=\ndisable=\n");
    fs::remove_file(root.0.join("mercury.mjs")).unwrap();
    let absent = command()
        .env("MERCURY_NODE", &override_node)
        .output()
        .unwrap();
    assert_eq!(absent.status.code(), Some(1));
    assert!(String::from_utf8(absent.stderr)
        .unwrap()
        .contains("mercury.mjs is missing"));
}

#[cfg(unix)]
#[test]
fn the_bundle_is_named_by_the_folder_the_launcher_was_called_through() {
    use std::os::unix::fs::symlink;
    let (root, exe, _) = payload("mercury called folder");
    let version = supported_node_version();
    fs::write(
        root.0.join("manifest.json"),
        format!(r#"{{"version":"9.8.7-proof","runtime":{{"vendored":true,"version":"{version}"}}}}"#),
    )
    .unwrap();
    let resolved = fs::canonicalize(&root.0).unwrap();
    let profile = resolved.join("profile");
    fs::create_dir(&profile).unwrap();
    let linked = profile.join("libexec");
    symlink(&resolved, &linked).unwrap();
    let alone = profile.join("bin");
    fs::create_dir(&alone).unwrap();
    symlink(&exe, alone.join("mercury")).unwrap();
    let other = profile.join("other payload");
    fs::create_dir(&other).unwrap();
    symlink(&exe, other.join("mercury")).unwrap();
    fs::write(other.join("mercury.mjs"), "another bundle").unwrap();
    let log = resolved.join("starts.log");
    let bundle_of = |program: &Path, folder: &Path, search: &Path| {
        let _ = fs::remove_file(&log);
        let ran = Command::new("/bin/sh")
            .args(["-c", "cd \"$1\" && shift && exec \"$@\"", "sh"])
            .arg(folder)
            .arg(program)
            .args(["run", "it"])
            .env_remove("MERCURY_NODE")
            .env_remove("MERCURY_HOME")
            .env_remove("NODE_COMPILE_CACHE")
            .env_remove("NODE_DISABLE_COMPILE_CACHE")
            .env("PATH", search)
            .env("MERCURY_CONFIG_DIR", resolved.join("home"))
            .env("STUB_STARTS", &log)
            .env("STUB_NODE_VERSION", &version)
            .env("STUB_NODE_EXIT", "0")
            .stdin(Stdio::null())
            .output()
            .unwrap();
        assert_eq!(ran.status.code(), Some(0), "{ran:?}");
        let started = starts(&log);
        assert_eq!(started.len(), 1, "{started:?}");
        let words = started[0].split('\t').collect::<Vec<_>>();
        assert_eq!(words[2..], ["run", "it"], "{started:?}");
        PathBuf::from(words[1])
    };
    let empty = resolved.join("home");
    assert_eq!(bundle_of(&linked.join("mercury"), &resolved, &empty), linked.join("mercury.mjs"));
    assert_eq!(bundle_of(Path::new("mercury"), &profile, &linked), linked.join("mercury.mjs"));
    assert_eq!(bundle_of(Path::new("libexec/./mercury"), &profile, &empty), linked.join("mercury.mjs"));
    assert_eq!(bundle_of(Path::new("libexec/profile/../mercury"), &profile, &empty), linked.join("mercury.mjs"));
    assert_eq!(bundle_of(&resolved.join("mercury"), &profile, &empty), resolved.join("mercury.mjs"));
    assert_eq!(bundle_of(&alone.join("mercury"), &resolved, &empty), resolved.join("mercury.mjs"));
    assert_eq!(bundle_of(Path::new("mercury"), &resolved, &alone), resolved.join("mercury.mjs"));
    assert_eq!(bundle_of(&other.join("mercury"), &resolved, &empty), resolved.join("mercury.mjs"));
    assert_eq!(bundle_of(Path::new("bin/../bin/mercury"), &profile, &empty), resolved.join("mercury.mjs"));
    let gone = resolved.join("a folder that goes");
    fs::create_dir(&gone).unwrap();
    let from_gone = Command::new("/bin/sh")
        .args(["-c", "cd \"$1\" && /bin/rmdir \"$1\" && exec \"$2\" run it", "sh"])
        .arg(&gone)
        .arg(linked.join("mercury"))
        .env_remove("MERCURY_NODE")
        .env_remove("MERCURY_HOME")
        .env_remove("NODE_COMPILE_CACHE")
        .env_remove("NODE_DISABLE_COMPILE_CACHE")
        .env("PATH", &empty)
        .env("MERCURY_CONFIG_DIR", resolved.join("home"))
        .env("STUB_STARTS", &log)
        .env("STUB_NODE_VERSION", &version)
        .env("STUB_NODE_EXIT", "0")
        .stdin(Stdio::null())
        .output()
        .unwrap();
    let started = starts(&log);
    assert_eq!(started.last().and_then(|row| row.split('\t').nth(1)), linked.join("mercury.mjs").to_str(), "{started:?} {from_gone:?}");
}

fn tree_stats(dir: &Path) -> (usize, u64) {
    if !dir.exists() {
        return (0, 0);
    }
    let mut files = 0;
    let mut bytes = 0;
    for entry in fs::read_dir(dir).unwrap() {
        let entry = entry.unwrap();
        let meta = entry.metadata().unwrap();
        if meta.is_dir() {
            let (f, b) = tree_stats(&entry.path());
            files += f;
            bytes += b;
        } else {
            files += 1;
            bytes += meta.len();
        }
    }
    (files, bytes)
}

#[test]
fn install_dry_run_real_node_writes_no_cache() {
    let root = Fixture(
        std::env::temp_dir().join(format!("mercury-dry-real-{}", std::process::id())),
    );
    let bin = root.0.join("bin");
    fs::create_dir_all(&bin).unwrap();
    let exe = bin.join(if cfg!(windows) {
        "mercury.exe"
    } else {
        "mercury"
    });
    fs::copy(env!("CARGO_BIN_EXE_mercury"), &exe).unwrap();
    fs::write(
        bin.join("mercury.mjs"),
        "console.log(JSON.stringify(process.argv.slice(2)));\nprocess.exit(Number(process.env.TEST_EXIT ?? '0'));\n",
    )
    .unwrap();
    let node_out = Command::new("node")
        .args(["-p", "process.execPath"])
        .output()
        .unwrap();
    assert!(node_out.status.success());
    let node_path = String::from_utf8(node_out.stdout).unwrap().trim().to_string();

    let run = |case: &str, args: &[&str], extra: &[(&str, Option<&str>)]| {
        let base = root.0.join(case);
        let home = base.join("home");
        let cfg = base.join("config");
        let profile = base.join("profile");
        let local = base.join("local");
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(&cfg).unwrap();
        fs::create_dir_all(&profile).unwrap();
        fs::create_dir_all(&local).unwrap();
        let mut cmd = Command::new(&exe);
        cmd.current_dir(&base)
            .args(args)
            .env_remove("MERCURY_HOME")
            .env_remove("MERCURY_CRITTER")
            .env_remove("NODE_COMPILE_CACHE")
            .env_remove("NODE_DISABLE_COMPILE_CACHE")
            .env("HOME", &home)
            .env("MERCURY_CONFIG_DIR", &cfg)
            .env("USERPROFILE", &profile)
            .env("LOCALAPPDATA", &local)
            .env("MERCURY_NODE", &node_path)
            .env("MERCURY_SPLASH", "off");
        for &(key, value) in extra {
            match value {
                Some(v) => {
                    cmd.env(key, v);
                }
                None => {
                    cmd.env_remove(key);
                }
            }
        }
        let out = cmd.output().unwrap();
        (out, base, cfg)
    };

    let (dry, dry_base, _) = run("dry-clean", &["install", "--dry-run"], &[]);
    assert_eq!(dry.status.code(), Some(0));
    assert_eq!(
        String::from_utf8(dry.stdout).unwrap().trim(),
        "[\"install\",\"--dry-run\"]"
    );
    assert_eq!(tree_stats(&dry_base), (0, 0));

    let (dry_profile, dry_profile_base, _) = run(
        "dry-profile",
        &["install", "--dry-run"],
        &[("MERCURY_CONFIG_DIR", None)],
    );
    assert_eq!(dry_profile.status.code(), Some(0));
    assert_eq!(tree_stats(&dry_profile_base), (0, 0));

    let inherited = root.0.join("inherited-cache");
    fs::create_dir_all(&inherited).unwrap();
    let inherited_str = inherited.to_string_lossy().into_owned();
    let (dry_inherited, dry_inherited_base, _) = run(
        "dry-inherited",
        &["install", "--json", "--dry-run"],
        &[("NODE_COMPILE_CACHE", Some(&inherited_str))],
    );
    assert_eq!(dry_inherited.status.code(), Some(0));
    assert_eq!(tree_stats(&inherited), (0, 0));
    assert_eq!(tree_stats(&dry_inherited_base), (0, 0));

    let (dry_exit, dry_exit_base, _) = run(
        "dry-exit",
        &["install", "--dry-run"],
        &[("TEST_EXIT", Some("23"))],
    );
    assert_eq!(dry_exit.status.code(), Some(23));
    assert_eq!(tree_stats(&dry_exit_base), (0, 0));

    let (normal, _, normal_cfg) = run("normal-install", &["install"], &[]);
    assert_eq!(normal.status.code(), Some(0));
    let (normal_files, normal_bytes) = tree_stats(&normal_cfg.join("compile-cache"));
    assert_eq!(normal_files, 1);
    assert!(normal_bytes > 0);

    let (after_dash, _, after_dash_cfg) =
        run("after-dash", &["install", "--", "--dry-run"], &[]);
    assert_eq!(after_dash.status.code(), Some(0));
    assert_eq!(
        String::from_utf8(after_dash.stdout).unwrap().trim(),
        "[\"install\",\"--\",\"--dry-run\"]"
    );
    let (dash_files, dash_bytes) = tree_stats(&after_dash_cfg.join("compile-cache"));
    assert_eq!(dash_files, 1);
    assert!(dash_bytes > 0);

    let (other_verb, _, other_verb_cfg) = run("other-verb", &["run", "--dry-run"], &[]);
    assert_eq!(other_verb.status.code(), Some(0));
    let (other_files, other_bytes) = tree_stats(&other_verb_cfg.join("compile-cache"));
    assert_eq!(other_files, 1);
    assert!(other_bytes > 0);

    let (opt_out, opt_out_base, _) = run(
        "opt-out",
        &["install"],
        &[("NODE_DISABLE_COMPILE_CACHE", Some("1"))],
    );
    assert_eq!(opt_out.status.code(), Some(0));
    assert_eq!(tree_stats(&opt_out_base), (0, 0));

    let custom = root.0.join("custom-cache");
    fs::create_dir_all(&custom).unwrap();
    let custom_str = custom.to_string_lossy().into_owned();
    let (override_run, override_base, _) = run(
        "override",
        &["install"],
        &[("NODE_COMPILE_CACHE", Some(&custom_str))],
    );
    assert_eq!(override_run.status.code(), Some(0));
    let (custom_files, custom_bytes) = tree_stats(&custom);
    assert!(custom_files >= 1 && custom_bytes > 0);
    assert_eq!(tree_stats(&override_base), (0, 0));

    fs::remove_file(bin.join("mercury.mjs")).unwrap();
    let (missing_bundle, missing_base, _) = run("missing-bundle", &["install"], &[]);
    assert_eq!(missing_bundle.status.code(), Some(1));
    assert!(String::from_utf8(missing_bundle.stderr)
        .unwrap()
        .contains("mercury.mjs is missing"));
    assert_eq!(tree_stats(&missing_base), (0, 0));
}

#[cfg(windows)]
struct Stable {
    root: Fixture,
    bin: PathBuf,
    versions: PathBuf,
    log: PathBuf,
    node: PathBuf,
    node_version: String,
}

#[cfg(windows)]
impl Stable {
    fn new(name: &str) -> Stable {
        let (root, placed, _) = payload(name);
        let versions = root.0.join("versions");
        let version = versions.join("9.8.7");
        fs::create_dir_all(&version).unwrap();
        for member in ["mercury.exe", "mercury.mjs", "vendor"] {
            fs::rename(root.0.join(member), version.join(member)).unwrap();
        }
        assert!(!placed.exists());
        let node_version = supported_node_version();
        fs::write(
            version.join("manifest.json"),
            format!(r#"{{"version":"9.8.7-proof","runtime":{{"vendored":true,"version":"{node_version}"}}}}"#),
        )
        .unwrap();
        let bin = root.0.join("local").join("Mercury").join("bin");
        fs::create_dir_all(&bin).unwrap();
        fs::copy(env!("CARGO_BIN_EXE_mercury"), bin.join("mercury.exe")).unwrap();
        let log = root.0.join("starts.log");
        let node = VENDORED_NODE.iter().fold(version, |path, part| path.join(part));
        Stable { root, bin, versions, log, node, node_version }
    }

    fn point(&self, text: &str) {
        fs::write(self.versions.join("current.txt"), text).unwrap();
    }

    fn run(&self, launcher: &Path, args: &[&str]) -> std::process::Output {
        let _ = fs::remove_file(&self.log);
        let mut cmd = Command::new(launcher);
        cmd.current_dir(&self.root.0)
            .args(args)
            .env("LOCALAPPDATA", self.root.0.join("local"))
            .env("MERCURY_VERSIONS_DIR", &self.versions)
            .env("MERCURY_CONFIG_DIR", self.root.0.join("home"))
            .env("STUB_STARTS", &self.log)
            .env("STUB_NODE_VERSION", &self.node_version)
            .env("STUB_NODE_EXIT", "7")
            .stdin(Stdio::null());
        for name in ["MERCURY_NODE", "MERCURY_HOME", "MERCURY_FEATURE_TRACE", "MERCURY_SA_STARTED", "NODE_COMPILE_CACHE", "NODE_DISABLE_COMPILE_CACHE"] {
            cmd.env_remove(name);
        }
        cmd.output().unwrap()
    }

    fn in_a_console(&self, script: &str, more: &[(&str, &Path)]) {
        let batch = self.root.0.join("in a console.cmd");
        fs::write(&batch, format!("@echo off\r\n{script}\r\n")).unwrap();
        let mut cmd = Command::new("powershell.exe");
        cmd.args(["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop'; Start-Process -FilePath $env:STUB_BATCH -WindowStyle Hidden -Wait"])
            .current_dir(&self.root.0)
            .env("STUB_BATCH", &batch)
            .env("LOCALAPPDATA", self.root.0.join("local"))
            .env("MERCURY_VERSIONS_DIR", &self.versions)
            .env("MERCURY_CONFIG_DIR", self.root.0.join("home"))
            .env("STUB_NODE_VERSION", &self.node_version)
            .env("STUB_NODE_EXIT", "0");
        for (name, value) in more {
            cmd.env(name, value);
        }
        for name in ["MERCURY_NODE", "MERCURY_HOME", "MERCURY_FEATURE_TRACE", "MERCURY_SA_STARTED", "MERCURY_WIN32_CONSOLE_PAGE", "MERCURY_WIN32_UTF8_PRESET", "NODE_COMPILE_CACHE", "NODE_DISABLE_COMPILE_CACHE", "STUB_STARTS", "STUB_CONSOLE_STATE"] {
            cmd.env_remove(name);
        }
        let got = cmd.output().unwrap();
        assert!(got.status.success(), "{got:?}");
    }

    fn refusal(&self, launcher: &Path) -> String {
        let refused = self.run(launcher, &["run", "it"]);
        assert_eq!(refused.status.code(), Some(1));
        assert_eq!(String::from_utf8(refused.stdout).unwrap(), "");
        assert!(starts(&self.log).iter().all(|line| !line.contains("mercury.mjs")), "{:?}", starts(&self.log));
        String::from_utf8(refused.stderr).unwrap()
    }
}

#[cfg(windows)]
#[test]
fn the_stable_command_follows_the_pointer_to_the_current_version() {
    let stable = Stable::new("mercury stable command");
    let command = stable.bin.join("mercury.exe");

    stable.point("9.8.7\r\n");
    let ran = stable.run(&command, &["run", "it"]);
    assert_eq!(ran.status.code(), Some(7));
    let started = starts(&stable.log);
    assert_eq!(started.len(), 1, "{started:?}");
    assert!(started[0].ends_with("mercury.mjs\trun\tit"), "{started:?}");

    stable.point("\u{feff}\r\n \"9.8.7\" \r\n1.0.0\r\n");
    let answer = stable.run(&command, &["--version"]);
    assert_eq!(answer.status.code(), Some(0));
    assert_eq!(String::from_utf8(answer.stdout).unwrap(), "Mercury 9.8.7-proof\n");
    assert_eq!(starts(&stable.log), Vec::<String>::new());

    let scripted = stable.versions.join("1.0.1");
    fs::create_dir_all(&scripted).unwrap();
    fs::write(scripted.join("mercury.cmd"), "@echo off\r\necho scripted %*\r\nexit /b 5\r\n").unwrap();
    stable.point("1.0.1");
    let older = stable.run(&command, &["run", "it"]);
    assert_eq!(older.status.code(), Some(5));
    assert_eq!(String::from_utf8(older.stdout).unwrap().trim_end(), "scripted run it");

    fs::write(
        scripted.join("mercury.cmd"),
        format!("@echo off\r\n\"{}\" --max-semi-space-size=32 \"%~dp0mercury.mjs\" %*\r\nexit /b %errorlevel%\r\n", stable.node.display()),
    )
    .unwrap();
    for given in [
        &["run", "two words"][..],
        &["run", "fish&chips", "salt & vinegar"],
        &["run", "left|right", "up | down"],
        &["run", "100%", "%PATH%", "%NOSUCHNAME%"],
        &["run", "caret^here", "a ^ b"],
        &["run", "say \"two words\"", "a\"b"],
    ] {
        let handed = stable.run(&command, given);
        assert_eq!(handed.status.code(), Some(7), "{given:?}");
        let text = String::from_utf8(handed.stdout).unwrap();
        let expected = given
            .iter()
            .map(|arg| format!("arg={}", arg.as_bytes().iter().map(|b| format!("{b:02x}")).collect::<String>()))
            .collect::<Vec<_>>();
        assert_eq!(text.lines().filter(|line| line.starts_with("arg=")).collect::<Vec<_>>(), expected, "{given:?}");
    }
    let broken = stable.run(&command, &["run", "line one\nline two"]);
    assert_eq!(broken.status.code(), Some(1));
    assert_eq!(String::from_utf8(broken.stdout).unwrap(), "");
    assert!(String::from_utf8(broken.stderr).unwrap().starts_with(&format!("mercury: could not start {}: ", scripted.join("mercury.cmd").display())));
    assert_eq!(starts(&stable.log), Vec::<String>::new());

    let root = stable.versions.display().to_string();
    fs::remove_file(stable.versions.join("current.txt")).unwrap();
    assert_eq!(stable.refusal(&command), format!("mercury: no managed install at {root} — run `mercury install` from an extracted release archive\n"));
    stable.point(" \r\n\r\n");
    assert_eq!(stable.refusal(&command), format!("mercury: {root}\\current.txt is empty — run `mercury update`, or set it to an installed version directory name\n"));
    for path in ["..\\9.8.7", "a/9.8.7", "9.8.7\\.."] {
        stable.point(path);
        assert_eq!(stable.refusal(&command), "mercury: current.txt must hold a version directory name, not a path — edit it to an installed version directory name\n");
    }
    stable.point("9.9.9");
    assert_eq!(stable.refusal(&command), format!("mercury: current.txt does not name an installed version under {root} — edit it to an installed version directory name\n"));

    let home = stable.root.0.join("home");
    let refused = Command::new(&command)
        .args(["run", "it"])
        .env("LOCALAPPDATA", stable.root.0.join("local"))
        .env("MERCURY_CONFIG_DIR", &home)
        .env_remove("MERCURY_VERSIONS_DIR")
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert_eq!(refused.status.code(), Some(1));
    assert_eq!(String::from_utf8(refused.stderr).unwrap(), format!("mercury: no managed install at {} — run `mercury install` from an extracted release archive\n", home.join("versions").display()));
}

#[cfg(windows)]
#[test]
fn a_launcher_inside_a_version_folder_with_no_bundle_never_follows_the_pointer() {
    let stable = Stable::new("mercury launcher keeps its place");
    stable.point("9.8.7");
    let bare = |folder: PathBuf| {
        fs::create_dir_all(&folder).unwrap();
        let launcher = folder.join("mercury.exe");
        fs::copy(env!("CARGO_BIN_EXE_mercury"), &launcher).unwrap();
        launcher
    };
    for launcher in [
        bare(stable.versions.join("9.9.9")),
        bare(stable.root.0.join("elsewhere").join("Mercury").join("bin")),
    ] {
        let _ = fs::remove_file(&stable.log);
        let refused = Command::new(&launcher)
            .args(["run", "it"])
            .env("LOCALAPPDATA", stable.root.0.join("local"))
            .env("MERCURY_VERSIONS_DIR", &stable.versions)
            .env("MERCURY_CONFIG_DIR", stable.root.0.join("home"))
            .env("MERCURY_NODE", &stable.node)
            .env("STUB_STARTS", &stable.log)
            .env("STUB_NODE_VERSION", &stable.node_version)
            .env("STUB_NODE_EXIT", "7")
            .env_remove("MERCURY_SA_STARTED")
            .stdin(Stdio::null())
            .output()
            .unwrap();
        assert_eq!(refused.status.code(), Some(1), "{}", launcher.display());
        assert!(String::from_utf8(refused.stderr).unwrap().contains("mercury.mjs is missing beside this launcher"), "{}", launcher.display());
        assert!(starts(&stable.log).iter().all(|line| !line.contains("mercury.mjs")), "{:?}", starts(&stable.log));
    }
}

#[cfg(windows)]
#[test]
fn the_page_the_console_had_reaches_the_runtime_through_both_launchers() {
    let stable = Stable::new("mercury console page");
    stable.point("9.8.7");
    let found = stable.root.0.join("found.txt");
    for launcher in [stable.bin.join("mercury.exe"), stable.versions.join("9.8.7").join("mercury.exe")] {
        let _ = fs::remove_file(&found);
        stable.in_a_console(&format!("chcp 437 >nul\r\n\"{}\" run it <nul >nul", launcher.display()), &[("STUB_PAGE", &found)]);
        assert_eq!(fs::read_to_string(&found).unwrap(), "found=437\n", "{}", launcher.display());
    }
}

#[cfg(windows)]
#[test]
fn the_console_has_the_pages_it_had_when_mercury_ends() {
    let stable = Stable::new("mercury console pages kept");
    stable.point("9.8.7");
    let pages = stable.root.0.join("pages.txt");
    let command = stable.bin.join("mercury.exe");
    for args in ["--version", "run it"] {
        let _ = fs::remove_file(&pages);
        stable.in_a_console(
            &format!(
                "chcp 437 >nul\r\n\"{}\" {args} <nul >nul\r\npowershell.exe -NoProfile -NonInteractive -Command \"[Console]::InputEncoding.CodePage; [Console]::OutputEncoding.CodePage\" >\"{}\"",
                command.display(),
                pages.display()
            ),
            &[],
        );
        assert_eq!(fs::read_to_string(&pages).unwrap().split_whitespace().collect::<Vec<_>>(), ["437", "437"], "{args}");
    }
}
