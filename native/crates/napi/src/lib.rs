use mercury_boundary::export;

#[cfg(feature = "probe")]
mod probe;
mod stamp;
#[cfg(feature = "tty")]
mod tty;

const PACKS: [(&str, bool); 1] = [("tty", cfg!(feature = "tty"))];

#[export]
pub fn version() -> String {
    stamp::read()
}

#[export]
pub fn packs() -> Vec<String> {
    PACKS.iter().filter(|(_, built)| *built).map(|(pack, _)| (*pack).to_string()).collect()
}
