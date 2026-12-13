use crate::{Event, Line, Request, TEXT_LIMIT};
use std::collections::VecDeque;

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
    TooLong,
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
    Leave,
    Down(Point),
    Move(Point),
    Up(Point),
}

#[derive(Default, Clone, Copy, PartialEq)]
enum Intent {
    #[default]
    Draft,
    Retry(u64),
    Confirmed,
    Retired,
}

#[derive(Default)]
pub struct Field {
    pub text: String,
    pub caret: usize,
    anchor: usize,
    intent: Intent,
    pub over_limit: bool,
}

impl Field {
    pub fn needs_edit(&self) -> bool {
        self.intent == Intent::Retired
    }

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
            Key::TooLong => {
                self.over_limit = true;
                return;
            }
            Key::Text(text) if !text.is_empty() => text,
            _ => return,
        };
        self.over_limit = self.text.len() - range.len() + text.len() > TEXT_LIMIT;
        if self.over_limit {
            return;
        }
        if range.is_empty() && text.is_empty() {
            return;
        }
        self.intent = Intent::Draft;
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

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Receipt {
    Sending,
    Pending(u64),
    Refused(u64),
    Accepted,
}

#[derive(Clone, Copy, PartialEq)]
enum Stage {
    Sending,
    Pending,
    Refused,
    Recovered,
    Accepted,
    Late(f64),
}

struct Submission {
    id: u64,
    text: String,
    stage: Stage,
}

#[derive(Default)]
pub struct Outbox {
    newest: u64,
    latest: u64,
    lines: [Option<Submission>; 2],
    until: f64,
}

impl Outbox {
    fn send(&mut self, field: &mut Field, now: f64) -> Option<Event> {
        let id = match field.intent {
            Intent::Confirmed => {
                *field = Field::default();
                return None;
            }
            Intent::Retired => return None,
            Intent::Retry(id) => {
                let Some(line) = self.lines.iter_mut().flatten().find(|line| line.id == id && line.stage == Stage::Recovered) else {
                    field.intent = Intent::Retired;
                    return None;
                };
                line.stage = Stage::Sending;
                id
            }
            Intent::Draft => {
                let previous = self.lines.iter_mut().find(|slot| slot.as_ref().is_some_and(|line| line.id == self.newest)).and_then(Option::take);
                self.newest += 1;
                self.lines = [previous, Some(Submission { id: self.newest, text: field.text.clone(), stage: Stage::Sending })];
                self.newest
            }
        };
        self.latest = id;
        self.until = now + 2.2;
        Some(Event::Send { id, text: std::mem::take(field).text })
    }

    fn accept<'a>(&mut self, id: u64, now: f64, drafts: impl Iterator<Item = &'a mut Field>) {
        let Some(line) = self.lines.iter_mut().flatten().find(|line| line.id == id) else { return };
        if line.stage == Stage::Recovered {
            for draft in drafts.filter(|field| field.intent == Intent::Retry(id)) {
                draft.intent = Intent::Confirmed;
            }
        }
        match line.stage {
            Stage::Accepted | Stage::Late(_) => return,
            Stage::Sending | Stage::Pending if id == self.latest => {
                line.stage = Stage::Accepted;
                self.until = now + 1.8;
            }
            _ => line.stage = Stage::Late(now + 1.8),
        }
    }

    fn refuse(&mut self, id: u64) {
        for (index, slot) in self.lines.iter_mut().enumerate() {
            let Some(line) = slot else { continue };
            if line.id == id && matches!(line.stage, Stage::Sending | Stage::Pending) {
                line.stage = Stage::Refused;
                self.lines.swap(index, 1);
                return;
            }
        }
    }

    fn pending(&mut self, id: u64) {
        if let Some(line) = self.lines.iter_mut().flatten().find(|line| line.id == id && line.stage == Stage::Sending) {
            line.stage = Stage::Pending;
        }
    }

    fn repeat(&self, id: u64) -> Option<Event> {
        let line = self.lines.iter().flatten().find(|line| line.id == id && line.stage == Stage::Pending)?;
        Some(Event::Send { id, text: line.text.clone() })
    }

    fn notice_line(&self) -> Option<&Submission> {
        let mut lines = self.lines.iter().flatten();
        lines.clone().find(|line| line.stage == Stage::Refused)
            .or_else(|| lines.clone().find(|line| line.stage == Stage::Pending))
            .or_else(|| lines.find(|line| matches!(line.stage, Stage::Late(_))))
    }

    fn sent_line(&self) -> Option<&Submission> {
        let notice = self.notice_line().map(|line| line.id);
        self.lines.iter().flatten().find(|line| match line.stage {
            Stage::Sending | Stage::Accepted => line.id == self.latest,
            Stage::Late(_) => Some(line.id) != notice,
            _ => false,
        })
    }

    pub fn notice(&self) -> Option<(&str, Receipt)> {
        let line = self.notice_line()?;
        let receipt = match line.stage {
            Stage::Refused => Receipt::Refused(line.id),
            Stage::Pending => Receipt::Pending(line.id),
            Stage::Late(_) => Receipt::Accepted,
            _ => return None,
        };
        Some((&line.text, receipt))
    }

    pub fn latest(&self) -> Option<(&str, Receipt)> {
        let line = self.sent_line()?;
        let receipt = if line.stage == Stage::Sending { Receipt::Sending } else { Receipt::Accepted };
        Some((&line.text, receipt))
    }

    fn deadlines(&mut self, now: f64, open: bool, sent_hidden: bool, notice_hidden: bool) -> [f64; 2] {
        let upper = self.notice_line().map(|line| line.id);
        for slot in &mut self.lines {
            if let Some(line) = slot
                && let Stage::Late(end) = line.stage
                && now >= end
                && (if Some(line.id) == upper { notice_hidden } else { sent_hidden })
            {
                *slot = None;
            }
        }
        let sent = match self.sent_line().map(|line| line.stage) {
            Some(Stage::Late(end)) => end,
            Some(_) if !open => self.until,
            _ => 0.,
        };
        let notice = match self.notice_line().map(|line| line.stage) {
            Some(Stage::Late(end)) => end,
            Some(_) => f64::INFINITY,
            None => 0.,
        };
        [sent, notice]
    }

    fn retry(&mut self) -> Option<Field> {
        let line = self.lines.iter_mut().flatten().find(|line| line.stage == Stage::Refused)?;
        line.stage = Stage::Recovered;
        Some(Field { intent: Intent::Retry(line.id), caret: line.text.len(), anchor: line.text.len(), text: line.text.clone(), over_limit: false })
    }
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
    Off,
    Stop,
    Send,
    Recover(u64),
    Repeat(u64),
    Bar,
}

