use rubato::{
    Resampler, SincFixedIn, SincInterpolationParameters, SincInterpolationType, WindowFunction,
};

pub struct Rate {
    filter: Option<SincFixedIn<f32>>,
    pending: Vec<f32>,
    discard: usize,
    received: usize,
    written: usize,
    hz: u32,
}

const BLOCK: usize = 1024;
const TARGET: u32 = 16_000;

impl Rate {
    pub fn new(hz: u32) -> Result<Self, String> {
        if hz == 0 {
            return Err("the capture device reported a zero sample rate".into());
        }
        let filter = if hz == TARGET {
            None
        } else {
            let params = SincInterpolationParameters {
                sinc_len: 128,
                f_cutoff: 0.94,
                interpolation: SincInterpolationType::Linear,
                oversampling_factor: 128,
                window: WindowFunction::BlackmanHarris2,
            };
            Some(
                SincFixedIn::new(TARGET as f64 / hz as f64, 1.0, params, BLOCK, 1)
                    .map_err(|e| e.to_string())?,
            )
        };
        let discard = filter.as_ref().map_or(0, Resampler::output_delay);
        Ok(Self {
            filter,
            discard,
            hz,
            received: 0,
            written: 0,
            pending: Vec::with_capacity(BLOCK),
        })
    }

    fn flush(
        &mut self,
        emit: &mut impl FnMut(Vec<u8>) -> Result<(), String>,
    ) -> Result<(), String> {
        let target = self.received as u64 * TARGET as u64 / self.hz as u64;
        let filtered;
        let values: &[f32] = if let Some(filter) = self.filter.as_mut() {
            filtered = filter
                .process(&[&self.pending], None)
                .map_err(|e| e.to_string())?;
            &filtered[0]
        } else {
            &self.pending
        };
        let skip = self.discard.min(values.len());
        self.discard -= skip;
        let count = (values.len() - skip).min(target as usize - self.written);
        if count > 0 {
            let mut bytes = Vec::with_capacity(count * 2);
            for &sample in &values[skip..skip + count] {
                bytes.extend_from_slice(
                    &((sample.clamp(-1., 1.) * 32767.).round() as i16).to_le_bytes(),
                );
            }
            self.written += count;
            emit(bytes)?;
        }
        self.pending.clear();
        Ok(())
    }

    pub fn feed(
        &mut self,
        mut data: &[f32],
        emit: &mut impl FnMut(Vec<u8>) -> Result<(), String>,
    ) -> Result<(), String> {
        while !data.is_empty() {
            let n = (BLOCK - self.pending.len()).min(data.len());
            self.pending.extend_from_slice(&data[..n]);
            self.received += n;
            data = &data[n..];
            if self.pending.len() == BLOCK {
                self.flush(emit)?;
            }
        }
        Ok(())
    }

    pub fn finish(
        &mut self,
        emit: &mut impl FnMut(Vec<u8>) -> Result<(), String>,
    ) -> Result<(), String> {
        let target = (self.received as u64 * TARGET as u64 / self.hz as u64) as usize;
        while self.written < target {
            self.pending.resize(BLOCK, 0.);
            self.flush(emit)?;
        }
        Ok(())
    }
}
