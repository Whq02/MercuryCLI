use super::*;
use crate::engine::{Abort, Vad};
use std::collections::VecDeque;
use std::sync::atomic::AtomicBool;
use std::thread::JoinHandle;
use std::time::Instant;

const FRAME: usize = 512;
const PAUSE: usize = 7 * FRAME;

struct Pending {
    stop: Arc<Abort>,
    job: JoinHandle<Result<Preview>>,
}
impl Pending {
    fn current(&self) -> bool {
        !self.stop.requested()
    }
    fn invalidate(&self) {
        self.stop.superseded.store(true, Ordering::Release);
    }
    fn result(self) -> Result<Preview> {
        self.job
            .join()
            .map_err(|_| Error::from_reason("the speculative decoder panicked"))?
    }
}
fn marker_only(mut text: &str) -> bool {
    loop {
        text = text.trim_start();
        if text.is_empty() {
            return true;
        }
        if let Some((name, rest)) = text.strip_prefix('[').and_then(|s| s.split_once(']')) {
            let special = name
                .strip_prefix('_')
                .and_then(|s| s.strip_suffix('_'))
                .is_some_and(|s| {
                    !s.is_empty() && s.bytes().all(|b| b == b'_' || b.is_ascii_uppercase())
                });
            if special
                || matches!(
                    name,
                    "BLANK_AUDIO" | "MUSIC" | "NOISE" | "SILENCE" | "INAUDIBLE"
                )
            {
                text = rest;
                continue;
            }
        } else if let Some((name, rest)) = text.strip_prefix('(').and_then(|s| s.split_once(')')) {
            if ["silence", "music", "noise", "inaudible"]
                .iter()
                .any(|s| name.eq_ignore_ascii_case(s))
            {
                text = rest;
                continue;
            }
        }
        return false;
    }
}

struct Preview {
    samples: usize,
    answer: TranscriptAnswer,
    completed: Instant,
}
impl Preview {
    fn resolve<E>(
        self,
        pcm: &[f32],
        released: Option<Instant>,
        decode: impl FnOnce(&[f32]) -> std::result::Result<TranscriptAnswer, E>,
    ) -> std::result::Result<(TranscriptAnswer, usize, bool), E> {
        if self.samples < pcm.len() && marker_only(&self.answer.text) {
            return Ok((decode(pcm)?, pcm.len(), false));
        }
        let release = released.unwrap_or(self.completed);
        let ready = self.completed <= release;
        let mut result = self.answer;
        result.ms = self
            .completed
            .saturating_duration_since(release)
            .as_millis() as u32;
        Ok((result, self.samples, ready))
    }
}
struct Window {
    released: Arc<OnceLock<Instant>>,
    model: Arc<Model>,
    options: TranscribeOptions,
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
                    .map(|answer| Preview {
                        answer,
                        samples,
                        completed: Instant::now(),
                    })
            })
            .map_err(|e| Error::from_reason(e.to_string()))?;
        self.pending = Some(Pending { stop, job });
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
        self.pcm.drain(..cut);
        self.scores.drain(..cut / FRAME);
        self.offset += cut;
        self.heard = self.scores.iter().any(|p| *p >= 0.5);
        self.quiet = self.quiet.min(self.pcm.len());
        Ok(())
    }
    fn accept(
        &mut self,
        frame: &[f32; FRAME],
        len: usize,
        vad: &mut Vad,
        complete: &AtomicU32,
    ) -> Result<()> {
        if self.model.info.engine == "whisper" && self.pcm.len() + len > window_size(&self.model) {
            if let Some(p) = self.pending.take() {
                p.invalidate();
                let _ = p.result();
            }
            self.pcm.extend_from_slice(&frame[..len]);
            return Ok(());
        }
        self.step(&frame[..len], vad.probability(frame)?, complete)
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
            p.result()?
                .resolve(&self.pcm, self.released.get().copied(), |pcm| {
                    self.model.decode(pcm, &self.options, Some(&self.abort()))
                })?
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
    if model.info.engine == "whisper" || pcm.len() / 2 <= window_size(model) {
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
                window.accept(&frame, FRAME, &mut vad, &complete)?;
                filled = 0;
            }
        }
    }
    if filled > 0 {
        frame[filled..].fill(0.);
        window.accept(&frame, filled, &mut vad, &complete)?;
    }
    window.finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn answer(text: &str) -> TranscriptAnswer {
        TranscriptAnswer {
            text: text.into(),
            ms: 17,
            segments: u32::from(!text.is_empty()),
            language: "en".into(),
            timed_segments: vec![],
            phrases: None,
            samples: None,
            tail_ready: None,
        }
    }
    fn preview(n: usize, text: &str) -> Preview {
        Preview {
            samples: n,
            answer: answer(text),
            completed: Instant::now(),
        }
    }
    #[test]
    fn empty_prefix_never_answers_for_unexamined_speech() {
        let full = [0., 0., 0.5, -0.5];
        for preview in [
            "",
            " [BLANK_AUDIO] ",
            "[MUSIC](Silence)[_NO_SPEECH_]",
            "(inaudible)",
        ] {
            let (r, n, ready) = self::preview(2, preview)
                .resolve::<std::convert::Infallible>(&full, Some(Instant::now()), |pcm| {
                    assert_eq!(pcm, &full);
                    Ok(answer("examined the window"))
                })
                .unwrap();
            assert_eq!(
                (r.text.as_str(), n, ready, r.ms),
                ("examined the window", 4, false, 17)
            );
        }
    }
    #[test]
    fn usable_preview_and_complete_silence_do_not_decode_twice() {
        for (n, text) in [
            (2, "a word"),
            (2, "[MUSIC] a word"),
            (2, "(a word)"),
            (2, "[word]"),
            (4, ""),
            (4, "[SILENCE]"),
        ] {
            let (r, used, ready) = preview(n, text)
                .resolve::<std::convert::Infallible>(&[0.; 4], Some(Instant::now()), |_| {
                    panic!("unexpected full decode")
                })
                .unwrap();
            assert_eq!((r.text.as_str(), used, ready, r.ms), (text, n, true, 0));
        }
    }
}
