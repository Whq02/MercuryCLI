use super::*;
use crate::engine::{Abort, Vad};
use std::collections::VecDeque;
use std::sync::atomic::AtomicBool;
use std::thread::JoinHandle;
use std::time::Instant;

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
    initial_prompt: Option<String>,
    pauses: VecDeque<usize>,
    speech_since_pause: bool,
    quiet_frames: usize,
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
    fn commit(&mut self, cut: usize, complete: &AtomicU32) -> Result<()> {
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
            let tail = self
                .output
                .text
                .split_whitespace()
                .rev()
                .take(96)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join(" ");
            self.options.prompt = Some(match &self.initial_prompt {
                Some(prompt) => format!("{prompt} {tail}"),
                None => tail,
            });
        }
        self.pcm.drain(..cut);
        self.scores.drain(..cut / FRAME);
        self.offset += cut;
        self.heard = self.scores.iter().any(|p| *p >= 0.5);
        self.quiet = self.quiet.min(self.pcm.len());
        Ok(())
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
        let end = self.offset + self.pcm.len();
        if score >= 0.5 {
            self.speech_since_pause = true;
        }
        if score < 0.35 && frame.len() == FRAME {
            self.quiet_frames += 1;
        } else {
            self.quiet_frames = 0;
        }
        if self.speech_since_pause && self.quiet_frames >= 24 {
            self.pauses.push_back(end - 12 * FRAME);
            self.speech_since_pause = false;
        }
        let limit = window_size(&self.model);
        if end > limit {
            while let Some(pause) = self.pauses.pop_front() {
                self.commit(pause - self.offset, complete)?;
            }
            if self.pcm.len() > limit {
                let from = limit / (2 * FRAME);
                let to = (limit - 16000) / FRAME;
                let quietest = self.scores[from..to]
                    .iter()
                    .enumerate()
                    .min_by(|(_, a), (_, b)| a.total_cmp(b))
                    .unwrap()
                    .0;
                self.commit((from + quietest) * FRAME, complete)?;
            }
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
        } else if self.pcm.is_empty() || (self.offset > 0 && !self.heard) {
            self.output.samples = Some((self.offset + self.pcm.len()) as u32);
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
fn window_size(model: &Model) -> usize {
    if model.info.engine == "whisper" {
        30 * 16000
    } else {
        50 * 16000
    }
}

pub(super) fn batch(
    model: &Arc<Model>,
    pcm: &[u8],
    options: &TranscribeOptions,
) -> Result<TranscriptAnswer> {
    if pcm.len() / 2 <= window_size(model) {
        return model.decode(&samples(pcm), options, None);
    }
    let start = Instant::now();
    let ended = OnceLock::new();
    ended.set(start).unwrap();
    let mut answer = run(
        std::iter::once(pcm),
        model.clone(),
        options.clone(),
        Vad::load()?,
        Arc::new(AtomicBool::new(false)),
        Arc::new(AtomicU32::new(0)),
        Arc::new(ended),
    )?;
    answer.ms = start.elapsed().as_millis().min(u32::MAX as u128) as u32;
    answer.phrases = None;
    answer.samples = None;
    answer.tail_ready = None;
    Ok(answer)
}

pub(super) fn run<B: AsRef<[u8]>>(
    rx: impl IntoIterator<Item = B>,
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
        initial_prompt: options.prompt.clone(),
        pauses: VecDeque::new(),
        speech_since_pause: false,
        quiet_frames: 0,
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
        for b in bytes.as_ref().chunks_exact(2) {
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
