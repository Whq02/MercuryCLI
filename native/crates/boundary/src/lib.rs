use std::cell::Cell;
use std::panic::{self, AssertUnwindSafe};
use std::sync::Once;

use napi::{Env, Error, Task};

pub use mercury_boundary_macros::export;
pub use napi::Result;
#[doc(hidden)]
pub use napi_derive as derive;

thread_local! {
    static INSIDE: Cell<u32> = const { Cell::new(0) };
    static PLACE: Cell<Option<String>> = const { Cell::new(None) };
}

static HOOK: Once = Once::new();

fn keep_place_inside() {
    HOOK.call_once(|| {
        let outside = panic::take_hook();
        panic::set_hook(Box::new(move |info| {
            if INSIDE.with(Cell::get) == 0 {
                outside(info);
                return;
            }
            let place = info.location().map(|at| format!("{}:{}:{}", at.file(), at.line(), at.column()));
            PLACE.with(|slot| slot.set(place));
        }));
    });
}

pub fn caught<T>(run: impl FnOnce() -> Result<T>) -> Result<T> {
    keep_place_inside();
    INSIDE.with(|depth| depth.set(depth.get() + 1));
    let outcome = panic::catch_unwind(AssertUnwindSafe(run));
    INSIDE.with(|depth| depth.set(depth.get() - 1));
    outcome.unwrap_or_else(|payload| {
        let said = payload
            .downcast_ref::<&str>()
            .map(|text| (*text).to_string())
            .or_else(|| payload.downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "no message".to_string());
        Err(Error::from_reason(match PLACE.with(Cell::take) {
            Some(at) => format!("native panic at {at}: {said}"),
            None => format!("native panic: {said}"),
        }))
    })
}

pub struct Guarded<T>(pub T);

impl<T: Task> Task for Guarded<T> {
    type Output = T::Output;
    type JsValue = T::JsValue;

    fn compute(&mut self) -> Result<Self::Output> {
        caught(|| self.0.compute())
    }

    fn resolve(&mut self, env: Env, output: Self::Output) -> Result<Self::JsValue> {
        caught(|| self.0.resolve(env, output))
    }

    fn reject(&mut self, env: Env, err: Error) -> Result<Self::JsValue> {
        caught(|| self.0.reject(env, err))
    }

    fn finally(self, env: Env) -> Result<()> {
        caught(|| self.0.finally(env))
    }
}
