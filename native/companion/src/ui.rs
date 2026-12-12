use crate::{Event, Line, Request, TEXT_LIMIT};

#[derive(Clone, Copy, PartialEq)]
pub enum Trigger {
    Option,
    Control,
    None,
}

impl Trigger {
    pub fn for_choice(choice: Option<&str>) -> Self {
        match choice {
            Some("ctrl") => Self::Control,
            Some("option") if cfg!(target_os = "macos") => Self::Option,
            None => {
                if cfg!(windows) {
                    Self::Control
                } else {
                    Self::Option
                }
            }
            _ => Self::None,
        }
    }

    pub fn hint(self) -> &'static str {
        match self {
            Self::Option => "⌥⌥",
            Self::Control => {
                if cfg!(windows) {
                    "Ctrl Ctrl"
                } else {
                    "⌃⌃"
                }
            }
            Self::None => "",
        }
    }
}

pub enum Action {
    Left,
    Right,
    Home,
    End,
}
pub enum Key {
    Text(String),
    Backspace,
    Delete,
    Move(Action, bool),
    All,
    Send,
    Close,
}
pub enum Input {
    Modifier(Trigger, u16, bool),
    Key(Key),
    Other,
    Down(Point),
    Move(Point),
    Up(Point),
}

#[derive(Default)]
pub struct Field {
    pub text: String,
    pub caret: usize,
    anchor: usize,
}

impl Field {
    pub fn selection(&self) -> std::ops::Range<usize> {
        self.anchor.min(self.caret)..self.anchor.max(self.caret)
    }

    fn adjacent(&self, direction: Action) -> usize {
        match direction {
            Action::Left => self.text[..self.caret].char_indices().next_back().map_or(0, |(i, _)| i),
            Action::Right => self.text[self.caret..].chars().next().map_or(self.caret, |ch| self.caret + ch.len_utf8()),
            Action::Home => 0,
            Action::End => self.text.len(),
        }
    }

    pub fn edit(&mut self, key: Key) {
        let mut range = self.selection();
        let text = match key {
            Key::All => {
                self.anchor = 0;
                self.caret = self.text.len();
                return;
            }
            Key::Move(direction, extend) => {
                self.caret = match direction {
                    Action::Left if !extend && !range.is_empty() => range.start,
                    Action::Right if !extend && !range.is_empty() => range.end,
                    other => self.adjacent(other),
                };
                if !extend {
                    self.anchor = self.caret;
                }
                return;
            }
            Key::Backspace => {
                if range.is_empty() {
                    range.start = self.adjacent(Action::Left);
                }
                String::new()
            }
            Key::Delete => {
                if range.is_empty() {
                    range.end = self.adjacent(Action::Right);
                }
                String::new()
            }
            Key::Text(text) if !text.is_empty() => text,
            _ => return,
        };
        if self.text.len() - range.len() + text.len() > TEXT_LIMIT {
            return;
        }
        self.caret = range.start + text.len();
        self.anchor = self.caret;
        self.text.replace_range(range, &text);
    }
}

#[derive(Default)]
struct Shortcut {
    repeated: bool,
    down: Option<(u16, f64)>,
    first: Option<(u16, f64)>,
}

impl Shortcut {
    fn pressed(&mut self, code: u16, down: bool, now: f64) -> bool {
        if down {
            if self.down.is_some() {
                self.repeated = true;
                self.first = None;
            } else {
                self.down = Some((code, now));
            }
        } else if self.repeated {
            *self = Self::default();
        } else if self.down.take().is_some_and(|(key, t)| code == key && now - t <= 0.25) {
            if self.first.take().is_some_and(|(key, t)| key == code && now - t <= 0.36) {
                return true;
            }
            self.first = Some((code, now));
        } else {
            self.first = None;
        }
        false
    }
}

#[derive(Clone, Copy, Default, Debug)]
pub struct Point(pub f64, pub f64);

pub struct Glide {
    pub value: f64,
    velocity: f64,
    pub target: f64,
}

impl Glide {
    fn at(value: f64) -> Self {
        Self { value, velocity: 0., target: value }
    }
    fn advance(&mut self, dt: f64, rate: f64) -> bool {
        let gap = self.value - self.target;
        if gap.abs() < 0.002 && self.velocity.abs() < 0.02 {
            *self = Self::at(self.target);
            return false;
        }
        let fade = (-rate * dt).exp();
        let frequency = rate * 0.72;
        let (sin, cos) = (frequency * dt).sin_cos();
        let b = (self.velocity + rate * gap) / frequency;
        let relative = gap * cos + b * sin;
        self.value = self.target + fade * relative;
        self.velocity = fade * (frequency * (b * cos - gap * sin) - rate * relative);
        true
    }
}

pub struct Pending {
    id: u64,
    pub text: String,
    pub accepted: bool,
    until: f64,
}
struct Press {
    at: Point,
    origin: Point,
    last: f64,
    dragged: bool,
    target: Target,
}
#[derive(Clone, Copy, PartialEq)]
enum Target {
    Stop,
    Send,
    Bar,
}

