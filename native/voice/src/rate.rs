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

#[cfg(test)]
mod tests {
    use super::*;
    fn tone(hz: u32, pitch: f32) -> Vec<f32> {
        let mut resampler = Rate::new(hz).unwrap();
        let mut pcm = Vec::new();
        let mut put = |part: Vec<u8>| {
            pcm.extend(
                part.chunks_exact(2)
                    .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0),
            );
            Ok(())
        };
        let values = (0..hz)
            .map(|i| (std::f32::consts::TAU * pitch * i as f32 / hz as f32).sin())
            .collect::<Vec<_>>();
        for chunk in values.chunks(137) {
            resampler.feed(chunk, &mut put).unwrap();
        }
        resampler.finish(&mut put).unwrap();
        assert_eq!(pcm.len(), 16000);
        pcm
    }
    #[test]
    fn rejects_aliases_and_preserves_voice_band_and_duration() {
        let rms = |v: Vec<f32>| (v[512..15488].iter().map(|v| v * v).sum::<f32>() / 14976.).sqrt();
        assert!(rms(tone(8_000, 1_000.)) > 0.69);
        for hz in [44100, 48000, 96000] {
            assert!(rms(tone(hz, 1000.)) > 0.69);
            assert!(rms(tone(hz, 12000.)) < 0.001);
        }
    }
}
