use std::io::{self, Read};

fn main() {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    if let Ok(log) = std::env::var("STUB_STARTS") {
        use std::io::Write;
        let mut starts = std::fs::OpenOptions::new().create(true).append(true).open(log).unwrap();
        writeln!(starts, "{}", args.join("\t")).unwrap();
    }
    if args.first().map(String::as_str) == Some("-p") {
        if let Ok(log) = std::env::var("STUB_PROBE_LOG") {
            let line = format!(
                "cache={}\ndisable={}\n",
                std::env::var("NODE_COMPILE_CACHE").unwrap_or_default(),
                std::env::var("NODE_DISABLE_COMPILE_CACHE").unwrap_or_default(),
            );
            std::fs::write(log, line).unwrap();
        }
        println!("{}", std::env::var("STUB_NODE_VERSION").unwrap());
        return;
    }
    let capped = args.first().is_some_and(|a| a == "--max-semi-space-size=32");
    let args = &args[usize::from(capped)..];
    assert_eq!(capped, std::path::Path::new(&args[0]).ends_with("mercury.mjs"));
    #[cfg(windows)]
    if let Some(file) = std::env::var_os("STUB_CONSOLE_STATE") {
        use std::io::IsTerminal;
        if std::path::Path::new(&args[0]).ends_with("mercury.mjs") {
            let delegated = std::env::var("MERCURY_SPLASH_DELEGATED").unwrap_or_default();
            let report = format!("tty={}\ndelegated={delegated}\nlaunch_id={}\nhandoff={}\nalt={}\n",
                io::stdin().is_terminal() && io::stdout().is_terminal(),
                std::env::var_os("MERCURY_LAUNCH_ID").is_some(),
                std::env::var_os("MERCURY_SPLASH_HANDOFF").is_some(),
                std::env::var_os("MERCURY_ALT_HELD").is_some());
            std::fs::write(file, report).unwrap();
        }
        return;
    }
    #[cfg(windows)]
    if let Some(file) = std::env::var_os("STUB_PAGE") {
        if std::path::Path::new(&args[0]).ends_with("mercury.mjs") {
            std::fs::write(file, format!("found={}\n", std::env::var("MERCURY_WIN32_CONSOLE_PAGE").unwrap_or_default())).unwrap();
        }
        return;
    }
    assert_eq!(std::path::Path::new(&args[0]).file_name().unwrap(), "mercury.mjs");
    for arg in &args[1..] {
        println!("arg={}", arg.as_bytes().iter().map(|b| format!("{b:02x}")).collect::<String>());
    }
    let mut input = String::new();
    io::stdin().read_to_string(&mut input).unwrap();
    println!("stdin={input}");
    println!("cache={}", std::env::var("NODE_COMPILE_CACHE").unwrap_or_default());
    println!("disable={}", std::env::var("NODE_DISABLE_COMPILE_CACHE").unwrap_or_default());
    println!("cwd={}", std::env::current_dir().unwrap().display());
    eprintln!("stub stderr");
    std::process::exit(std::env::var("STUB_NODE_EXIT").unwrap().parse().unwrap());
}
