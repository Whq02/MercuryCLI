use super::{ModelInfo, TranscribeOptions, TranscriptAnswer, TranscriptSegment};
use napi::{Error, Result};
use std::ffi::{CStr, CString, c_char, c_void};
use std::io::Read;
use std::ptr::{self, NonNull};
use std::sync::atomic::AtomicUsize;
use std::sync::{Arc, Mutex, Once};
use std::time::Instant;

unsafe extern "C" {
    fn asr_quiet();
    fn asr_version() -> *const c_char;
    fn asr_system() -> *const c_char;
    fn asr_load(path: *const c_char, parakeet: bool, gpu: bool) -> *mut c_void;
    fn asr_backend(model: *mut c_void) -> *const c_char;
    fn asr_state(model: *mut c_void) -> *mut c_void;
    fn asr_state_free(state: *mut c_void);
    fn asr_free(model: *mut c_void);
    fn asr_kind(model: *mut c_void) -> *const c_char;
    fn asr_multilingual(model: *mut c_void) -> bool;
    fn asr_decode(
        model: *mut c_void,
        pcm: *const f32,
        len: i32,
        threads: i32,
        lang: *const c_char,
        prompt: *const c_char,
        abort: Option<unsafe extern "C" fn(*mut c_void) -> bool>,
        abort_data: *mut c_void,
    ) -> i32;
    fn asr_segments(model: *mut c_void) -> i32;
    fn asr_text(model: *mut c_void, i: i32) -> *const c_char;
    fn asr_t0(model: *mut c_void, i: i32) -> i64;
    fn asr_t1(model: *mut c_void, i: i32) -> i64;
    fn asr_language(model: *mut c_void) -> *const c_char;
    fn asr_vad_load(bytes: *const u8, len: usize) -> *mut c_void;
    fn asr_vad_frame(v: *mut c_void, pcm: *const f32) -> f32;
    fn asr_vad_free(v: *mut c_void);
}
fn quiet() {
    static INIT: Once = Once::new();
    INIT.call_once(|| unsafe { asr_quiet() });
}
fn text(s: *const c_char) -> String {
    if s.is_null() {
        String::new()
    } else {
        unsafe { CStr::from_ptr(s) }.to_string_lossy().into_owned()
    }
}
fn cstr(s: &str) -> Result<CString> {
    CString::new(s).map_err(|_| Error::from_reason("ASR path or option contains a NUL byte"))
}
fn ptr(s: &Option<CString>) -> *const c_char {
    s.as_ref().map_or(ptr::null(), |s| s.as_ptr())
}
pub fn version() -> String {
    quiet();
    text(unsafe { asr_version() })
}
pub fn system() -> String {
    quiet();
    text(unsafe { asr_system() })
}
struct Context(NonNull<c_void>);
unsafe impl Send for Context {}
unsafe impl Sync for Context {}
impl Drop for Context {
    fn drop(&mut self) {
        unsafe {
            asr_free(self.0.as_ptr());
        }
    }
}

struct State(NonNull<c_void>);
unsafe impl Send for State {}
impl Drop for State {
    fn drop(&mut self) {
        unsafe { asr_state_free(self.0.as_ptr()) }
    }
}
impl State {
    fn new(ctx: &Context) -> Result<Self> {
        NonNull::new(unsafe { asr_state(ctx.0.as_ptr()) })
            .map(Self)
            .ok_or_else(|| Error::from_reason("the ASR engine could not allocate decoding state"))
    }
}

