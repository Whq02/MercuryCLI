use super::Bitmap;
use crate::{
    Frame,
    paint::{Face, Label},
};
use windows::{
    Win32::{
        Foundation::RECT,
        Graphics::{
            Direct2D::{Common::*, *},
            DirectWrite::*,
            Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM,
        },
        UI::WindowsAndMessaging::{NONCLIENTMETRICSW, SPI_GETNONCLIENTMETRICS, SystemParametersInfoW},
    },
    core::{PCWSTR, Result, w},
};

pub struct Letters {
    factory: IDWriteFactory,
    target: ID2D1DCRenderTarget,
    body: IDWriteTextFormat,
    strong: IDWriteTextFormat,
    shortcut: IDWriteTextFormat,
}

thread_local! { static SYSTEM: Result<Letters> = Letters::new(); }

impl Letters {
    fn new() -> Result<Self> {
        unsafe {
            let factory: IDWriteFactory = DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)?;
            let paint: ID2D1Factory = D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)?;
            let target = paint.CreateDCRenderTarget(&D2D1_RENDER_TARGET_PROPERTIES {
                r#type: D2D1_RENDER_TARGET_TYPE_SOFTWARE,
                pixelFormat: D2D1_PIXEL_FORMAT { format: DXGI_FORMAT_B8G8R8A8_UNORM, alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED },
                ..Default::default()
            })?;
            target.SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
            let mut metrics = NONCLIENTMETRICSW { cbSize: std::mem::size_of::<NONCLIENTMETRICSW>() as u32, ..Default::default() };
            let family = if SystemParametersInfoW(SPI_GETNONCLIENTMETRICS, metrics.cbSize, Some(std::ptr::from_mut(&mut metrics).cast()), Default::default())
                .is_ok()
                && metrics.lfMessageFont.lfFaceName[0] != 0
            {
                PCWSTR(metrics.lfMessageFont.lfFaceName.as_ptr())
            } else {
                w!("Segoe UI")
            };
            let style = |size, weight| -> Result<IDWriteTextFormat> {
                let text = factory.CreateTextFormat(family, None, weight, DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_STRETCH_NORMAL, size, w!(""))?;
                text.SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP)?;
                text.SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER)?;
                Ok(text)
            };
            Ok(Self {
                body: style(15., DWRITE_FONT_WEIGHT_NORMAL)?,
                strong: style(15., DWRITE_FONT_WEIGHT_SEMI_BOLD)?,
                shortcut: style(12., DWRITE_FONT_WEIGHT_SEMI_BOLD)?,
                factory,
                target,
            })
        }
    }

    pub fn available() -> bool {
        SYSTEM.with(Result::is_ok)
    }

    fn format(&self, face: Face) -> &IDWriteTextFormat {
        match face {
            Face::Body => &self.body,
            Face::Strong | Face::Failure => &self.strong,
            Face::Shortcut => &self.shortcut,
        }
    }

    pub fn measure(text: &str, face: Face) -> f64 {
        SYSTEM.with(|context| unsafe {
            let Ok(system) = context else { return 0. };
            let encoded: Vec<_> = text.encode_utf16().collect();
            let Ok(run) = system.factory.CreateTextLayout(&encoded, system.format(face), 100000., 22.) else {
                return 0.;
            };
            let mut metrics = DWRITE_TEXT_METRICS::default();
            if run.GetMetrics(&mut metrics).is_err() {
                return 0.;
            }
            metrics.widthIncludingTrailingWhitespace as f64
        })
    }

    pub fn draw(frame: &mut Frame, scale: f64, label: Label) {
        SYSTEM.with(|context| {
            if let Ok(system) = context {
                let _ = system.paint(frame, scale, label);
            }
        });
    }

    fn paint(&self, frame: &mut Frame, scale: f64, label: Label) -> Result<()> {
        unsafe {
            let top = ((label.center - 11.) * scale).floor().max(0.) as usize;
            let bottom = (((label.center + 11.) * scale).ceil() as usize).min(frame.height);
            let left = (label.left * scale).floor() as usize;
            let right = ((label.right * scale).ceil() as usize).min(frame.width);
            if top >= bottom || left >= right || label.alpha <= 0. || label.text.is_empty() {
                return Ok(());
            }
            let width = right - left;
            let height = bottom - top;
            let surface = Bitmap::new(width, height)?;
            self.target.BindDC(surface.dc, &RECT { left: 0, top: 0, right: width as i32, bottom: height as i32 })?;
            self.target.SetDpi(96. * scale as f32, 96. * scale as f32);
            let [r, g, b] = label.face.ink();
            let ink = self.target.CreateSolidColorBrush(&D2D1_COLOR_F { r: r as f32, g: g as f32, b: b as f32, a: 1. }, None)?;
            let rect = D2D_RECT_F {
                left: (label.x - left as f64 / scale) as f32,
                top: 0.,
                right: (width as f64 / scale) as f32,
                bottom: (height as f64 / scale) as f32,
            };
            let encoded: Vec<_> = label.text.encode_utf16().collect();
            self.target.BeginDraw();
            self.target.Clear(None);
            self.target.DrawText(
                &encoded,
                self.format(label.face),
                &rect,
                &ink,
                D2D1_DRAW_TEXT_OPTIONS_ENABLE_COLOR_FONT | D2D1_DRAW_TEXT_OPTIONS_CLIP,
                DWRITE_MEASURING_MODE_NATURAL,
            );
            self.target.EndDraw(None, None)?;
            let mask = std::slice::from_raw_parts(surface.data, width * height);
            let strength = (label.alpha.clamp(0., 1.) * 255.).round() as u32;
            for (i, &source) in mask.iter().enumerate() {
                let a = (source >> 24) * strength / 255;
                if a == 0 {
                    continue;
                }
                let target = &mut frame.pixels[(top + i / width) * frame.width + left + i % width];
                let channel = |shift: u32| (((((source >> shift) & 255) * strength + ((*target >> shift) & 255) * (255 - a) + 127) / 255).min(255)) << shift;
                *target = channel(0) | channel(8) | channel(16) | channel(24);
            }
            Ok(())
        }
    }
}
