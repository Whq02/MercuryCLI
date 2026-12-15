use std::env;
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;

#[cfg(target_os = "linux")]
const LIBRARY: &str = "libatomic.so.1";
#[cfg(target_os = "linux")]
const LOADER_CACHE: &str = "/etc/ld.so.cache";
const CACHE_MAGIC: &[u8] = b"glibc-ld.so.cache1.1";
const CACHE_HEADER: usize = 48;
const CACHE_ENTRY: usize = 24;

#[cfg(target_arch = "x86_64")]
const MACHINE: u16 = 62;
#[cfg(target_arch = "aarch64")]
const MACHINE: u16 = 183;

#[cfg(target_os = "linux")]
pub fn adopt(pack: &Path) {
    let lib = pack.join("lib");
    if !lib.join(LIBRARY).is_file() || loader_finds(LIBRARY) {
        return;
    }
    let mut search = env::var_os("LD_LIBRARY_PATH")
        .filter(|dirs| !dirs.is_empty())
        .map(|mut dirs| {
            dirs.push(":");
            dirs
        })
        .unwrap_or_default();
    search.push(&lib);
    env::set_var("LD_LIBRARY_PATH", search);
    env::set_var("MERCURY_NODE_LIBRARIES", &lib);
}

#[cfg(target_os = "linux")]
fn loader_finds(name: &str) -> bool {
    let searched = env::var_os("LD_LIBRARY_PATH")
        .is_some_and(|dirs| env::split_paths(&dirs).any(|dir| loadable(&dir.join(name))));
    searched
        || fs::read(LOADER_CACHE)
            .is_ok_and(|cache| cache_paths(&cache, name).iter().any(|path| loadable(Path::new(path))))
}

fn loadable(path: &Path) -> bool {
    let mut header = [0u8; 20];
    File::open(path)
        .and_then(|mut file| file.read_exact(&mut header))
        .is_ok()
        && header[..4] == *b"\x7fELF"
        && header[4] == 2
        && header[5] == 1
        && u16::from_le_bytes([header[18], header[19]]) == MACHINE
}

fn cache_paths<'a>(cache: &'a [u8], name: &str) -> Vec<&'a str> {
    let Some(base) = cache.windows(CACHE_MAGIC.len()).position(|w| w == CACHE_MAGIC) else {
        return Vec::new();
    };
    let word = |at: usize| {
        cache
            .get(at..at.checked_add(4)?)
            .map(|b| u32::from_ne_bytes([b[0], b[1], b[2], b[3]]) as usize)
    };
    let text = |offset: usize| {
        let rest = cache.get(base.checked_add(offset)?..)?;
        std::str::from_utf8(&rest[..rest.iter().position(|&b| b == 0)?]).ok()
    };
    let room = cache.len().saturating_sub(base + CACHE_HEADER) / CACHE_ENTRY;
    let count = word(base + 20).unwrap_or(0).min(room);
    (0..count)
        .map(|i| base + CACHE_HEADER + i * CACHE_ENTRY)
        .filter(|entry| word(entry + 4).and_then(text) == Some(name))
        .filter_map(|entry| word(entry + 8).and_then(text))
        .collect()
}
