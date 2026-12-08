use std::{env, fs, path::PathBuf, process::Command};

fn main() {
    let windows = env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows");
    let output = Command::new("node")
        .args(["policy.mjs", if windows { "windows" } else { "unix" }])
        .output()
        .expect("Node is required to read the launcher's policy");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let policy = String::from_utf8(output.stdout).expect("the launcher's policy is UTF-8");
    for path in ["policy.mjs", "package.json", "scripts/release/launcherTemplates.mjs"]
        .into_iter()
        .chain(policy.lines().filter_map(|line| line.strip_prefix("// reads ")))
    {
        println!(
            "cargo:rerun-if-changed={}{path}",
            if path == "policy.mjs" { "" } else { "../../" }
        );
    }
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("policy.rs"),
        policy,
    )
    .unwrap();
    if windows {
        println!("cargo:rustc-link-arg-bin=mercury=/Brepro");
    }
}
