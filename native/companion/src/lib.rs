#![cfg(any(target_os = "macos", windows))]

use serde::{Deserialize, Serialize};
use std::io::{self, BufRead, Read, Write};

include!(concat!(env!("OUT_DIR"), "/wire.rs"));

#[derive(Deserialize)]
struct Inbound {
    v: usize,
    #[serde(flatten)]
    request: Request,
}

#[derive(Serialize)]
struct Outbound {
    v: usize,
    #[serde(flatten)]
    event: Event,
}

fn receive(mut input: impl BufRead) -> Option<Request> {
    let mut record = Vec::new();
    input.by_ref().take(FRAME_LIMIT as u64).read_until(b'\n', &mut record).ok()?;
    if record.last() != Some(&b'\n') {
        return None;
    }
    let frame: Inbound = serde_json::from_slice(&record).ok()?;
    (frame.v == VERSION).then_some(frame.request)
}

fn send(event: Event) -> io::Result<()> {
    let mut output = io::stdout().lock();
    serde_json::to_writer(&mut output, &Outbound { v: VERSION, event })?;
    output.write_all(b"\n")?;
    output.flush()
}

#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
use mac as platform;
#[cfg(windows)]
mod win;
#[cfg(windows)]
use win as platform;

struct Frame {
    width: usize,
    height: usize,
    pixels: Vec<u32>,
}

impl Frame {
    fn probe(scale: usize) -> Self {
        const {
            let first = if FIRST >> 16 < FIRST & 255 { FIRST >> 16 } else { FIRST & 255 };
            let second = if SECOND >> 16 > SECOND & 255 { SECOND >> 16 } else { SECOND & 255 };
            assert!(first >= ((FIRST >> 8) & 255) + MINIMUM && ((SECOND >> 8) & 255) >= second + MINIMUM);
        }
        let cell = CELL * scale;
        let width = cell * COLUMNS;
        let height = cell * ROWS;
        let pixels = (0..width * height)
            .map(|index| {
                let parity = (index / width / cell + index % width / cell) % 2;
                0xff000000 | if parity == 0 { FIRST as u32 } else { SECOND as u32 }
            })
            .collect();
        Self { width, height, pixels }
    }
}

fn epoch_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0., |t| t.as_secs_f64() * 1000.)
}

#[derive(Default, Clone)]
struct DisplayLife(std::sync::Arc<std::sync::atomic::AtomicBool>);
impl DisplayLife {
    fn valid(&self) -> bool {
        !self.0.load(std::sync::atomic::Ordering::Acquire)
    }
    fn revoke(&self) {
        self.0.store(true, std::sync::atomic::Ordering::Release);
    }
}
static CURRENT: std::sync::Mutex<Option<(DisplayLife, platform::Wake)>> = std::sync::Mutex::new(None);

fn display_changed() {
    if let Ok(slot) = CURRENT.lock()
        && let Some((life, wake)) = &*slot
    {
        life.revoke();
        wake.notify();
    }
}

struct Listening;
impl Listening {
    fn begin(life: &DisplayLife, wake: &platform::Wake) -> io::Result<Self> {
        let mut slot = CURRENT.lock().map_err(|_| io::Error::other("display observer unavailable"))?;
        if slot.is_some() {
            return Err(io::Error::other("a pane already owns this process"));
        }
        *slot = Some((life.clone(), wake.clone()));
        Ok(Self)
    }
}
impl Drop for Listening {
    fn drop(&mut self) {
        if let Ok(mut slot) = CURRENT.lock() {
            *slot = None;
        }
    }
}

type Requests = std::sync::mpsc::Receiver<Request>;

fn requests(signal: platform::Wake) -> io::Result<Requests> {
    let (tx, rx) = std::sync::mpsc::sync_channel(16);
    std::thread::Builder::new().name("display-pipe".into()).spawn(move || {
        let mut input = io::stdin().lock();
        while let Some(frame) = receive(&mut input) {
            let closed = matches!(frame, Request::Close {} | Request::Ended {});
            if tx.send(frame).is_err() {
                return;
            }
            signal.notify();
            if closed {
                return;
            }
        }
        drop(tx);
        signal.notify();
    })?;
    Ok(rx)
}

