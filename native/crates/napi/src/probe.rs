use mercury_boundary::{Guarded, Result, export};
use napi::bindgen_prelude::AsyncTask;
use napi::{Env, Task};

pub struct Later;

impl Task for Later {
    type Output = u32;
    type JsValue = u32;

    fn compute(&mut self) -> Result<u32> {
        panic!("planted in a task at line {}", line!())
    }

    fn resolve(&mut self, _env: Env, output: u32) -> Result<u32> {
        Ok(output)
    }
}

const PANICS_DOOR: u32 = line!() + 1;
#[export(namespace = "probe")]
pub fn panics() -> u32 {
    panic!("planted in a call at line {} under the door at line {}", line!(), PANICS_DOOR)
}

#[export(namespace = "probe", ts_return_type = "Promise<number>")]
pub fn panics_later() -> AsyncTask<Guarded<Later>> {
    AsyncTask::new(Guarded(Later))
}

#[export(namespace = "probe")]
pub fn panics_outside() {
    let _ = std::thread::spawn(|| panic!("planted on another thread")).join();
}
