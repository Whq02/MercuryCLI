use super::*;
use crate::engine::Vad;
use std::collections::VecDeque;
use std::sync::{atomic::AtomicBool, mpsc};
use std::thread::JoinHandle;

#[export(object)]
pub struct StreamOptions {
    pub language: Option<String>,
    pub prompt: Option<String>,
}

struct Stream {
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
        let (tx, rx) = mpsc::channel();
        let thread = std::thread::Builder::new()
            .name("mercury-asr-phrases".into())
            .spawn(move || {
                let _active = active;
                run(rx, model, opts, vad, flag, count)
            })
            .map_err(|e| Error::from_reason(e.to_string()))?;
        let h = NEXT_HANDLE.fetch_add(1, Ordering::Relaxed);
        streams().lock().unwrap_or_else(|e| e.into_inner()).insert(
            h,
            Stream {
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
        .filter(|b| *b <= 16000 * 2 * 300)
        .ok_or_else(|| Error::from_reason("the ASR stream exceeds five minutes"))?;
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
    let phrases = s.complete.load(Ordering::Acquire);
    drop(s.tx);
    Ok(AsyncTask::new(Guarded(FinishTask {
        result: Some(s.thread),
        phrases,
    })))
}

const FRAME: usize = 512;
struct Phrases {
    leading: VecDeque<f32>,
    active: Vec<f32>,
    consumed: usize,
    start: usize,
    silence: usize,
    answer: TranscriptAnswer,
}
impl Phrases {
    fn frame(
        &mut self,
        frame: &[f32],
        speech: bool,
        model: &Model,
        opts: &TranscribeOptions,
    ) -> Result<bool> {
        if self.active.is_empty() && !speech {
            self.leading.extend(frame);
            while self.leading.len() > 4 * FRAME {
                self.leading.pop_front();
            }
        } else {
            if self.active.is_empty() {
                self.start = self.consumed - self.leading.len();
                self.active.extend(self.leading.drain(..));
            }
            self.active.extend_from_slice(frame);
            self.silence = if speech {
                0
            } else {
                self.silence + frame.len()
            };
        }
        self.consumed += frame.len();
        if self.silence >= 4800 {
            self.decode(model, opts)?;
            return Ok(true);
        }
        Ok(false)
    }
    fn decode(&mut self, model: &Model, opts: &TranscribeOptions) -> Result<()> {
        let duration = self.active.len();
        if duration == 0 {
            self.answer.ms = 0;
            return Ok(());
        }
        if model.info.engine == "whisper" {
            self.active.resize(duration.max(17600), 0.);
        }
        let result = model.decode(&self.active, opts)?;
        self.active.clear();
        self.silence = 0;
        if !result.text.is_empty() {
            if !self.answer.text.is_empty() {
                self.answer.text.push(' ');
            }
            self.answer.text.push_str(&result.text);
        }
        self.answer.segments += result.segments;
        for mut seg in result.timed_segments {
            seg.start_ms = (self.start as f64 / 16.) + seg.start_ms.min(duration as f64 / 16.);
            seg.end_ms = (self.start as f64 / 16.) + seg.end_ms.min(duration as f64 / 16.);
            self.answer.timed_segments.push(seg);
        }
        self.answer.ms = result.ms;
        self.answer.language = result.language;
        Ok(())
    }
}
fn run(
    rx: mpsc::Receiver<Vec<u8>>,
    model: Arc<Model>,
    opts: TranscribeOptions,
    mut vad: Vad,
    cancel: Arc<AtomicBool>,
    complete: Arc<AtomicU32>,
) -> Result<TranscriptAnswer> {
    let mut phrases = Phrases {
        leading: VecDeque::new(),
        active: Vec::new(),
        consumed: 0,
        start: 0,
        silence: 0,
        answer: TranscriptAnswer {
            text: String::new(),
            ms: 0,
            language: String::new(),
            segments: 0,
            timed_segments: Vec::new(),
            phrases: Some(0),
        },
    };
    let mut frame = [0.; FRAME];
    let mut filled = 0;
    for bytes in rx {
        for b in bytes.chunks_exact(2) {
            frame[filled] = i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.;
            filled += 1;
            if filled == FRAME {
                if cancel.load(Ordering::Acquire) {
                    return Err(Error::from_reason("ASR stream cancelled"));
                }
                if phrases.frame(&frame, vad.speech(&frame)?, &model, &opts)? {
                    complete.fetch_add(1, Ordering::Release);
                }
                filled = 0;
            }
        }
    }
    if cancel.load(Ordering::Acquire) {
        return Err(Error::from_reason("ASR stream cancelled"));
    }
    if filled > 0 {
        frame[filled..].fill(0.);
        phrases.frame(&frame[..filled], vad.speech(&frame)?, &model, &opts)?;
    }
    phrases.decode(&model, &opts)?;
    Ok(phrases.answer)
}
