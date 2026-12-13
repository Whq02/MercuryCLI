use crate::{Frame, Line, Scene, mark::CHEVRON, platform::Letters, ui::Receipt};

#[derive(Clone, Copy)]
pub enum Face {
    Body,
    Strong,
    Failure,
    Shortcut,
}

const CREAM: u32 = 0xede8dd;
const RED: u32 = 0xdd4444;
const PAD: f64 = 32.;

impl Face {
    pub fn ink(self) -> [f64; 3] {
        let color = if matches!(self, Self::Failure) { RED } else { CREAM };
        [color >> 16, (color >> 8) & 255, color & 255].map(|n| n as f64 / 255.)
    }
}

pub struct Label<'a> {
    pub text: &'a str,
    pub face: Face,
    pub x: f64,
    pub center: f64,
    pub left: f64,
    pub right: f64,
    pub alpha: f64,
}

pub struct Painting {
    pub frame: Frame,
    pub x: f64,
    pub y: f64,
    pub scale: f64,
}

fn over(dst: &mut u32, rgb: u32, opacity: f64) {
    let a = (opacity.clamp(0., 1.) * 255.).round() as u32;
    if a == 0 {
        return;
    }
    let channel = |shift: u32| ((((rgb >> shift) & 255) * a + ((*dst >> shift) & 255) * (255 - a) + 127) / 255) << shift;
    *dst = (a + ((*dst >> 24) * (255 - a) + 127) / 255) << 24 | channel(16) | channel(8) | channel(0);
}

impl Painting {
    pub fn fade_in(&mut self, now: f64) -> bool {
        let t = (now / 0.18).clamp(0., 1.);
        if t >= 1. {
            return false;
        }
        self.opacity(t * t * (3. - 2. * t));
        true
    }

    fn opacity(&mut self, opacity: f64) {
        let factor = (opacity * 256.) as u32;
        for pixel in &mut self.frame.pixels {
            let rb = ((*pixel & 0x00ff00ff) * factor >> 8) & 0x00ff00ff;
            let ag = (((*pixel >> 8) & 0x00ff00ff) * factor) & 0xff00ff00;
            *pixel = rb | ag;
        }
    }

    fn shape(&mut self, rect: [f64; 4], radius: f64, color: u32, alpha: f64, glass: bool) {
        let [x, y, w, h] = rect;
        let pad = if glass { PAD } else { 1. };
        let scale = self.scale;
        let frame = &mut self.frame;
        let left = ((x - pad) * scale) as usize;
        let right = (((x + w + pad) * scale).ceil() as usize).min(frame.width);
        let top = ((y - pad) * scale) as usize;
        let bottom = (((y + h + pad) * scale).ceil() as usize).min(frame.height);
        let (cx, cy) = (x + w / 2., y + h / 2.);
        for row in top..bottom {
            let dy = ((row as f64 + 0.5) / scale - cy).abs() - h / 2. + radius;
            for col in left..right {
                let dx = ((col as f64 + 0.5) / scale - cx).abs() - w / 2. + radius;
                let distance = (dx.max(0.).powi(2) + dy.max(0.).powi(2)).sqrt() + dx.max(dy).min(0.) - radius;
                let coverage = (0.5 - distance * scale).clamp(0., 1.);
                let dest = &mut frame.pixels[row * frame.width + col];
                if glass && coverage < 1. {
                    let below = ((row as f64 / scale - cy) / (h / 2.)).clamp(-1., 1.);
                    let d = distance.max(0.);
                    let shadow = (0.23 + below * 0.15) * ((1. - d / PAD).max(0.).powi(2) + (1. - d / 8.).max(0.).powi(2) * 0.6);
                    over(dest, 0, shadow * alpha * (1. - coverage));
                }
                if coverage > 0. {
                    over(dest, color, coverage * alpha);
                    if glass && distance > -1. {
                        let edge = (0.5 + (distance + 0.5) * scale).clamp(0., 1.);
                        let light = if (row as f64 / scale) < y + 1. { 0.32 } else { 0.12 };
                        over(dest, 0xffffff, edge * light * coverage * alpha);
                    }
                }
            }
        }
    }

