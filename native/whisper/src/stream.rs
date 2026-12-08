use super::*;
use crate::engine::Abort;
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
            .spawn(move || run(rx, model, opts, vad, flag, count, release))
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

const FRAME: usize = 512;
const PAUSE: usize = 7 * FRAME;

struct Pending {
    samples: usize,
    stop: Arc<Abort>,
    job: JoinHandle<Result<(TranscriptAnswer, Instant)>>,
}
impl Pending {
    fn current(&self) -> bool {
        !self.stop.requested()
    }
    fn invalidate(&self) {
        self.stop.superseded.store(true, Ordering::Release);
    }
    fn result(self) -> Result<(TranscriptAnswer, Instant)> {
        self.job
            .join()
            .map_err(|_| Error::from_reason("the speculative decoder panicked"))?
    }
}
struct Window {
    released: Arc<OnceLock<Instant>>,
    model: Arc<Model>,
    options: TranscribeOptions,
    cancel: Arc<AtomicBool>,
    pcm: Vec<f32>,
    scores: Vec<f32>,
    offset: usize,
    voice: bool,
    heard: bool,
    quiet: usize,
    pending: Option<Pending>,
    output: TranscriptAnswer,
}
impl Window {
    fn abort(&self) -> Arc<Abort> {
        Arc::new(Abort {
            take: self.cancel.clone(),
            superseded: AtomicBool::new(false),
        })
    }
    fn start_decode(&mut self) -> Result<()> {
        if let Some(p) = self.pending.as_ref() {
            if p.current() || !p.job.is_finished() {
                return Ok(());
            }
        }
        let stop = self.abort();
        let flag = stop.clone();
        let model = self.model.clone();
        let opts = self.options.clone();
        let pcm = self.pcm.clone();
        let samples = pcm.len();
        let job = std::thread::Builder::new()
            .name("mercury-asr-preview".into())
            .spawn(move || {
                model
                    .decode(&pcm, &opts, Some(&flag))
                    .map(|r| (r, Instant::now()))
            })
            .map_err(|e| Error::from_reason(e.to_string()))?;
        self.pending = Some(Pending { stop, job, samples });
        Ok(())
    }
    fn append(&mut self, result: TranscriptAnswer, used: usize) {
        if !result.text.is_empty() {
            if !self.output.text.is_empty() {
                self.output.text.push(' ');
            }
            self.output.text.push_str(&result.text);
        }
        self.output.ms = result.ms;
        self.output.language = result.language;
        self.output.segments += result.segments;
        self.output.samples = Some((self.offset + used) as u32);
        for mut seg in result.timed_segments {
            seg.start_ms += self.offset as f64 / 16.;
            seg.end_ms += self.offset as f64 / 16.;
            self.output.timed_segments.push(seg);
        }
    }
    fn step(&mut self, frame: &[f32], score: f32, complete: &AtomicU32) -> Result<()> {
        self.pcm.extend_from_slice(frame);
        self.scores.push(score);
        self.voice = score >= if self.voice { 0.35 } else { 0.5 };
        if self.voice {
            self.heard = true;
            self.quiet = 0;
            if let Some(p) = self.pending.as_ref() {
                p.invalidate();
            }
        } else {
            self.quiet += frame.len();
        }
        let window = if self.model.info.engine == "whisper" {
            30 * 16000
        } else {
            50 * 16000
        };
        if self.pcm.len() > window {
            let start = (window - 5 * 16000) / FRAME;
            let tail = &self.scores[start..(window - 16000) / FRAME];
            let split = tail
                .windows(22)
                .rposition(|quiet| quiet.iter().all(|p| *p < 0.35))
                .map(|i| i + 11)
                .unwrap_or_else(|| {
                    tail.iter()
                        .enumerate()
                        .min_by(|(_, a), (_, b)| a.total_cmp(b))
                        .map_or(0, |(i, _)| i)
                });
            let cut = (start + split) * FRAME;
            if let Some(p) = self.pending.take() {
                p.invalidate();
                let _ = p.result();
            }
            let result = self
                .model
                .decode(&self.pcm[..cut], &self.options, Some(&self.abort()))?;
            self.append(result, cut);
            complete.fetch_add(1, Ordering::Release);
            if self.model.info.engine == "whisper" {
                self.options.prompt = Some(
                    self.output
                        .text
                        .split_whitespace()
                        .rev()
                        .take(96)
                        .collect::<Vec<_>>()
                        .into_iter()
                        .rev()
                        .collect::<Vec<_>>()
                        .join(" "),
                );
            }
            self.pcm.drain(..cut);
            self.scores.drain(..cut / FRAME);
            self.offset += cut;
            self.heard = self.scores.iter().any(|p| *p >= 0.5);
            self.quiet = self.quiet.min(self.pcm.len());
        }
        if self.heard && self.quiet >= PAUSE && self.released.get().is_none() {
            self.start_decode()?;
        }
        Ok(())
    }
    fn finish(mut self) -> Result<TranscriptAnswer> {
        if self.cancel.load(Ordering::Acquire) {
            return Err(Error::from_reason("ASR stream cancelled"));
        }
        let pending = match self.pending.take() {
            Some(p) if !p.current() => {
                let _ = p.result();
                None
            }
            other => other,
        };
        let (result, n, ready) = if let Some(p) = pending {
            let n = p.samples;
            let (mut result, completed) = p.result()?;
            let release = self.released.get().copied().unwrap_or(completed);
            let ready = completed <= release;
            result.ms = if ready {
                0
            } else {
                completed.duration_since(release).as_millis() as u32
            };
            (result, n, ready)
        } else if self.pcm.is_empty() {
            self.output.tail_ready = Some(false);
            return Ok(self.output);
        } else {
            (
                self.model
                    .decode(&self.pcm, &self.options, Some(&self.abort()))?,
                self.pcm.len(),
                false,
            )
        };
        self.append(result, n);
        self.output.tail_ready = Some(ready);
        Ok(self.output)
    }
}
fn run(
    rx: mpsc::Receiver<Vec<u8>>,
    model: Arc<Model>,
    options: TranscribeOptions,
    mut vad: Vad,
    cancel: Arc<AtomicBool>,
    complete: Arc<AtomicU32>,
    released: Arc<OnceLock<Instant>>,
) -> Result<TranscriptAnswer> {
    let mut window = Window {
        released,
        model,
        options,
        cancel,
        pcm: Vec::new(),
        scores: Vec::new(),
        offset: 0,
        voice: false,
        heard: false,
        quiet: 0,
        pending: None,
        output: TranscriptAnswer {
            phrases: Some(0),
            samples: Some(0),
            tail_ready: Some(false),
            text: String::new(),
            ms: 0,
            language: String::new(),
            segments: 0,
            timed_segments: Vec::new(),
        },
    };
    let mut frame = [0.; FRAME];
    let mut filled = 0;
    for bytes in rx {
        for b in bytes.chunks_exact(2) {
            frame[filled] = i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.;
            filled += 1;
            if filled == FRAME {
                if window.cancel.load(Ordering::Acquire) {
                    return Err(Error::from_reason("ASR stream cancelled"));
                }
                window.step(&frame, vad.probability(&frame)?, &complete)?;
                filled = 0;
            }
        }
    }
    if filled > 0 {
        frame[filled..].fill(0.);
        window.step(&frame[..filled], vad.probability(&frame)?, &complete)?;
    }
    window.finish()
}
