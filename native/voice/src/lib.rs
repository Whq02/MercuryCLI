use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, OnceLock};
mod capture;
mod rate;
use capture::{Output, Source, Take};

use cpal::Sample;
use cpal::traits::{DeviceTrait, HostTrait};
use mercury_boundary::{Guarded, export};
use napi::Task;
use napi::bindgen_prelude::*;

#[derive(Default, Clone)]
struct StreamErrors {
    transient: u32,
    last_transient: Option<String>,
    fatal: Option<String>,
}

#[export(object)]
pub struct CaptureErrors {
    pub transient: u32,
    pub last_transient: Option<String>,
    pub fatal: Option<String>,
}

impl From<StreamErrors> for CaptureErrors {
    fn from(errors: StreamErrors) -> Self {
        CaptureErrors {
            transient: errors.transient,
            last_transient: errors.last_transient,
            fatal: errors.fatal,
        }
    }
}

static TAKES: OnceLock<Mutex<HashMap<u32, Take>>> = OnceLock::new();
static CLOSED_ERRORS: OnceLock<Mutex<HashMap<u32, StreamErrors>>> = OnceLock::new();
static NEXT_HANDLE: AtomicU32 = AtomicU32::new(1);

fn takes() -> &'static Mutex<HashMap<u32, Take>> {
    TAKES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn closed_errors() -> &'static Mutex<HashMap<u32, StreamErrors>> {
    CLOSED_ERRORS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn record_stream_error(errors: &Arc<Mutex<StreamErrors>>, error: &cpal::Error) {
    let mut guard = match errors.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    if error.kind() == cpal::ErrorKind::Xrun {
        guard.transient = guard.transient.saturating_add(1);
        guard.last_transient = Some(error.to_string());
    } else {
        guard.fatal = Some(error.to_string());
    }
}

fn snapshot_errors(errors: &Arc<Mutex<StreamErrors>>) -> StreamErrors {
    match errors.lock() {
        Ok(guard) => guard.clone(),
        Err(poisoned) => poisoned.into_inner().clone(),
    }
}

#[export]
pub fn pack_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[export]
pub fn list_input_devices() -> Vec<String> {
    let host = cpal::default_host();
    match host.input_devices() {
        Ok(devices) => devices.filter_map(|device| device_name(&device)).collect(),
        Err(_) => Vec::new(),
    }
}

#[export]
pub fn default_input_device() -> Option<String> {
    cpal::default_host()
        .default_input_device()
        .and_then(|device| device_name(&device))
}

fn device_name(device: &cpal::Device) -> Option<String> {
    device
        .description()
        .ok()
        .map(|description| description.name().to_string())
}

pub struct StartTask(Option<(Option<Output>, Source)>);

impl Task for StartTask {
    type Output = u32;
    type JsValue = u32;
    fn compute(&mut self) -> Result<u32> {
        let (output, source) = self
            .0
            .take()
            .ok_or_else(|| Error::from_reason("capture already started"))?;
        open_take(output, source)
    }
    fn resolve(&mut self, _: Env, handle: u32) -> Result<u32> {
        Ok(handle)
    }
}

#[export(ts_return_type = "Promise<number>")]
pub fn start_capture(
    #[napi(ts_arg_type = "(pcm: Buffer) => void")] on_pcm: Option<Output>,
) -> AsyncTask<Guarded<StartTask>> {
    AsyncTask::new(Guarded(StartTask(Some((on_pcm, Source::Microphone)))))
}

#[cfg(feature = "fixture")]
#[export(ts_return_type = "Promise<number>")]
pub fn start_fixture_capture(
    pcm: Buffer,
    rate: u32,
    channels: u32,
    #[napi(ts_arg_type = "(pcm: Buffer) => void")] on_pcm: Option<Output>,
) -> Result<AsyncTask<Guarded<StartTask>>> {
    if !(8000..=192000).contains(&rate)
        || !(1..=8).contains(&channels)
        || pcm.len() % (2 * channels as usize) != 0
    {
        return Err(Error::from_reason(
            "fixture requires complete interleaved s16le frames",
        ));
    }
    Ok(AsyncTask::new(Guarded(StartTask(Some((
        on_pcm,
        Source::Fixture {
            pcm: pcm
                .chunks_exact(2)
                .map(|p| i16::from_le_bytes([p[0], p[1]]))
                .collect(),
            rate,
            channels: channels as usize,
        },
    ))))))
}

fn open_take(output: Option<Output>, source: Source) -> Result<u32> {
    let take = capture::open(output, source)?;
    let handle = NEXT_HANDLE.fetch_add(1, Ordering::Relaxed);
    takes()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(handle, take);
    Ok(handle)
}

#[export]
pub fn capture_errors(handle: u32) -> Result<CaptureErrors> {
    let map = match takes().lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    let take = map
        .get(&handle)
        .ok_or_else(|| Error::from_reason(format!("no capture with handle {handle}")))?;
    Ok(snapshot_errors(&take.errors).into())
}

#[export]
pub fn last_capture_errors(handle: u32) -> Option<CaptureErrors> {
    let map = match closed_errors().lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    map.get(&handle).cloned().map(Into::into)
}

fn remember_closed_errors(handle: u32, errors: &Arc<Mutex<StreamErrors>>) {
    let mut map = match closed_errors().lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    if map.len() >= 64 {
        let oldest = map.keys().min().copied();
        if let Some(key) = oldest {
            map.remove(&key);
        }
    }
    map.insert(handle, snapshot_errors(errors));
}

fn close_take(handle: u32, cancel: bool) -> Result<Take> {
    let take = {
        let mut map = match takes().lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        map.remove(&handle)
    }
    .ok_or_else(|| Error::from_reason(format!("no capture with handle {handle}")))?;
    take.signal(cancel);
    Ok(take)
}

pub struct StopTask(u32);

impl Task for StopTask {
    type Output = Vec<u8>;
    type JsValue = Buffer;
    fn compute(&mut self) -> Result<Vec<u8>> {
        finish_take(self.0)
    }
    fn resolve(&mut self, _: Env, pcm: Vec<u8>) -> Result<Buffer> {
        Ok(Buffer::from(pcm))
    }
}

#[export(ts_return_type = "Promise<Buffer>")]
pub fn stop_capture(handle: u32) -> AsyncTask<Guarded<StopTask>> {
    AsyncTask::new(Guarded(StopTask(handle)))
}

fn finish_take(handle: u32) -> Result<Vec<u8>> {
    let take = close_take(handle, false)?;
    let errors = take.errors.clone();
    let result = take.finish();
    remember_closed_errors(handle, &errors);
    result
}

#[export]
pub fn cancel_capture(handle: u32) -> Result<()> {
    let take = close_take(handle, true)?;
    remember_closed_errors(handle, &take.errors);
    Ok(())
}