pub struct Scene {
    pub life: crate::DisplayLife,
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
    pub outbox: Outbox,
    pub notice: Glide,
    pub retry_area: Option<[f64; 4]>,
    drafts: VecDeque<Field>,
    pub events: Vec<Event>,
    home: Point,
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
            life: crate::DisplayLife::default(),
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
            outbox: Outbox::default(),
            notice: Glide::at(0.),
            retry_area: None,
            drafts: VecDeque::new(),
            events: Vec::new(),
            home,
            shortcut: Shortcut::default(),
            press: None,
            last_pointer: None,
            last_tick: 0.,
        }
    }

    fn open_field(&mut self, retry: bool) {
        if self.open && !retry {
            return;
        }
        if let Some(next) = self.outbox.retry().or_else(|| self.drafts.pop_front()) {
            let draft = std::mem::replace(&mut self.field, next);
            if !draft.text.is_empty() {
                self.drafts.push_back(draft);
            }
            self.retry_area = None;
        }
        self.open = true;
    }

    fn close_field(&mut self) {
        self.open = false;
    }

    pub fn input_lost(&mut self) {
        self.close_field();
        self.access = false;
        self.changed = true;
        self.press = None;
        self.shortcut = Shortcut::default();
    }

    fn submit(&mut self, now: f64) {
        if self.field.text.trim().is_empty() {
            return;
        }
        if let Some(event) = self.outbox.send(&mut self.field, now) {
            self.events.push(event);
            self.sent = Glide::at(0.);
        }
        if !self.field.needs_edit() {
            self.close_field();
        }
    }

    fn hit(&self, point: Point) -> Option<Target> {
        if let Some([left, top, width, height]) = self.retry_area {
            let radius = height / 2.;
            let dx = point.0 - point.0.clamp(left + radius, left + width - radius);
            if dx.hypot(point.1 - top - radius) <= radius {
                return match self.outbox.notice()?.1 {
                    Receipt::Refused(id) => Some(Target::Recover(id)),
                    Receipt::Pending(id) => Some(Target::Repeat(id)),
                    _ => None,
                };
            }
        }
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
        Some(if (6.0..=50.).contains(&x) && (6.0..=38.).contains(&y) {
            Target::Off
        } else if (0.0..HEIGHT).contains(&y) && x >= 358. {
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
                Target::Off => self.events.push(Event::Off {}),
                Target::Stop => self.stop_ink.target = 0.,
                Target::Send => self.submit(now),
                Target::Bar => self.open_field(false),
                Target::Recover(id) => {
                    if matches!(self.outbox.notice(), Some((_, Receipt::Refused(current))) if current == id) {
                        self.open_field(true);
                    }
                }
                Target::Repeat(id) => {
                    if let Some(event) = self.outbox.repeat(id) {
                        self.events.push(event);
                    }
                }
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
        if !human || !self.life.valid() || !self.active || !self.access {
            return false;
        }
        self.changed |= !matches!(event, Input::Other | Input::Move(_));
        if !matches!(event, Input::Modifier(..) | Input::Move(_)) {
            self.shortcut = Shortcut::default();
        }
        match event {
            Input::Leave => {
                self.press = None;
                self.close_field();
                return false;
            }
            Input::Other => self.open,
            Input::Modifier(which, key, down) => {
                let editing = self.open;
                if which != self.trigger || which == Trigger::None {
                    self.shortcut = Shortcut::default();
                    return editing;
                }
                if self.shortcut.pressed(key, down, now) {
                    if self.open {
                        self.close_field();
                    } else {
                        self.open_field(false);
                    }
                }
                editing
            }
            Input::Key(key) if self.open => {
                match key {
                    Key::Close => self.close_field(),
                    Key::Send => self.submit(now),
                    key => self.field.edit(key),
                }
                true
            }
            Input::Down(at) => {
                let Some(target) = self.hit(at) else {
                    self.press = None;
                    self.close_field();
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
                if press.target != Target::Off || self.hit(point) == Some(Target::Off) {
                    self.release(press, now);
                }
                true
            }
            _ => false,
        }
    }

    pub fn request(&mut self, frame: Request, now: f64) -> bool {
        if !self.life.valid() {
            return false;
        }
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
                    self.close_field();
                    self.press = None;
                    self.shortcut = Shortcut::default();
                } else {
                    self.stop_ink.target = 0.;
                }
            }
            Request::Stopped { applied } => {
                self.stop_ink.target = if applied { 1. } else { 0. };
            }
            Request::Pending { id } => self.outbox.pending(id),
            Request::Accepted { id } => self.outbox.accept(id, now, std::iter::once(&mut self.field).chain(&mut self.drafts)),
            Request::Refused { id } => self.outbox.refuse(id),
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
        let [sent_until, notice_until] = self.outbox.deadlines(now, self.open, self.sent.value == 0., self.notice.value == 0.);
        self.sent.target = if now < sent_until { 1. } else { 0. };
        self.notice.target = if now < notice_until { 1. } else { 0. };
        let mut running = self.notice.advance(dt, 30.)
            | self.glow.advance(dt, 19.)
            | self.fold.advance(dt, 32.)
            | self.sent.advance(dt, 34.)
            | self.stop_ink.advance(dt, 30.);
        if !self.press.as_ref().is_some_and(|p| p.dragged) {
            running |= self.x.advance(dt, 20.) | self.y.advance(dt, 20.);
        }
        if running {
            return Some(1. / 120.);
        }
        [sent_until, notice_until].into_iter().filter(|end| end.is_finite() && *end > now).map(|end| end - now).reduce(f64::min)
    }
}

