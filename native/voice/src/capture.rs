use super::*;
use cpal::traits::{DeviceTrait, StreamTrait};
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use rtrb::{Producer, RingBuffer};
use std::sync::atomic::{AtomicBool, AtomicU8};
use std::sync::mpsc::Sender;
use std::thread::{self, JoinHandle};

pub type Output = ThreadsafeFunction<Buffer, (), Buffer, napi::Status, false>;
pub struct Take {
    control: Arc<AtomicU8>,
    pub errors: Arc<Mutex<StreamErrors>>,
    thread: JoinHandle<std::result::Result<Vec<u8>, String>>,
}

impl Take {
    pub fn signal(&self, cancel: bool) {
        self.control
            .store(if cancel { 2 } else { 1 }, Ordering::Release);
        self.thread.thread().unpark();
    }
    pub fn finish(self) -> Result<Vec<u8>> {
        self.thread
            .join()
            .map_err(|_| Error::from_reason("the capture worker panicked"))?
            .map_err(Error::from_reason)
    }
}

struct Input {
    sink: Producer<f32>,
    worker: thread::Thread,
    overflow: Arc<AtomicBool>,
    channels: usize,
}

impl Input {
    fn push<T: cpal::Sample>(&mut self, data: &[T])
    where
        f32: cpal::FromSample<T>,
    {
        for frame in data.chunks_exact(self.channels) {
            let mono = frame
                .iter()
                .map(|sample| f32::from_sample(*sample))
                .sum::<f32>()
                / self.channels as f32;
            if self.sink.push(mono).is_err() {
                self.overflow.store(true, Ordering::Release);
                break;
            }
        }
        self.worker.unpark();
    }
    fn stream<T: cpal::SizedSample>(
        mut self,
        device: &cpal::Device,
        config: &cpal::StreamConfig,
        errors: Arc<Mutex<StreamErrors>>,
    ) -> std::result::Result<cpal::Stream, String>
    where
        f32: cpal::FromSample<T>,
    {
        device
            .build_input_stream(
                config.clone(),
                move |data: &[T], _| self.push(data),
                move |error| record_stream_error(&errors, &error),
                None,
            )
            .map_err(|e| e.to_string())
    }
}

pub fn open(output: Option<Output>) -> Result<Take> {
    let control = Arc::new(AtomicU8::new(0));
    let flag = control.clone();
    let errors = Arc::new(Mutex::new(StreamErrors::default()));
    let sink = errors.clone();
    let (ready, wait) = mpsc::channel();
    let thread = thread::Builder::new()
        .name("mercury-capture".into())
        .spawn(move || run(output, flag, sink, ready))
        .map_err(|e| Error::from_reason(e.to_string()))?;
    let take = Take {
        control,
        errors,
        thread,
    };
    if wait.recv().is_err() {
        return Err(take.finish().err().unwrap_or_else(|| {
            Error::from_reason("the capture worker ended before opening the device")
        }));
    }
    Ok(take)
}

fn run(
    output: Option<Output>,
    control: Arc<AtomicU8>,
    errors: Arc<Mutex<StreamErrors>>,
    ready: Sender<()>,
) -> std::result::Result<Vec<u8>, String> {
    let device = cpal::default_host()
        .default_input_device()
        .ok_or("no default input device")?;
    let supported = device
        .default_input_config()
        .map_err(|e| format!("no default input config: {e}"))?;
    let rate = supported.sample_rate();
    let channels = supported.channels() as usize;
    if channels == 0 || rate == 0 {
        return Err("the input device has no audio channels or rate".into());
    }
    let mut resampler = crate::rate::Rate::new(rate)?;
    let (sink, mut source) = RingBuffer::new(rate as usize * 2);
    let overflow = Arc::new(AtomicBool::new(false));
    let input = Input {
        sink,
        worker: thread::current(),
        channels,
        overflow: overflow.clone(),
    };
    let format = supported.sample_format();
    let config = supported.into();
    let stream = match format {
        cpal::SampleFormat::F32 => input.stream::<f32>(&device, &config, errors),
        cpal::SampleFormat::I16 => input.stream::<i16>(&device, &config, errors),
        cpal::SampleFormat::U16 => input.stream::<u16>(&device, &config, errors),
        cpal::SampleFormat::I32 => input.stream::<i32>(&device, &config, errors),
        cpal::SampleFormat::U8 => input.stream::<u8>(&device, &config, errors),
        other => Err(format!("unsupported input sample format {other:?}")),
    }?;
    stream
        .play()
        .map_err(|e| format!("the input stream would not start: {e}"))?;
    ready.send(()).map_err(|e| e.to_string())?;
    let mut stream = Some(stream);
    let mut pcm = Vec::new();
    let (ack, done) = mpsc::channel();
    let mut emit = |bytes: Vec<u8>| -> std::result::Result<(), String> {
        if pcm.len() + bytes.len() > 16000 * 2 * 300 {
            return Err("the capture exceeds five minutes".into());
        }
        if let Some(cb) = output.as_ref() {
            for status in done.try_iter() {
                status?;
            }

            let ack = ack.clone();
            let status = cb.call_with_return_value(
                Buffer::from(bytes.clone()),
                ThreadsafeFunctionCallMode::NonBlocking,
                move |result, _| {
                    let _ = ack.send(result.map_err(|e| e.to_string()));
                    Ok(())
                },
            );
            if status != napi::Status::Ok {
                return Err(format!("the capture PCM consumer closed: {status}"));
            }
        }
        pcm.extend_from_slice(&bytes);
        Ok(())
    };
    let mut block = [0.; 1024];
    loop {
        match control.load(Ordering::Acquire) {
            2 => return Ok(Vec::new()),
            1 => {
                stream.take();
            }
            _ => {}
        }
        if overflow.load(Ordering::Acquire) {
            return Err(
                "capture ring overrun: the input worker could not keep up with the device".into(),
            );
        }
        while source.slots() > 0 {
            let (samples, _) = source.pop_partial_slice(&mut block);
            resampler.feed(samples, &mut emit)?;
        }
        if stream.is_none() {
            break;
        }
        thread::park();
    }
    resampler.finish(&mut emit)?;
    drop(emit);
    drop(ack);
    drop(output);
    for status in done {
        status?;
    }
    Ok(pcm)
}
