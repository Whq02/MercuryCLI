use std::env;
use std::ffi::{c_int, c_short, c_ulong, c_void, OsStr};
use std::fs;
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use super::json::{self, Value};

const SCHEMA: &str = "mercury-launch-frame 1";
const LARGEST_MEMO: u64 = 4 * 1024 * 1024;
const LARGEST_DOCUMENT: u64 = 1024 * 1024;
const SIGHUP: c_int = 1;
const SIGINT: c_int = 2;
const SIGQUIT: c_int = 3;
const SIGTERM: c_int = 15;
const SIGTTOU: c_int = 22;
const SIG_IGN: usize = 1;
#[cfg(target_os = "linux")]
const SIGTSTP: c_int = 20;
#[cfg(not(target_os = "linux"))]
const SIGTSTP: c_int = 18;
#[cfg(target_os = "linux")]
const TIOCGWINSZ: c_ulong = 0x5413;
#[cfg(not(target_os = "linux"))]
const TIOCGWINSZ: c_ulong = 0x4008_7468;

extern "C" {
    fn pipe(fds: *mut c_int) -> c_int;
    fn fork() -> c_int;
    fn close(fd: c_int) -> c_int;
    fn read(fd: c_int, buf: *mut c_void, count: usize) -> isize;
    fn write(fd: c_int, buf: *const c_void, count: usize) -> isize;
    fn _exit(code: c_int) -> !;
    fn waitpid(pid: c_int, status: *mut c_int, options: c_int) -> c_int;
    fn signal(signum: c_int, handler: usize) -> usize;
    fn siginterrupt(signum: c_int, flag: c_int) -> c_int;
    fn ioctl(fd: c_int, request: c_ulong, ...) -> c_int;
}

#[repr(C)]
struct WindowSize {
    rows: c_short,
    cols: c_short,
    width: c_short,
    height: c_short,
}

pub struct Memo {
    restore: Vec<u8>,
    frame: Vec<u8>,
}

fn unescaped(text: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(text.len());
    let mut at = 0;
    while at < text.len() {
        if text[at] != b'%' {
            out.push(text[at]);
            at += 1;
            continue;
        }
        let hex = std::str::from_utf8(text.get(at + 1..at + 3)?).ok()?;
        if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        out.push(u8::from_str_radix(hex, 16).ok()?);
        at += 3;
    }
    Some(out)
}

fn kind(found: &fs::Metadata) -> char {
    if found.is_dir() {
        'd'
    } else if found.is_file() {
        'f'
    } else {
        'o'
    }
}

fn presence(path: &Path) -> String {
    fs::metadata(path).map_or("-".into(), |found| kind(&found).into())
}

fn signature(path: &Path) -> String {
    fs::metadata(path).map_or("-".into(), |found| {
        let stamp = i128::from(found.mtime()) * 1_000_000_000 + i128::from(found.mtime_nsec());
        format!("{}:{stamp}:{}", kind(&found), found.size())
    })
}

fn terminal_size() -> Option<(u16, u16)> {
    let mut size = WindowSize {
        rows: 0,
        cols: 0,
        width: 0,
        height: 0,
    };
    (unsafe { ioctl(1, TIOCGWINSZ, &mut size as *mut WindowSize) } == 0)
        .then_some((size.cols as u16, size.rows as u16))
}

#[derive(Default)]
struct Documents(Vec<(Vec<u8>, Option<Value>)>);

impl Documents {
    fn read(&mut self, path: &[u8]) -> Option<&Value> {
        let at = match self.0.iter().position(|(read, _)| read == path) {
            Some(at) => at,
            None => {
                let file = Path::new(OsStr::from_bytes(path));
                let document = fs::metadata(file)
                    .ok()
                    .filter(|found| found.len() <= LARGEST_DOCUMENT)
                    .and_then(|_| fs::read_to_string(file).ok())
                    .and_then(|text| json::parse(&text));
                self.0.push((path.to_vec(), document));
                self.0.len() - 1
            }
        };
        self.0[at].1.as_ref()
    }
}

fn field<'a>(document: &'a Value, keys: &[u8]) -> Option<Option<&'a Value>> {
    if keys == b"." {
        return Some(Some(document));
    }
    let mut at = Some(document);
    for key in keys.strip_prefix(b"/")?.split(|b| *b == b'/') {
        let key = String::from_utf8(unescaped(key)?).ok()?;
        at = match at {
            Some(Value::List(items)) => key
                .parse::<usize>()
                .ok()
                .filter(|index| index.to_string() == key)
                .and_then(|index| items.get(index)),
            Some(held) => held.get(&key),
            None => None,
        };
    }
    Some(at)
}