    fn pane(&mut self, rect: [f64; 4], radius: f64, alpha: f64) {
        self.shape(rect, radius, 0x141414, 0.91 * alpha, true);
    }

    fn fill(&mut self, rect: [f64; 4], r: f64, color: u32, opacity: f64) {
        self.shape(rect, r, color, opacity, false);
    }

    fn mark(&mut self, x: f64, cy: f64, opacity: f64) {
        for (index, &alpha) in CHEVRON.iter().enumerate() {
            if alpha == 0 {
                continue;
            }
            let col = index % 20;
            let row = index / 20;
            self.fill([x + col as f64 / 2., cy - 7.5 + row as f64 / 2., 0.5, 0.5], 0., RED, alpha as f64 / 255. * opacity);
        }
    }

    fn label(&mut self, text: &str, face: Face, x: f64, cy: f64, opacity: f64) {
        if opacity > 0. && !text.is_empty() {
            Letters::draw(&mut self.frame, self.scale, Label { text, face, x, center: cy, left: 0., right: 440. + 2. * PAD, alpha: opacity });
        }
    }

    fn stop(&mut self, cy: f64, pressed: f64) {
        let x = PAD + 362.;
        self.fill([x, cy - 16., 72., 32.], 16., 0xffffff, 0.09 + pressed * 0.1);
        self.fill([x + 11., cy - 5., 10., 10.], 2., RED, 1.);
        self.label("Stop", Face::Strong, x + 29., cy, 1.);
    }

    fn bubble(&mut self, (words, receipt): (&str, Receipt), y: f64, alpha: f64) -> Option<[f64; 4]> {
        let hint = match receipt {
            Receipt::Refused(_) => Some(("Not sent", Face::Failure)),
            Receipt::Pending(_) => Some(("Not confirmed", Face::Strong)),
            Receipt::Accepted | Receipt::Sending => None,
        };
        let hint_width = hint.map_or(0., |(text, face)| Letters::measure(text, face));
        let (limit, pad) = if hint.is_some() { (396. - hint_width, 38. + hint_width) } else { (360., 45.) };
        let text = clipped(words, limit);
        let w = Letters::measure(&text, Face::Body) + pad;
        let x = PAD + 220. - w / 2.;
        self.pane([x, y, w, 36.], 18., alpha);
        self.label(&text, Face::Body, x + 13., y + 18., alpha);
        if let Some((hint, face)) = hint {
            self.label(hint, face, x + w - 13. - hint_width, y + 18., alpha);
            return Some([self.x + x, self.y + y, w, 36.]);
        }
        if receipt == Receipt::Accepted {
            for (dx, dy) in [(4., 1.), (3., 2.), (0., 3.), (2., 3.), (1., 4.)] {
                self.fill([x + w - 23. + dx * 2., y + 13. + dy * 2., 2., 2.], 0., CREAM, 0.6 * alpha);
            }
        }
        None
    }

