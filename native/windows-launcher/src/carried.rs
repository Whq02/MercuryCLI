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

#[cfg(test)]
mod tests {
    use super::*;

    fn cache_of(entries: &[(&str, &str)], old_prefix: usize) -> Vec<u8> {
        let mut strings = Vec::new();
        let strings_at = CACHE_HEADER + entries.len() * CACHE_ENTRY;
        let mut rows = Vec::new();
        for (key, value) in entries {
            let key_at = strings_at + strings.len();
            strings.extend_from_slice(key.as_bytes());
            strings.push(0);
            let value_at = strings_at + strings.len();
            strings.extend_from_slice(value.as_bytes());
            strings.push(0);
            rows.push((key_at as u32, value_at as u32));
        }
        let mut cache = vec![0u8; old_prefix];
        cache.extend_from_slice(CACHE_MAGIC);
        cache.extend_from_slice(&(entries.len() as u32).to_ne_bytes());
        cache.extend_from_slice(&(strings.len() as u32).to_ne_bytes());
        cache.resize(old_prefix + CACHE_HEADER, 0);
        for (key, value) in rows {
            cache.extend_from_slice(&0x0303i32.to_ne_bytes());
            cache.extend_from_slice(&key.to_ne_bytes());
            cache.extend_from_slice(&value.to_ne_bytes());
            cache.extend_from_slice(&[0u8; 12]);
        }
        cache.extend_from_slice(&strings);
        cache
    }

    #[test]
    fn the_cache_names_the_library_where_it_lies() {
        let entries = [
            ("libm.so.6", "/lib/x86_64-linux-gnu/libm.so.6"),
            ("libatomic.so.1", "/usr/lib/x86_64-linux-gnu/libatomic.so.1"),
        ];
        for prefix in [0, 64] {
            let cache = cache_of(&entries, prefix);
            assert_eq!(cache_paths(&cache, "libatomic.so.1"), ["/usr/lib/x86_64-linux-gnu/libatomic.so.1"]);
            assert!(cache_paths(&cache, "libz.so.1").is_empty());
        }
    }

    #[test]
    fn a_cache_it_cannot_read_names_nothing() {
        let cache = cache_of(&[("libatomic.so.1", "/usr/lib/libatomic.so.1")], 0);
        assert!(cache_paths(&cache[..CACHE_HEADER + 10], "libatomic.so.1").is_empty());
        assert!(cache_paths(b"ld.so-1.7.0 and nothing else", "libatomic.so.1").is_empty());
        let mut lying = cache.clone();
        lying[20..24].copy_from_slice(&u32::MAX.to_ne_bytes());
        assert_eq!(cache_paths(&lying, "libatomic.so.1"), ["/usr/lib/libatomic.so.1"]);
    }

    #[test]
    fn only_a_library_of_this_machine_counts() {
        let dir = env::temp_dir().join(format!("mercury launcher carried {}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let elf = |name: &str, class: u8, machine: u16| {
            let mut header = vec![0x7f, b'E', b'L', b'F', class, 1];
            header.resize(18, 0);
            header.extend_from_slice(&machine.to_le_bytes());
            let path = dir.join(name);
            fs::write(&path, header).unwrap();
            path
        };
        assert!(loadable(&elf("this", 2, MACHINE)));
        assert!(!loadable(&elf("thirty-two", 1, MACHINE)));
        assert!(!loadable(&elf("other", 2, MACHINE ^ 1)));
        fs::write(dir.join("short"), b"\x7fELF").unwrap();
        assert!(!loadable(&dir.join("short")));
        assert!(!loadable(&dir.join("absent")));
        fs::remove_dir_all(&dir).unwrap();
    }
}