fn field_holds(rest: &[u8], documents: &mut Documents) -> Option<bool> {
    let mut parts = rest.splitn(3, |b| *b == b' ');
    let path = unescaped(parts.next()?)?;
    let (keys, wanted) = (parts.next()?, parts.next()?);
    let Some(document) = documents.read(&path) else {
        return Some(false);
    };
    let found = field(document, keys)?;
    Some(match wanted {
        b"-" => found.is_none(),
        b"{}" => matches!(found, Some(Value::Object(_))),
        b"[]" => matches!(found, Some(Value::List(_))),
        _ => match json::parse(std::str::from_utf8(&unescaped(wanted)?).ok()?)? {
            Value::Object(_) | Value::List(_) => return None,
            wanted => found == Some(&wanted),
        },
    })
}

fn named<'a>(rest: &'a [u8]) -> Option<(&'a [u8], &'a Path)> {
    let cut = rest.iter().position(|b| *b == b' ')?;
    Some((&rest[..cut], Path::new(OsStr::from_bytes(&rest[cut + 1..]))))
}

fn holds(row: &[u8], documents: &mut Documents) -> Option<bool> {
    let cut = row.iter().position(|b| *b == b' ')?;
    let (word, rest) = (&row[..cut], &row[cut + 1..]);
    Some(match word {
        b"cwd" => env::current_dir().ok()?.as_os_str().as_bytes() == unescaped(rest)?,
        b"env" => {
            let (name, value) = match rest.iter().position(|b| *b == b'=') {
                Some(cut) => (&rest[..cut], Some(unescaped(&rest[cut + 1..])?)),
                None => (rest, None),
            };
            let name = unescaped(name)?;
            if name.is_empty() || name.iter().any(|b| matches!(b, b'=' | 0)) {
                return None;
            }
            env::var_os(OsStr::from_bytes(&name)).map(|v| v.as_bytes().to_vec()) == value
        }
        b"path" => {
            let (was, path) = named(rest)?;
            presence(Path::new(OsStr::from_bytes(&unescaped(path.as_os_str().as_bytes())?))).as_bytes() == was
        }
        b"file" => {
            let (was, path) = named(rest)?;
            signature(Path::new(OsStr::from_bytes(&unescaped(path.as_os_str().as_bytes())?))).as_bytes() == was
        }
        b"json" => field_holds(rest, documents)?,
        _ => return None,
    })
}

fn section<'a>(text: &'a [u8], word: &[u8]) -> Option<(&'a [u8], &'a [u8])> {
    let line = text.iter().position(|b| *b == b'\n')?;
    let count = std::str::from_utf8(text[..line].strip_prefix(word)?.strip_prefix(b" ")?)
        .ok()?
        .parse::<usize>()
        .ok()?;
    let body = text.get(line + 1..line + 1 + count)?;
    Some((body, text.get(line + 1 + count..)?.strip_prefix(b"\n")?))
}

pub fn current_memo(home: &Path, build: &str) -> Option<Memo> {
    let path = home.join("launch-frame");
    if fs::metadata(&path).ok()?.len() > LARGEST_MEMO {
        return None;
    }
    let text = fs::read(path).ok()?;
    let (cols, rows) = terminal_size()?;
    let mut rest = text
        .strip_prefix(format!("{SCHEMA}\nbuild {build}\nsize {cols} {rows}\n").as_bytes())?;
    let mut documents = Documents::default();
    while !rest.starts_with(b"restore ") {
        let line = rest.iter().position(|b| *b == b'\n')?;
        if !holds(&rest[..line], &mut documents)? {
            return None;
        }
        rest = &rest[line + 1..];
    }
    let (restore, rest) = section(rest, b"restore")?;
    let (frame, rest) = section(rest, b"frame")?;
    rest.is_empty().then(|| Memo {
        restore: restore.to_vec(),
        frame: frame.to_vec(),
    })
}

fn interrupted() -> bool {
    io::Error::last_os_error().kind() == io::ErrorKind::Interrupted
}

fn uninterrupted<T: Copy + PartialOrd + Default>(mut call: impl FnMut() -> T) -> T {
    loop {
        let got = call();
        if got >= T::default() || !interrupted() {
            return got;
        }
    }
}

fn write_all(fd: c_int, mut bytes: &[u8]) {
    while !bytes.is_empty() {
        let wrote = uninterrupted(|| unsafe { write(fd, bytes.as_ptr() as *const c_void, bytes.len()) });
        if wrote <= 0 {
            return;
        }
        bytes = &bytes[wrote as usize..];
    }
}

