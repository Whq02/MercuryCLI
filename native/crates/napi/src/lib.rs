use mercury_boundary::export;

#[cfg(feature = "desktop")]
extern crate mercury_desktop;
#[cfg(feature = "embed")]
extern crate mercury_embed;
#[cfg(feature = "voice")]
extern crate mercury_voice;
#[cfg(feature = "whisper")]
extern crate mercury_whisper;

#[cfg(all(feature = "tty", windows))]
mod windows_security;
#[cfg(feature = "tty")]
mod owner_file;
#[cfg(feature = "tty")]
mod job;
#[cfg(feature = "tty")]
mod pipe;
#[cfg(feature = "tty")]
mod process_start;
#[cfg(feature = "probe")]
mod probe;
mod stamp;
#[cfg(all(feature = "tty", any(target_os = "macos", target_os = "linux")))]
mod peer;
#[cfg(feature = "tty")]
mod tcp;
#[cfg(feature = "tty")]
mod tty;

const PACKS: [(&str, bool); 5] = [
    ("tty", cfg!(feature = "tty")),
    ("embed", cfg!(feature = "embed")),
    ("desktop", cfg!(feature = "desktop")),
    ("voice", cfg!(feature = "voice")),
    ("whisper", cfg!(feature = "whisper")),
];

#[export]
pub fn version() -> String {
    stamp::read()
}

#[export]
pub fn packs() -> Vec<String> {
    PACKS.iter().filter(|(_, built)| *built).map(|(pack, _)| (*pack).to_string()).collect()
}
