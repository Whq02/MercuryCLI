use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
mod engine;
mod stream;
mod window;
use engine::Model;

use mercury_boundary::{Guarded, export};
use napi::Task;
use napi::bindgen_prelude::*;

static MODELS: OnceLock<Mutex<HashMap<u32, Arc<Model>>>> = OnceLock::new();
static NEXT_HANDLE: AtomicU32 = AtomicU32::new(1);

fn models() -> &'static Mutex<HashMap<u32, Arc<Model>>> {
    MODELS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn model(handle: u32) -> Result<Arc<Model>> {
    let map = match models().lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    map.get(&handle)
        .cloned()
        .ok_or_else(|| Error::from_reason(format!("no loaded model with handle {handle}")))
}

#[export]
pub fn pack_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[export]
pub fn engine_version() -> String {
    engine::version()
}

#[export]
pub fn system_info() -> String {
    engine::system()
}

#[export(object)]
pub struct CpuFloorAnswer {
    pub arch: String,
    pub floor: String,
    pub met: bool,
    pub missing: Vec<String>,
}

#[export]
pub fn cpu_floor() -> CpuFloorAnswer {
    #[cfg(target_arch = "x86_64")]
    {
        let mut missing: Vec<String> = Vec::new();
        if !std::arch::is_x86_feature_detected!("avx2") {
            missing.push("avx2".to_string());
        }
        if !std::arch::is_x86_feature_detected!("fma") {
            missing.push("fma".to_string());
        }
        if !std::arch::is_x86_feature_detected!("f16c") {
            missing.push("f16c".to_string());
        }
        CpuFloorAnswer {
            arch: "x86_64".to_string(),
            floor: "AVX2, FMA and F16C".to_string(),
            met: missing.is_empty(),
            missing,
        }
    }
    #[cfg(target_arch = "aarch64")]
    {
        CpuFloorAnswer {
            arch: "aarch64".to_string(),
            floor: "NEON".to_string(),
            met: true,
            missing: Vec::new(),
        }
    }
    #[cfg(not(any(target_arch = "x86_64", target_arch = "aarch64")))]
    {
        CpuFloorAnswer {
            arch: std::env::consts::ARCH.to_string(),
            floor: "the architecture baseline".to_string(),
            met: true,
            missing: Vec::new(),
        }
    }
}

pub struct LoadTask {
    path: String,
    use_gpu: bool,
}

impl Task for LoadTask {
    type Output = u32;
    type JsValue = u32;

    fn compute(&mut self) -> Result<u32> {
        load(&self.path, self.use_gpu)
    }

    fn resolve(&mut self, _: Env, handle: u32) -> Result<u32> {
        Ok(handle)
    }
}

#[export(ts_return_type = "Promise<number>")]
pub fn load_model(path: String, use_gpu: Option<bool>) -> Result<AsyncTask<Guarded<LoadTask>>> {
    Ok(AsyncTask::new(Guarded(LoadTask {
        path,
        use_gpu: use_gpu.unwrap_or(true),
    })))
}

fn load(path: &str, gpu: bool) -> Result<u32> {
    let ctx = Model::load(path, gpu)?;
    let handle = NEXT_HANDLE.fetch_add(1, Ordering::SeqCst);
    let mut map = match models().lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    map.insert(handle, ctx);
    Ok(handle)
}

#[export(object)]
#[derive(Clone)]
pub struct ModelInfo {
    #[napi(ts_type = "'metal' | 'vulkan' | 'cpu'")]
    pub backend: String,
    #[napi(ts_type = "'whisper' | 'parakeet'")]
    pub engine: String,
    pub multilingual: bool,
    pub kind: String,
}

#[export]
pub fn model_info(handle: u32) -> Result<ModelInfo> {
    Ok(model(handle)?.info.clone())
}

#[export]
pub fn unload_model(handle: u32) -> Result<()> {
    let mut map = match models().lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    if map
        .get(&handle)
        .is_some_and(|m| m.streaming.load(Ordering::Acquire) > 0)
    {
        return Err(Error::from_reason(format!(
            "model {handle} still has an open ASR stream"
        )));
    }
    map.remove(&handle)
        .map(|_| ())
        .ok_or_else(|| Error::from_reason(format!("no loaded model with handle {handle}")))
}

#[export(object)]
#[derive(Default, Clone)]
pub struct TranscribeOptions {
    pub language: Option<String>,
    pub threads: Option<u32>,
    pub prompt: Option<String>,
}

#[export(object)]
pub struct TranscriptSegment {
    pub text: String,
    pub start_ms: f64,
    pub end_ms: f64,
}

#[export(object)]
pub struct TranscriptAnswer {
    pub phrases: Option<u32>,
    pub samples: Option<u32>,
    pub tail_ready: Option<bool>,
    pub text: String,
    pub ms: u32,
    pub language: String,
    pub segments: u32,
    pub timed_segments: Vec<TranscriptSegment>,
}

pub struct TranscribeTask {
    ctx: Arc<Model>,
    pcm: Vec<u8>,
    options: TranscribeOptions,
}

fn samples(pcm: &[u8]) -> Vec<f32> {
    pcm.chunks_exact(2)
        .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.)
        .collect()
}

impl Task for TranscribeTask {
    type Output = TranscriptAnswer;
    type JsValue = TranscriptAnswer;
    fn compute(&mut self) -> Result<TranscriptAnswer> {
        window::batch(&self.ctx, &self.pcm, &self.options)
    }
    fn resolve(&mut self, _: Env, answer: TranscriptAnswer) -> Result<TranscriptAnswer> {
        Ok(answer)
    }
}

#[export(ts_return_type = "Promise<TranscriptAnswer>")]
pub fn transcribe(
    handle: u32,
    pcm: Buffer,
    options: Option<TranscribeOptions>,
) -> Result<AsyncTask<Guarded<TranscribeTask>>> {
    if pcm.is_empty() || pcm.len() % 2 != 0 {
        return Err(Error::from_reason(
            "the take must carry complete s16le samples",
        ));
    }
    Ok(AsyncTask::new(Guarded(TranscribeTask {
        ctx: model(handle)?,
        pcm: pcm.to_vec(),
        options: options.unwrap_or_default(),
    })))
}
