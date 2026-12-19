use std::any::Any;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::mpsc::{channel, Sender};
use std::thread;

use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};

type Job = Box<dyn FnOnce() + Send + 'static>;

#[derive(Clone)]
pub struct Worker {
    jobs: Sender<Job>,
}

impl Worker {
    pub fn start() -> Result<Worker, String> {
        let (jobs, inbox) = channel::<Job>();
        let (ready, started) = channel::<Result<(), String>>();
        thread::Builder::new()
            .name("mercury-ocr".to_string())
            .spawn(move || {
                if let Err(reason) = unsafe { RoInitialize(RO_INIT_MULTITHREADED) } {
                    let _ = ready.send(Err(reason.to_string()));
                    return;
                }
                let _ = ready.send(Ok(()));
                while let Ok(job) = inbox.recv() {
                    job();
                }
            })
            .map_err(|e| format!("the mercury-ocr thread could not start: {e}"))?;
        started.recv().map_err(|_| "the mercury-ocr thread stopped before it was ready".to_string())??;
        Ok(Worker { jobs })
    }

    pub fn run<T: Send + 'static>(&self, job: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
        let (reply, answer) = channel::<thread::Result<Result<T, String>>>();
        let boxed: Job = Box::new(move || {
            let outcome = catch_unwind(AssertUnwindSafe(job));
            let _ = reply.send(outcome);
        });
        self.jobs.send(boxed).map_err(|_| "the worker thread is gone".to_string())?;
        answer.recv().map_err(|_| "the worker thread stopped before it answered".to_string())?.map_err(panic_text)?
    }
}

fn panic_text(payload: Box<dyn Any + Send>) -> String {
    if let Some(text) = payload.downcast_ref::<&str>() { return format!("the worker job panicked: {text}"); }
    if let Some(text) = payload.downcast_ref::<String>() { return format!("the worker job panicked: {text}"); }
    "the worker job panicked".to_string()
}