#[derive(Clone, Copy, PartialEq)]
pub enum Edge {
    Down,
    Repeat,
    Up,
}

#[derive(Clone, Copy, PartialEq)]
enum Owner {
    App,
    Field,
}

pub struct Keys {
    owners: [Option<Owner>; 256],
}

impl Keys {
    pub fn new() -> Self {
        Self { owners: [None; 256] }
    }

    #[cfg(windows)]
    pub fn down(&self, code: u16) -> bool {
        self.owners.get(code as usize).is_some_and(Option::is_some)
    }

    pub fn key(
        &mut self,
        scene: &mut Scene,
        code: usize,
        edge: Edge,
        modifier: Option<Trigger>,
        now: f64,
        at: impl FnOnce() -> f64,
        map: impl FnOnce() -> Input,
    ) -> bool {
        if !scene.life.valid() {
            return false;
        }
        let Some(owner) = self.owners.get_mut(code) else {
            return scene.input(true, Input::Leave, now);
        };
        let taken = if edge == Edge::Up {
            let before = owner.take();
            if let Some(which) = modifier
                && before.is_some()
            {
                scene.input(true, Input::Modifier(which, code as u16, false), now);
            }
            before == Some(Owner::Field)
        } else if edge == Edge::Repeat || owner.is_some() {
            if modifier.is_some() {
                scene.shortcut = Shortcut::default();
            }
            if *owner != Some(Owner::Field) {
                return false;
            }
            if modifier.is_none() && scene.open {
                let event = map();
                if matches!(event, Input::Key(Key::Text(_) | Key::Move(..) | Key::Delete | Key::Backspace)) {
                    scene.input(true, event, now);
                }
            }
            true
        } else {
            let event = match modifier {
                Some(which) => Input::Modifier(which, code as u16, true),
                None if scene.open => map(),
                None => Input::Other,
            };
            let taken = scene.input(true, event, now);
            *owner = Some(if taken { Owner::Field } else { Owner::App });
            taken
        };
        if taken {
            let at = at();
            if at.is_finite() && at > 0. {
                scene.events.push(Event::Took { at });
            }
        }
        taken
    }
}
