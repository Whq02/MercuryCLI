const MARK: &[u8; 21] = b"MERCURY_NATIVE_STAMP:";
const ROOM: usize = 64;

#[used]
#[unsafe(no_mangle)]
pub static MERCURY_NATIVE_STAMP: [u8; 21 + ROOM] = {
    let mut slot = [0u8; 21 + ROOM];
    let mut at = 0;
    while at < MARK.len() {
        slot[at] = MARK[at];
        at += 1;
    }
    slot
};

pub fn read() -> String {
    let slot = unsafe { std::ptr::read_volatile(&raw const MERCURY_NATIVE_STAMP) };
    let body = &slot[MARK.len()..];
    let end = body.iter().position(|byte| *byte == 0).unwrap_or(body.len());
    String::from_utf8_lossy(&body[..end]).into_owned()
}