fn start() -> io::Result<()> {
    let Some(Request::Hello { edge, fraction, work, shortcut }) = receive(io::stdin().lock()) else {
        return Ok(());
    };
    let mut pane = platform::Pane::new(work)?;
    let (width, height, _) = pane.display();
    if width < 472. || height < 440. {
        return Err(io::Error::other("the work area is too small for the bar"));
    }
    let mut scene = Scene::new(pane.display(), &edge, fraction, pane.can_type());
    scene.trigger = ui::Trigger::for_choice(shortcut.as_deref());
    let wake = platform::Wake::new()?;
    let life = scene.life.clone();
    let _listening = Listening::begin(&life, &wake)?;
    #[cfg(target_os = "macos")]
    let _monitor = platform::Monitor::attach()?;
    let rx = requests(wake.clone())?;
    let result = present(&mut pane, scene, &wake, &rx);
    drop(pane);
    if !life.valid() {
        send(Event::Invalidated {})?;
    }
    result
}

fn present(pane: &mut platform::Pane, scene: Scene, wake: &platform::Wake, rx: &Requests) -> io::Result<()> {
    let (left, top) = pane.origin();
    let scale = (pane.display().2 / pane.unit()).round().max(1.) as usize;
    let probe = Frame::probe(scale);
    let x = left + ((scene.x.value + 220.) * pane.unit() - (probe.width / scale) as f64 / 2.).round();
    let y = top + ((scene.y.value + 22.) * pane.unit() - (probe.height / scale) as f64 / 2.).round();
    send(Event::Ready { input: scene.access, x, y })?;
    while scene.life.valid() {
        match rx.try_recv() {
            Ok(Request::Mark {}) => break,
            Err(std::sync::mpsc::TryRecvError::Empty) => wake.wait(None),
            _ => return Ok(()),
        }
    }
    for protected in [false, true] {
        if !scene.life.valid() {
            return Ok(());
        }
        pane.check(&probe, x, y, protected)?;
        send(Event::Probe { protected, x, y })?;
        loop {
            if !scene.life.valid() {
                return Ok(());
            }
            match (protected, rx.try_recv()) {
                (false, Ok(Request::Protect {})) | (true, Ok(Request::Show {})) => break,
                (_, Err(std::sync::mpsc::TryRecvError::Empty)) => wake.wait(None),
                _ => return Ok(()),
            }
        }
    }
    if !scene.life.valid() {
        return Ok(());
    }
    live(pane, scene, wake, rx)
}

#[cfg(target_os = "macos")]
pub fn run() -> Result<(), String> {
    objc2::rc::autoreleasepool(|_| start()).map_err(|error| error.to_string())
}

#[cfg(windows)]
pub fn run() -> Result<(), String> {
    start().map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests;
mod ui;
use ui::Scene;
mod mark;
mod paint;

fn live(pane: &mut platform::Pane, scene: Scene, wake: &platform::Wake, rx: &Requests) -> io::Result<()> {
    use std::{cell::RefCell, sync::mpsc::TryRecvError, time::Instant};
    let clock = Instant::now();
    let state = RefCell::new(scene);
    let mut target = platform::Target::new(&state, clock, pane.origin());
    let _tap = if state.borrow().access { platform::Watch::attach(&mut target) } else { None };
    if _tap.is_none() {
        state.borrow_mut().input_lost();
    }
    let mut due = Some(0.);
    let mut visible = false;
    loop {
        let now = clock.elapsed().as_secs_f64();
        let mut scene = state.borrow_mut();
        if !scene.life.valid() {
            return Ok(());
        }
        for event in scene.events.drain(..) {
            send(event)?;
        }
        loop {
            match rx.try_recv() {
                Ok(mut request) => {
                    if let Request::Avoid { x, y } = &mut request {
                        let (left, top) = pane.origin();
                        *x = (*x - left) / pane.unit();
                        *y = (*y - top) / pane.unit();
                    }
                    if !scene.request(request, now) {
                        return Ok(());
                    }
                    scene.changed = true;
                }
                Err(TryRecvError::Disconnected) => return Ok(()),
                Err(TryRecvError::Empty) => break,
            }
        }
        if scene.changed || due.is_some_and(|deadline| deadline <= now) {
            scene.changed = false;
            let (mut picture, next) = platform::frame(|| paint::draw(&mut scene, now));
            let fading = picture.fade_in(now);
            due = if fading { Some(now + 1. / 60.) } else { next.map(|interval| now + interval) };
            if !scene.life.valid() {
                return Ok(());
            }
            drop(scene);
            platform::frame(|| pane.present_bar(&picture))?;
            if !visible && !fading {
                send(Event::Visible {})?;
                visible = true;
            }
        } else {
            drop(scene);
        }
        let delay = due.map(|t| (t - clock.elapsed().as_secs_f64()).max(0.));
        wake.wait(delay);
    }
}
