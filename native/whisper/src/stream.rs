use super::*;
use crate::engine::Vad;
use std::sync::{atomic::AtomicBool, mpsc};
use std::thread::JoinHandle;
use std::time::Instant;

#[export(object)]
pub struct StreamOptions {
    pub language: Option<String>,
    pub prompt: Option<String>,
}

struct Stream {
    released: Arc<OnceLock<Instant>>,
    _active: Active,
    tx: mpsc::Sender<Vec<u8>>,
    complete: Arc<AtomicU32>,
    cancel: Arc<AtomicBool>,
    bytes: usize,
    thread: JoinHandle<Result<TranscriptAnswer>>,
}
fn streams() -> &'static Mutex<HashMap<u32, Stream>> {
    static STREAMS: OnceLock<Mutex<HashMap<u32, Stream>>> = OnceLock::new();
    STREAMS.get_or_init(Default::default)
}

struct Active(Arc<Model>);
impl Drop for Active {
    fn drop(&mut self) {
        self.0.streaming.fetch_sub(1, Ordering::Release);
    }
}
pub struct OpenTask {
    model: Option<Active>,
    options: Option<StreamOptions>,
}
impl Task for OpenTask {
    type Output = u32;
    type JsValue = u32;
    fn compute(&mut self) -> Result<u32> {
        let options = self
            .options
            .take()
            .ok_or_else(|| Error::from_reason("stream already opened"))?;
        let active = self
            .model
            .take()
            .ok_or_else(|| Error::from_reason("stream already opened"))?;
        let vad = Vad::load()?;
        let model = active.0.clone();
        let opts = TranscribeOptions {
            language: options.language,
            prompt: options.prompt,
            threads: None,
        };
        let complete = Arc::new(AtomicU32::new(0));
        let count = complete.clone();
        let cancel = Arc::new(AtomicBool::new(false));
        let flag = cancel.clone();
        let released = Arc::new(OnceLock::new());
        let release = released.clone();
        let (tx, rx) = mpsc::channel();
        let thread = std::thread::Builder::new()
            .name("mercury-asr-phrases".into())
            .spawn(move || window::run(rx, model, opts, vad, flag, count, release))
            .map_err(|e| Error::from_reason(e.to_string()))?;
        let h = NEXT_HANDLE.fetch_add(1, Ordering::Relaxed);
        streams().lock().unwrap_or_else(|e| e.into_inner()).insert(
            h,
            Stream {
                _active: active,
                released,
                tx,
                complete,
                cancel,
                bytes: 0,
                thread,
            },
        );
        Ok(h)
    }
    fn resolve(&mut self, _: Env, out: u32) -> Result<u32> {
        Ok(out)
    }
}
#[export(ts_return_type = "Promise<number>")]
pub fn open_stream(handle: u32, options: StreamOptions) -> Result<AsyncTask<Guarded<OpenTask>>> {
    let model = model(handle)?;
    model.streaming.fetch_add(1, Ordering::AcqRel);
    Ok(AsyncTask::new(Guarded(OpenTask {
        model: Some(Active(model)),
        options: Some(options),
    })))
}
#[export]
pub fn feed_stream(handle: u32, pcm: Buffer) -> Result<()> {
    let mut guard = streams().lock().unwrap_or_else(|e| e.into_inner());
    let s = guard
        .get_mut(&handle)
        .ok_or_else(|| Error::from_reason(format!("no ASR stream with handle {handle}")))?;
    if pcm.len() % 2 != 0 {
        return Err(Error::from_reason(
            "feedStream needs complete s16le samples",
        ));
    }
    s.bytes = s
        .bytes
        .checked_add(pcm.len())
        .filter(|b| *b <= 16000 * 2 * 330)
        .ok_or_else(|| Error::from_reason("the ASR stream exceeded its native transport limit"))?;
    s.tx.send(pcm.to_vec())
        .map_err(|_| Error::from_reason("the ASR worker stopped; finishStream reports its error"))
}
fn remove(handle: u32) -> Result<Stream> {
    streams()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&handle)
        .ok_or_else(|| Error::from_reason(format!("no ASR stream with handle {handle}")))
}
#[export]
pub fn cancel_stream(handle: u32) -> Result<()> {
    let s = remove(handle)?;
    s.cancel.store(true, Ordering::Release);
    Ok(())
}
pub struct FinishTask {
    active: Option<Active>,
    result: Option<JoinHandle<Result<TranscriptAnswer>>>,
    phrases: u32,
}
impl Task for FinishTask {
    type Output = TranscriptAnswer;
    type JsValue = TranscriptAnswer;
    fn compute(&mut self) -> Result<TranscriptAnswer> {
        let mut answer = self
            .result
            .take()
            .ok_or_else(|| Error::from_reason("stream already finished"))?
            .join()
            .map_err(|_| Error::from_reason("the ASR worker panicked"))??;
        self.active.take();
        answer.phrases = Some(self.phrases);
        Ok(answer)
    }
    fn resolve(&mut self, _: Env, out: TranscriptAnswer) -> Result<TranscriptAnswer> {
        Ok(out)
    }
}
#[export(ts_return_type = "Promise<TranscriptAnswer>")]
pub fn finish_stream(handle: u32) -> Result<AsyncTask<Guarded<FinishTask>>> {
    let s = remove(handle)?;
    s.released.get_or_init(Instant::now);
    let phrases = s.complete.load(Ordering::Acquire);
    drop(s.tx);
    Ok(AsyncTask::new(Guarded(FinishTask {
        active: Some(s._active),
        result: Some(s.thread),
        phrases,
    })))
}
