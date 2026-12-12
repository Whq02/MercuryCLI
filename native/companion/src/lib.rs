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
    fn checker() -> Self {
        const {
            let first = if FIRST >> 16 < FIRST & 255 { FIRST >> 16 } else { FIRST & 255 };
            let second = if SECOND >> 16 > SECOND & 255 { SECOND >> 16 } else { SECOND & 255 };
            assert!(first >= ((FIRST >> 8) & 255) + MINIMUM && ((SECOND >> 8) & 255) >= second + MINIMUM);
        }
        let width = CELL * COLUMNS;
        let height = CELL * ROWS;
        let pixels = (0..width * height)
            .map(|index| {
                let parity = (index / width / CELL + index % width / CELL) % 2;
                0xff000000 | if parity == 0 { FIRST as u32 } else { SECOND as u32 }
            })
            .collect();
        Self { width, height, pixels }
    }
}

fn start() -> io::Result<()> {
    let input = io::stdin();
    let mut channel = input.lock();
    let Some(Request::Hello { edge, fraction, work, shortcut }) = receive(&mut channel) else {
        return Ok(());
    };
    let mut pane = platform::Pane::new(work)?;
    let (width, height, _) = pane.display();
    let unit = pane.unit();
    if width < 472. || height < 440. {
        return Err(io::Error::other("the work area is too small for the bar"));
    }
    let (left, top) = pane.origin();
    let checker = Frame::checker();
    let x = left + ((width * unit - checker.width as f64) / 2.).round();
    let y = top + ((height - 60.) * unit).round();
    send(Event::Ready { input: pane.can_type() })?;
    for protected in [false, true] {
        pane.check(&checker, x, y, protected)?;
        send(Event::Probe { protected, x, y })?;
        match (protected, receive(&mut channel)) {
            (false, Some(Request::Protect {})) | (true, Some(Request::Show {})) => {}
            _ => return Ok(()),
        }
    }
    drop(channel);
    let mut scene = Scene::new(pane.display(), &edge, fraction, pane.can_type());
    scene.trigger = ui::Trigger::for_choice(shortcut.as_deref());
    live(&mut pane, scene)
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

fn live(pane: &mut platform::Pane, scene: Scene) -> io::Result<()> {
    use std::{
        cell::RefCell,
        sync::mpsc::{TryRecvError, sync_channel},
        time::Instant,
    };
    let clock = Instant::now();
    let state = RefCell::new(scene);
    let mut target = platform::Target::new(&state, clock, pane.origin());
    let _tap = if state.borrow().access { platform::Watch::attach(&mut target) } else { None };
    if _tap.is_none() {
        state.borrow_mut().input_lost();
    }
    let wake = platform::Wake::new()?;
    let signal = wake.clone();
    let (tx, rx) = sync_channel(16);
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
    let mut due = Some(0.);
    loop {
        let now = clock.elapsed().as_secs_f64();
        let mut scene = state.borrow_mut();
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
            let (picture, next) = platform::frame(|| paint::draw(&mut scene, now));
            due = next.map(|interval| now + interval);
            drop(scene);
            platform::frame(|| pane.present_bar(&picture))?;
        } else {
            drop(scene);
        }
        let delay = due.map(|t| (t - clock.elapsed().as_secs_f64()).max(0.));
        wake.wait(delay);
    }
}
