use std::io::{self, Read, Write};

#[cfg(windows)]
mod ocr_worker;
#[cfg(windows)]
use ocr_win as engine;
#[cfg(windows)]
mod ocr_win;
#[cfg(target_os = "macos")]
use ocr_mac as engine;
#[cfg(target_os = "macos")]
mod ocr_mac;

fn run() -> Result<String, String> {
    let mut args = std::env::args().skip(1);
    let page = match args.next().as_deref() {
        Some("languages") => return engine::languages().map(|names| names.join("\n")),
        Some("page") => Some(args.next().and_then(|s| s.parse().ok()).ok_or("The PDF page does not exist")?),
        _ => None,
    };
    let mut data = Vec::new();
    io::stdin().read_to_end(&mut data).map_err(|e| e.to_string())?;
    engine::recognise(&data, page)
}

fn main() {
    if let Err(reason) = run().and_then(|text| io::stdout().write_all(text.as_bytes()).map_err(|e| e.to_string())) {
        eprintln!("{reason}");
        std::process::exit(1);
    }
}