    fn field(&mut self, scene: &Scene, cy: f64, alpha: f64) {
        let x = PAD + 54.;
        self.fill([x, cy - 18., 300., 36.], 18., 0xffffff, 0.07 * alpha);
        let text = &scene.field.text;
        let selection = scene.field.selection();
        let left = x + 12.;
        let hint = scene.field.needs_edit().then_some("Edit to send");
        let end = if scene.field.over_limit { PAD + 292. } else { PAD + 316. };
        let right = end - hint.map_or(0., |words| 8. + Letters::measure(words, Face::Failure));
        let pos = |i| Letters::measure(&text[..i], Face::Body);
        let cursor = pos(scene.field.caret);
        let origin = left - (cursor - (right - left - 3.)).max(0.);
        if !selection.is_empty() {
            let a = (origin + pos(selection.start)).clamp(left, right);
            let b = (origin + pos(selection.end)).clamp(left, right);
            self.fill([a, cy - 10., b - a, 20.], 0., CREAM, 0.3 * alpha);
        }
        Letters::draw(&mut self.frame, self.scale, Label { text, face: Face::Body, x: origin, center: cy, left, right, alpha });
        self.fill([origin + cursor + 1., cy - 9.5, 1.5, 19.], 0., CREAM, alpha);
        if let Some(words) = hint {
            self.label(words, Face::Failure, right + 8., cy, alpha);
        }
        if scene.field.over_limit {
            self.fill([PAD + 307., cy - 7., 3., 9.], 1., RED, alpha);
            self.fill([PAD + 307., cy + 4., 3., 3.], 1., RED, alpha);
        }
        let cx = PAD + 336.;
        self.fill([cx - 15., cy - 15., 30., 30.], 15., CREAM, alpha * if text.trim().is_empty() || hint.is_some() { 0.42 } else { 1. });
        self.fill([cx - 0.75, cy - 5.5, 1.5, 11.], 0.75, 0, alpha);
        for i in -9i32..=9 {
            self.fill([cx + i as f64 * 0.5 - 0.75, cy - 5.75 + i.abs() as f64 * 0.5, 1.5, 1.5], 0.75, 0, alpha);
        }
    }

    fn messages(&mut self, blocks: &[Block], mut y: f64, top: f64, bottom: f64) {
        for block in blocks {
            let alpha = ((y - top).min(bottom - y - block.height) / 12.).clamp(0., 1.);
            let x = if block.mine { PAD + 422. - block.width - 26. } else { PAD + 18. };
            if block.mine {
                self.fill([x, y, block.width + 26., block.height], 18., 0xffffff, 0.11 * alpha);
            }
            if block.latest {
                self.mark(x, y + 10., alpha);
            }
            let offset = if block.mine {
                13.
            } else if block.latest {
                18.
            } else {
                0.
            };
            for (i, row) in block.rows.iter().enumerate() {
                self.label(
                    row,
                    Face::Body,
                    x + offset,
                    y + if block.mine { 18. } else { 10. } + 20. * i as f64,
                    alpha * if block.mine || block.latest { 1. } else { 0.6 },
                );
            }
            y += block.height + 10.;
        }
    }
}

fn flattened(text: &str) -> String {
    text.replace(['\r', '\n', '\t'], " ")
}

fn fits(text: &str, width: f64) -> usize {
    if Letters::measure(text, Face::Body) <= width {
        return text.len();
    }
    let offsets: Vec<_> = text.char_indices().map(|(i, _)| i).collect();
    let cut = offsets.partition_point(|&end| Letters::measure(&text[..end], Face::Body) <= width);
    offsets[cut.saturating_sub(1)]
}

fn clipped(text: &str, width: f64) -> String {
    let line = flattened(text);
    if Letters::measure(&line, Face::Body) <= width {
        return line;
    }
    let end = fits(&line, width - Letters::measure("…", Face::Body));
    format!("{}…", line[..end].trim_end())
}

struct Block {
    rows: Vec<String>,
    mine: bool,
    latest: bool,
    width: f64,
    height: f64,
}

impl Block {
    fn new(line: &Line, latest: bool) -> Self {
        let max = 347.
            - if line.mine {
                26.
            } else if latest {
                18.
            } else {
                0.
            };
        let text = flattened(&line.text);
        let cut = fits(&text, max);
        let rows = if cut == text.len() {
            vec![text]
        } else {
            let end = text[..cut].rfind(' ').filter(|&i| i > 0).unwrap_or(cut);
            vec![text[..end].to_owned(), clipped(text[end..].trim_start(), max)]
        };
        let width = rows.iter().map(|row| Letters::measure(row, Face::Body)).fold(0., f64::max);
        let height = rows.len() as f64 * 20. + if line.mine { 16. } else { 0. };
        Self { rows, mine: line.mine, latest, width, height }
    }
}