pub struct Scene {
    pub trigger: Trigger,
    pub changed: bool,
    pub display: (f64, f64, f64),
    pub x: Glide,
    pub y: Glide,
    pub above: bool,
    pub fold: Glide,
    pub glow: Glide,
    pub sent: Glide,
    pub stop_ink: Glide,
    pub open: bool,
    pub active: bool,
    pub access: bool,
    pub field: Field,
    pub lines: Vec<Line>,
    pub pending: Option<Pending>,
    pub events: Vec<Event>,
    home: Point,
    last_id: u64,
    shortcut: Shortcut,
    press: Option<Press>,
    last_pointer: Option<Point>,
    last_tick: f64,
}

const WIDTH: f64 = 440.;
const HEIGHT: f64 = 44.;

fn dock(display: (f64, f64, f64), edge: &str, fraction: f64) -> Point {
    let (w, h, _) = display;
    let x = (w * fraction).clamp(16. + WIDTH / 2., w - 16. - WIDTH / 2.) - WIDTH / 2.;
    let y = (h * fraction).clamp(66., h - 52.) - HEIGHT / 2.;
    match edge {
        "top" => Point(x, 44.),
        "left" => Point(16., y),
        "right" => Point(w - 16. - WIDTH, y),
        _ => Point(x, h - 30. - HEIGHT),
    }
}

impl Scene {
    pub fn new(display: (f64, f64, f64), edge: &str, fraction: f64, access: bool) -> Self {
        let home = dock(display, edge, fraction);
        Self {
            trigger: Trigger::for_choice(None),
            changed: true,
            display,
            x: Glide::at(home.0),
            y: Glide::at(home.1),
            above: home.1 > 316.,
            fold: Glide::at(0.),
            glow: Glide::at(0.),
            sent: Glide::at(0.),
            stop_ink: Glide::at(0.),
            open: false,
            active: true,
            access,
            field: Field::default(),
            lines: Vec::new(),
            pending: None,
            events: Vec::new(),
            home,
            last_id: 0,
            shortcut: Shortcut::default(),
            press: None,
            last_pointer: None,
            last_tick: 0.,
        }
    }

    fn editing(&mut self, open: bool) {
        if open == self.open {
            return;
        }
        self.open = open;
        self.events.push(Event::Editing { active: open });
    }

    pub fn input_lost(&mut self) {
        self.editing(false);
        self.access = false;
        self.changed = true;
        self.press = None;
        self.shortcut = Shortcut::default();
    }

    fn submit(&mut self, now: f64) {
        if self.field.text.trim().is_empty() {
            return;
        }
        let text = std::mem::take(&mut self.field).text;
        self.last_id += 1;
        self.events.push(Event::Send { id: self.last_id, text: text.clone() });
        self.pending = Some(Pending { id: self.last_id, text, accepted: false, until: now + 2.2 });
        self.sent = Glide::at(0.);
        self.editing(false);
    }

    fn hit(&self, point: Point) -> Option<Target> {
        let x = point.0 - self.x.value;
        let y = point.1 - self.y.value;
        let extra = self.fold.value.max(0.);
        let top = if self.above { -extra } else { 0. };
        let radius = 22.;
        let dx = x - x.clamp(radius, WIDTH - radius);
        let dy = y - y.clamp(top + radius, top + HEIGHT + extra - radius);
        if dx * dx + dy * dy > radius * radius {
            return None;
        }
        Some(if (0.0..HEIGHT).contains(&y) && x >= 358. {
            Target::Stop
        } else if self.open && (x - 336.).hypot(y - 22.) <= 17. {
            Target::Send
        } else {
            Target::Bar
        })
    }

    fn release(&mut self, press: Press, now: f64) {
        if !press.dragged {
            match press.target {
                Target::Stop => self.stop_ink.target = 0.,
                Target::Send => self.submit(now),
                Target::Bar => self.editing(true),
            }
            return;
        }
        let (w, h, _) = self.display;
        let x = self.x.value + self.x.velocity * 0.09;
        let y = self.y.value + self.y.velocity * 0.09;
        let (_, edge, fraction) =
            [(x, "left", (y + 22.) / h), (w - x - WIDTH, "right", (y + 22.) / h), (y, "top", (x + 220.) / w), (h - y - HEIGHT, "bottom", (x + 220.) / w)]
                .into_iter()
                .min_by(|a, b| a.0.total_cmp(&b.0))
                .unwrap();
        let fraction = fraction.clamp(0., 1.);
        self.home = dock(self.display, edge, fraction);
        self.above = self.home.1 > 316.;
        self.x.target = self.home.0;
        self.y.target = self.home.1;
        self.events.push(Event::Rest { edge: edge.to_string(), fraction });
    }