pub struct Abort {
    pub take: Arc<std::sync::atomic::AtomicBool>,
    pub superseded: std::sync::atomic::AtomicBool,
}
impl Abort {
    pub fn requested(&self) -> bool {
        use std::sync::atomic::Ordering;
        self.take.load(Ordering::Acquire) || self.superseded.load(Ordering::Acquire)
    }
}
unsafe extern "C" fn abort_decode(data: *mut c_void) -> bool {
    unsafe { (&*data.cast::<Abort>()).requested() }
}
pub struct Model {
    idle: Mutex<Option<State>>,
    weights: Context,
    pub info: ModelInfo,
    pub streaming: AtomicUsize,
}
fn open(path: &CString, parakeet: bool, gpu: bool) -> Result<Context> {
    let ptr = unsafe { asr_load(path.as_ptr(), parakeet, gpu) };
    NonNull::new(ptr).map(Context).ok_or_else(|| {
        Error::from_reason(format!(
            "the model at {} could not be loaded",
            path.to_string_lossy()
        ))
    })
}
impl Model {
    pub fn load(path: &str, gpu: bool) -> Result<Arc<Self>> {
        quiet();
        let mut header = [0u8; 28];
        std::fs::File::open(path)
            .and_then(|mut f| f.read_exact(&mut header))
            .map_err(|e| Error::from_reason(format!("cannot read model header at {path}: {e}")))?;
        let parakeet = header
            == [0x67676d6cu32, 8192, 5000, 1024, 8, 24, 128]
                .map(u32::to_le_bytes)
                .as_flattened()[..];
        let path = cstr(path)?;
        let ctx = open(&path, parakeet, gpu)?;
        let raw = ctx.0.as_ptr();
        let state = State::new(&ctx)?;
        let backend = text(unsafe { asr_backend(state.0.as_ptr()) }).to_lowercase();
        let backend = if backend == "mtl" || backend == "metal" {
            "metal"
        } else if backend.contains("vulkan") {
            "vulkan"
        } else if backend.contains("cpu") || backend.contains("blas") {
            "cpu"
        } else {
            return Err(Error::from_reason(format!(
                "unexpected ASR backend {backend}"
            )));
        };
        let info = ModelInfo {
            engine: if parakeet { "parakeet" } else { "whisper" }.into(),
            backend: backend.into(),
            kind: text(unsafe { asr_kind(raw) }),
            multilingual: unsafe { asr_multilingual(raw) },
        };
        Ok(Arc::new(Self {
            idle: Mutex::new(Some(state)),
            weights: ctx,
            info,
            streaming: AtomicUsize::new(0),
        }))
    }
    pub fn decode(
        &self,
        samples: &[f32],
        options: &TranscribeOptions,
        abort: Option<&Abort>,
    ) -> Result<TranscriptAnswer> {
        let len = i32::try_from(samples.len())
            .map_err(|_| Error::from_reason("the take exceeds the engine's sample limit"))?;
        if len == 0 {
            return Err(Error::from_reason("the take carries no samples"));
        }
        let lang = options
            .language
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(cstr)
            .transpose()?;
        let prompt = options
            .prompt
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(cstr)
            .transpose()?;
        let threads = options
            .threads
            .map(|t| t.clamp(1, 16) as i32)
            .unwrap_or_else(|| {
                num_cpus::get_physical()
                    .min(std::thread::available_parallelism().map_or(1, usize::from))
                    .clamp(1, 8) as i32
            });
        let idle = self.idle.lock().unwrap_or_else(|e| e.into_inner()).take();
        let ctx = match idle {
            Some(state) => state,
            None => State::new(&self.weights)?,
        };
        let raw = ctx.0.as_ptr();
        let start = Instant::now();
        let code = unsafe {
            asr_decode(
                raw,
                samples.as_ptr(),
                len,
                threads,
                ptr(&lang),
                ptr(&prompt),
                abort.map(|_| abort_decode as unsafe extern "C" fn(*mut c_void) -> bool),
                abort.map_or(ptr::null_mut(), |a| std::ptr::from_ref(a).cast_mut().cast()),
            )
        };
        if code != 0 {
            return Err(Error::from_reason(format!(
                "the ASR engine could not decode the take (code {code})"
            )));
        }
        let segments = unsafe { asr_segments(raw) };
        let timed_segments = (0..segments)
            .map(|i| TranscriptSegment {
                text: text(unsafe { asr_text(raw, i) })
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" "),
                start_ms: unsafe { asr_t0(raw, i) } as f64 * 10.,
                end_ms: if self.info.engine == "parakeet" && segments == 1 {
                    samples.len() as f64 / 16.
                } else {
                    (unsafe { asr_t1(raw, i) } as f64 * 10.).min(samples.len() as f64 / 16.)
                },
            })
            .collect::<Vec<_>>();
        let language = text(unsafe { asr_language(raw) });
        {
            let mut idle = self.idle.lock().unwrap_or_else(|e| e.into_inner());
            if idle.is_none() {
                *idle = Some(ctx);
            }
        }
        Ok(TranscriptAnswer {
            text: timed_segments
                .iter()
                .map(|s| s.text.as_str())
                .collect::<Vec<_>>()
                .join(" "),
            ms: start.elapsed().as_millis().min(u32::MAX as u128) as u32,
            language,
            segments: segments as u32,
            timed_segments,
            phrases: None,
            samples: None,
            tail_ready: None,
        })
    }
}

pub struct Vad(NonNull<c_void>);
unsafe impl Send for Vad {}
impl Vad {
    pub fn load() -> Result<Self> {
        static MODEL: &[u8] = include_bytes!("../engine/silero/ggml-silero-v6.2.0.bin");
        quiet();
        NonNull::new(unsafe { asr_vad_load(MODEL.as_ptr(), MODEL.len()) })
            .map(Self)
            .ok_or_else(|| Error::from_reason("the embedded Silero VAD could not be loaded"))
    }
    pub fn probability(&mut self, frame: &[f32; 512]) -> Result<f32> {
        let p = unsafe { asr_vad_frame(self.0.as_ptr(), frame.as_ptr()) };
        if !(0.0..=1.0).contains(&p) {
            return Err(Error::from_reason("Silero failed to classify a PCM frame"));
        }
        Ok(p)
    }
}
impl Drop for Vad {
    fn drop(&mut self) {
        unsafe { asr_vad_free(self.0.as_ptr()) }
    }
}