static ASKED_TO_END: AtomicBool = AtomicBool::new(false);
static ASKED_TO_STOP: AtomicBool = AtomicBool::new(false);

extern "C" fn note_the_end(_: c_int) {
    ASKED_TO_END.store(true, Ordering::Relaxed);
}

extern "C" fn note_the_stop(_: c_int) {
    ASKED_TO_STOP.store(true, Ordering::Relaxed);
}

fn stand_guard(taken: c_int, painted: c_int, memo: &Memo, runtime_gone: &[u8]) -> ! {
    unsafe {
        for asked in [SIGHUP, SIGINT, SIGQUIT, SIGTERM] {
            signal(asked, note_the_end as extern "C" fn(c_int) as usize);
        }
        signal(SIGTSTP, note_the_stop as extern "C" fn(c_int) as usize);
        siginterrupt(SIGTSTP, 1);
        signal(SIGTTOU, SIG_IGN);
        write_all(1, &memo.frame);
        write_all(painted, b"p");
        close(painted);
        let mut byte = 0u8;
        let runtime_left = loop {
            if ASKED_TO_STOP.load(Ordering::Relaxed) {
                break false;
            }
            match read(taken, &mut byte as *mut u8 as *mut c_void, 1) {
                1 => _exit(0),
                0 => break true,
                _ if interrupted() => {}
                _ => break true,
            }
        };
        write_all(1, &memo.restore);
        if runtime_left && !ASKED_TO_END.load(Ordering::Relaxed) && !ASKED_TO_STOP.load(Ordering::Relaxed) {
            write_all(2, runtime_gone);
        }
        _exit(0)
    }
}

