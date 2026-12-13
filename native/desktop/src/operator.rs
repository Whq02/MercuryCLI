use std::{
    sync::{Mutex, mpsc},
    time::{Duration, Instant},
};

static START: Mutex<()> = Mutex::new(());
static WATCH: Mutex<Option<Watch>> = Mutex::new(None);

struct Watch {
    read: Instant,
    since: Instant,
    initial_ms: f64,
}

pub fn delivered() {
    if let Ok(mut guard) = WATCH.lock()
        && let Some(watch) = guard.as_mut()
    {
        watch.since = Instant::now();
        watch.initial_ms = 0.;
    }
}

pub fn running() -> bool {
    let Ok(mut guard) = WATCH.lock() else { return false };
    if guard.as_ref().is_some_and(|watch| watch.read.elapsed() < Duration::from_secs(60)) {
        return true;
    }
    *guard = None;
    false
}

pub fn ready(tx: mpsc::Sender<()>) {
    let now = Instant::now();
    let initial_ms = super::imp::initial_idle_ms().unwrap_or(f64::MAX);
    if let Ok(mut guard) = WATCH.lock() {
        *guard = Some(Watch { read: now, since: now, initial_ms });
        let _ = tx.send(());
    }
}

fn read() -> Option<f64> {
    let mut guard = WATCH.lock().ok()?;
    let watch = guard.as_mut()?;
    watch.read = Instant::now();
    Some(watch.initial_ms + watch.since.elapsed().as_secs_f64() * 1000.)
}

pub fn idle_ms() -> Option<f64> {
    let _start = START.lock().ok()?;
    if let Some(idle) = read() {
        return Some(idle);
    }
    let (tx, rx) = mpsc::channel();
    std::thread::Builder::new().name("desktop-idle".into()).spawn(move || super::imp::observe_keys(tx)).ok()?;
    rx.recv().ok()?;
    read()
}