    pub fn input(&mut self, human: bool, event: Input, now: f64) -> bool {
        if !human || !self.active || !self.access {
            return false;
        }
        self.changed |= !matches!(event, Input::Other | Input::Move(_));
        if !matches!(event, Input::Modifier(..) | Input::Move(_)) {
            self.shortcut = Shortcut::default();
        }
        match event {
            Input::Modifier(which, key, down) => {
                if which != self.trigger || which == Trigger::None {
                    self.shortcut = Shortcut::default();
                    return false;
                }
                if self.shortcut.pressed(key, down, now) {
                    self.editing(!self.open);
                }
                false
            }
            Input::Key(key) if self.open => {
                match key {
                    Key::Close => self.editing(false),
                    Key::Send => self.submit(now),
                    key => self.field.edit(key),
                }
                true
            }
            Input::Down(at) => {
                let Some(target) = self.hit(at) else {
                    self.editing(false);
                    return false;
                };
                if target == Target::Stop {
                    self.events.push(Event::Stop {});
                    self.stop_ink.target = 1.;
                }
                self.press = Some(Press { at, origin: Point(self.x.value, self.y.value), last: now, dragged: false, target });
                true
            }
            Input::Move(p) => {
                let near = (p.0 - self.x.value - 220.).abs() < 290. && (p.1 - self.y.value - 22.).abs() < 92.;
                self.changed |= self.press.is_some() || (near != (self.glow.target == 1.));
                self.last_pointer = Some(p);
                let Some(press) = &mut self.press else {
                    return false;
                };
                let (dx, dy) = (p.0 - press.at.0, p.1 - press.at.1);
                if press.target == Target::Bar && (press.dragged || dx.hypot(dy) > 3.) {
                    let dt = (now - press.last).max(0.001);
                    for (axis, next) in [
                        (&mut self.x, (press.origin.0 + dx).clamp(0., self.display.0 - WIDTH)),
                        (&mut self.y, (press.origin.1 + dy).clamp(0., self.display.1 - HEIGHT)),
                    ] {
                        axis.velocity = ((next - axis.value) / dt).clamp(-2000., 2000.);
                        axis.value = next;
                    }
                    press.last = now;
                    press.dragged = true;
                }
                true
            }
            Input::Up(point) => {
                self.last_pointer = Some(point);
                let Some(press) = self.press.take() else {
                    return false;
                };
                self.release(press, now);
                true
            }
            _ => false,
        }
    }

    pub fn request(&mut self, frame: Request, now: f64) -> bool {
        match frame {
            Request::Lines { items } => self.lines = items.into_iter().rev().take(4).rev().collect(),
            Request::Avoid { x, y } => {
                if self.press.is_none() {
                    let top = self.home.1 - if self.home.1 > 316. { self.fold.target } else { 0. };
                    let overlap =
                        (self.home.0 - 8.0..=self.home.0 + WIDTH + 8.).contains(&x) && (top - 8.0..=top + HEIGHT + self.fold.target + 8.0).contains(&y);
                    self.y.target = if overlap { if self.home.1 > self.display.1 / 2. { 44. } else { self.display.1 - 74. } } else { self.home.1 };
                    self.above = self.y.target > 316.;
                }
            }
            Request::Held { active } => {
                self.active = active;
                if !active {
                    self.editing(false);
                    self.press = None;
                    self.shortcut = Shortcut::default();
                } else {
                    self.stop_ink.target = 0.;
                }
            }
            Request::Stopped { applied } => {
                self.stop_ink.target = if applied { 1. } else { 0. };
            }
            Request::Accepted { id } => {
                if let Some(p) = &mut self.pending
                    && p.id == id
                    && !p.accepted
                {
                    p.accepted = true;
                    p.until = now + 1.8;
                }
            }
            Request::Refused { id } => {
                if self.pending.as_ref().is_some_and(|p| p.id == id && !p.accepted) {
                    if let Some(p) = self.pending.take() {
                        self.field.edit(Key::Text(p.text));
                    }
                    self.editing(self.active && self.access);
                }
            }
            _ => return false,
        }
        true
    }

    pub fn advance(&mut self, now: f64, height: f64) -> Option<f64> {
        let dt = (now - self.last_tick).clamp(0., 0.032);
        self.last_tick = now;
        self.fold.target = if !self.access {
            28.
        } else if self.open {
            height
        } else {
            0.
        };
        let near = self.last_pointer.is_some_and(|p| (p.0 - self.x.value - 220.).abs() < 290. && (p.1 - self.y.value - 22.).abs() < 92.);
        self.glow.target = if self.open || near || self.press.is_some() { 1. } else { 0. };
        self.sent.target = if !self.open && self.pending.as_ref().is_some_and(|p| now < p.until) { 1. } else { 0. };
        let mut running = self.glow.advance(dt, 19.) | self.fold.advance(dt, 32.) | self.sent.advance(dt, 34.) | self.stop_ink.advance(dt, 30.);
        if !self.press.as_ref().is_some_and(|p| p.dragged) {
            running |= self.x.advance(dt, 20.) | self.y.advance(dt, 20.);
        }
        if running { Some(1. / 120.) } else { self.pending.as_ref().map(|p| p.until - now).filter(|left| *left > 0.) }
    }
}