pub fn paint(memo: &Memo, runtime_gone: &str) -> Option<c_int> {
    unsafe {
        let mut taken = [-1 as c_int; 2];
        let mut painted = [-1 as c_int; 2];
        let shut = |fds: &[c_int]| {
            for fd in fds.iter().filter(|fd| **fd > 2) {
                close(*fd);
            }
        };
        if pipe(taken.as_mut_ptr()) != 0
            || pipe(painted.as_mut_ptr()) != 0
            || taken.iter().chain(&painted).any(|fd| *fd <= 2)
        {
            shut(&taken);
            shut(&painted);
            return None;
        }
        let starter = fork();
        if starter == 0 {
            shut(&[taken[1], painted[0]]);
            match fork() {
                0 => stand_guard(taken[0], painted[1], memo, runtime_gone.as_bytes()),
                -1 => _exit(1),
                _ => _exit(0),
            }
        }
        shut(&[taken[0], painted[1]]);
        let mut status = 0;
        let mut byte = 0u8;
        let stood = starter > 0
            && uninterrupted(|| waitpid(starter, &mut status, 0)) == starter
            && status == 0
            && uninterrupted(|| read(painted[0], &mut byte as *mut u8 as *mut c_void, 1)) == 1;
        shut(&[painted[0]]);
        if !stood {
            shut(&[taken[1]]);
            return None;
        }
        Some(taken[1])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn held(row: &str) -> Option<bool> {
        holds(row.as_bytes(), &mut Documents::default())
    }

    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = env::temp_dir().join(format!("mercury frame {name} {}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn escapes_read_back() {
        assert_eq!(unescaped(b"a%20b%25%0a"), Some(b"a b%\n".to_vec()));
        assert_eq!(unescaped(b"bad%2"), None);
        assert_eq!(unescaped(b"bad%zz"), None);
        assert_eq!(unescaped(b"bad%+1"), None);
    }

    #[test]
    fn a_section_is_its_counted_bytes() {
        assert_eq!(section(b"frame 3\na\nb\n", b"frame"), Some((&b"a\nb"[..], &b""[..])));
        assert_eq!(section(b"frame 9\nshort\n", b"frame"), None);
        assert_eq!(section(b"frame x\n", b"frame"), None);
    }

    #[test]
    fn a_file_row_holds_only_while_the_file_is_unchanged() {
        let dir = scratch("files");
        let file = dir.join("a b");
        fs::write(&file, "one").unwrap();
        let escaped = file.to_string_lossy().replace(' ', "%20");
        let row = format!("file {} {escaped}", signature(&file));
        assert_eq!(held(&row), Some(true));
        assert_eq!(held(&format!("path f {escaped}")), Some(true));
        fs::write(&file, "longer").unwrap();
        assert_eq!(held(&row), Some(false));
        assert_eq!(held(&format!("path f {escaped}")), Some(true));
        fs::remove_file(&file).unwrap();
        assert_eq!(held(&row), Some(false));
        assert_eq!(held(&format!("path f {escaped}")), Some(false));
        assert_eq!(held(&format!("file - {escaped}")), Some(true));
        assert_eq!(held(&format!("path - {escaped}")), Some(true));
        assert_eq!(held(&format!("path d {}", dir.to_string_lossy().replace(' ', "%20"))), Some(true));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_env_row_holds_only_while_the_variable_reads_the_same() {
        assert_eq!(held("env MERCURY_NO_SUCH_NAME_IN_ANY_ENVIRONMENT"), Some(true));
        assert_eq!(held("env MERCURY_NO_SUCH_NAME_IN_ANY_ENVIRONMENT="), Some(false));
        let path = env::var("PATH").unwrap().replace('%', "%25").replace(' ', "%20");
        assert_eq!(held(&format!("env PATH={path}")), Some(true));
        assert_eq!(held(&format!("env PATH={path}x")), Some(false));
        assert_eq!(held("env PATH"), Some(false));
        assert_eq!(held("env "), None);
        assert_eq!(held("env a%3db"), None);
        assert_eq!(held("other row"), None);
        assert_eq!(held("cwd"), None);
    }

    #[test]
    fn a_field_row_holds_while_that_field_reads_the_same() {
        let dir = scratch("fields");
        let file = dir.join("config.json");
        let path = file.to_string_lossy().replace(' ', "%20");
        let field_held = |row: &str| held(&format!("json {path} {row}"));
        fs::write(&file, r#"{"theme":"true black","engine":{"model":"a/b"},"list":[1,null],"startups":7,"":{"a/b":1}}"#).unwrap();
        assert_eq!(field_held(". {}"), Some(true));
        assert_eq!(field_held("/theme %22true%20black%22"), Some(true));
        assert_eq!(field_held("/engine {}"), Some(true));
        assert_eq!(field_held("/engine/model %22a/b%22"), Some(true));
        assert_eq!(field_held("/list []"), Some(true));
        assert_eq!(field_held("/list/0 1"), Some(true));
        assert_eq!(field_held("/list/0 1.0"), Some(true));
        assert_eq!(field_held("/list/1 null"), Some(true));
        assert_eq!(field_held("/list/2 -"), Some(true));
        assert_eq!(field_held("/list/01 -"), Some(true));
        assert_eq!(field_held("/list/+1 -"), Some(true));
        assert_eq!(field_held("/list/length -"), Some(true));
        assert_eq!(field_held("/defaultCritter -"), Some(true));
        assert_eq!(field_held("/theme/deeper -"), Some(true));
        assert_eq!(field_held("/ {}"), Some(true));
        assert_eq!(field_held("//a%2fb 1"), Some(true));
        assert_eq!(field_held("/startups 7"), Some(true));
        assert_eq!(field_held("no-slash -"), None);
        assert_eq!(field_held("/theme {%22a%22:1}"), None);
        assert_eq!(field_held("/theme"), None);
        fs::write(&file, r#"{"theme":"dark","engine":"gone","list":{},"startups":8}"#).unwrap();
        assert_eq!(field_held(". {}"), Some(true));
        assert_eq!(field_held("/theme %22true%20black%22"), Some(false));
        assert_eq!(field_held("/engine {}"), Some(false));
        assert_eq!(field_held("/engine/model %22a/b%22"), Some(false));
        assert_eq!(field_held("/list []"), Some(false));
        assert_eq!(field_held("/startups 7"), Some(false));
        assert_eq!(field_held("/ {}"), Some(false));
        assert_eq!(field_held("/defaultCritter -"), Some(true));
        for unread in ["not json", r#"{"theme":"dark","theme":"dark"}"#, r#"{"n":-0}"#, r#"{"s":"\ud83d"}"#] {
            fs::write(&file, unread).unwrap();
            assert_eq!(field_held("/defaultCritter -"), Some(false), "{unread}");
        }
        fs::write(&file, [b'{', b'"', 0xff, b'"', b':', b'1', b'}']).unwrap();
        assert_eq!(field_held("/defaultCritter -"), Some(false));
        let padding = " ".repeat(LARGEST_DOCUMENT as usize);
        fs::write(&file, format!("{{{}}}", &padding[2..])).unwrap();
        assert_eq!(field_held("/defaultCritter -"), Some(true));
        fs::write(&file, format!("{{{padding}}}")).unwrap();
        assert_eq!(field_held("/defaultCritter -"), Some(false));
        fs::remove_file(&file).unwrap();
        assert_eq!(field_held("/defaultCritter -"), Some(false));
        fs::remove_dir_all(&dir).unwrap();
    }
}