pub fn draw(scene: &mut Scene, now: f64) -> (Painting, Option<f64>) {
    let latest = scene.lines.iter().rposition(|line| !line.mine);
    let lines: Vec<_> = scene.lines.iter().enumerate().map(|(i, line)| Block::new(line, Some(i) == latest)).collect();
    let expansion = lines.iter().map(|b| b.height + 10.).sum::<f64>() + if lines.is_empty() { 0. } else { 20. };
    let next = scene.advance(now, expansion);
    let scale = scene.display.2;
    let rise = scene.fold.value.max(0.);
    let open = if expansion > 0. { (rise / expansion).clamp(0., 1.) } else { if scene.open { 1. } else { 0. } };
    let sent = scene.sent.value.clamp(0., 1.);
    let above = if scene.above { rise } else { 0. };
    let notice = scene.notice.value.clamp(0., 1.);
    let following = if sent > 0. && scene.outbox.latest().is_some() { 48. } else { 0. };
    let extra = following + if notice > 0. && scene.outbox.notice().is_some() { 48. } else { 0. };
    let base = PAD + above + if scene.above { extra } else { 0. };
    let width = ((440. + 2. * PAD) * scale).ceil() as usize;
    let height = ((44. + rise + extra + 2. * PAD) * scale).ceil() as usize;
    let frame = Frame { width, height, pixels: vec![0; width * height] };
    let mut p = Painting { frame, x: scene.x.value.round() - PAD, y: scene.y.value.round() - base, scale };
    let cy = base + 22.;
    p.pane([PAD, base - above, 440., 44. + rise], (22. + open * 2.).min((44. + rise) / 2.), 1.);
    let last = latest.map_or("", |i| scene.lines[i].text.as_str());
    if !scene.access {
        let first = base - above + 22.;
        p.mark(PAD + 16., first, 1.);
        p.label(&clipped(last, 384.), Face::Body, PAD + 38., first, 1.);
        p.label("Type to Mercury in the terminal.", Face::Body, PAD + 38., first + 24., 0.7 * ((rise - 16.) / 12.).clamp(0., 1.));
    } else {
        let resting = (1. - open * 2.).clamp(0., 1.);
        if resting > 0. {
            p.mark(PAD + 60., cy, resting);
            let hint = scene.trigger.hint();
            let keys = PAD + 350. - Letters::measure(hint, Face::Shortcut);
            p.label(&clipped(last, keys - PAD - 94.), Face::Body, PAD + 82., cy, resting);
            p.label(hint, Face::Shortcut, keys, cy, 0.6 * resting);
        }
        if open > 0. {
            p.field(scene, cy, (2. * open - 1.).clamp(0., 1.));
            let y = if scene.above { base - expansion + 18. } else { base + 56. };
            if scene.above {
                p.messages(&lines, y, base - rise, base);
            } else {
                p.messages(&lines, y, base + 44., base + 44. + rise);
            }
        }
        if scene.active {
            p.fill([PAD + 6., cy - 16., 44., 32.], 16., 0xffffff, 0.08);
            p.label("Off", Face::Strong, PAD + 28. - Letters::measure("Off", Face::Strong) / 2., cy, 0.9);
            p.stop(cy, scene.stop_ink.value.clamp(0., 1.));
        }
    }
    scene.retry_area = None;
    for (line, offset, alpha) in [(scene.outbox.latest(), 0., sent), (scene.outbox.notice(), following, notice)] {
        if let Some(line) = line && alpha > 0. {
            let y = if scene.above { base - rise - offset - 36. - 12. * alpha } else { base + 44. + rise + offset + 12. * alpha };
            if let Some(area) = p.bubble(line, y, alpha) {
                scene.retry_area = Some(area);
            }
        }
    }
    let opacity = if scene.active { 0.84 + scene.glow.value.clamp(0., 1.) * 0.16 } else { 0.55 };
    p.opacity(opacity);
    (p, next)
}
