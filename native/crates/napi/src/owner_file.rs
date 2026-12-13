use mercury_boundary::{Guarded, Result, export};
use napi::bindgen_prelude::{AsyncTask, External};
use napi::{Env, Task};
use std::fs::File;
use std::io;

#[cfg(windows)]
fn create(path: &str) -> io::Result<File> {
    use crate::windows_security::{Descriptor, SecurityAttributes};
    use std::os::windows::io::{FromRawHandle, RawHandle};
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateFileW(name: *const u16, access: u32, share: u32, attributes: *mut SecurityAttributes, disposition: u32, flags: u32, template: RawHandle) -> RawHandle;
    }
    const GENERIC_WRITE: u32 = 0x4000_0000;
    const SHARE_READ_WRITE: u32 = 3;
    const CREATE_NEW: u32 = 1;
    const INVALID_HANDLE: RawHandle = -1isize as RawHandle;
    if path.contains('\0') {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "invalid file name"));
    }
    let name: Vec<u16> = path.encode_utf16().chain([0]).collect();
    let descriptor = Descriptor::owner_file().map_err(io::Error::other)?;
    let mut attributes = descriptor.attributes();
    let handle = unsafe { CreateFileW(name.as_ptr(), GENERIC_WRITE, SHARE_READ_WRITE, &mut attributes, CREATE_NEW, 0, std::ptr::null_mut()) };
    if handle == INVALID_HANDLE { Err(io::Error::last_os_error()) } else { Ok(unsafe { File::from_raw_handle(handle) }) }
}

#[cfg(unix)]
fn create(path: &str) -> io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    File::options().write(true).create_new(true).mode(0o600).open(path)
}

#[export(object, namespace = "tty", object_from_js = false)]
pub struct OwnerFileAnswer {
    #[napi(ts_type = "object")]
    pub guard: Option<External<Option<File>>>,
    pub code: Option<String>,
    pub reason: Option<String>,
}

fn answer(opened: io::Result<File>) -> OwnerFileAnswer {
    match opened {
        Ok(file) => OwnerFileAnswer { guard: Some(External::new(Some(file))), code: None, reason: None },
        Err(error) => {
            let code = match error.kind() {
                io::ErrorKind::AlreadyExists => "EEXIST",
                io::ErrorKind::NotFound => "ENOENT",
                io::ErrorKind::PermissionDenied => "EACCES",
                io::ErrorKind::StorageFull => "ENOSPC",
                io::ErrorKind::NotADirectory => "ENOTDIR",
                _ => "EIO",
            };
            OwnerFileAnswer { guard: None, code: Some(code.to_owned()), reason: Some(error.to_string()) }
        }
    }
}

#[export(namespace = "tty")]
pub fn owner_file_create(path: String) -> OwnerFileAnswer {
    answer(create(&path))
}

pub struct Create(String);

impl Task for Create {
    type Output = io::Result<File>;
    type JsValue = OwnerFileAnswer;

    fn compute(&mut self) -> Result<Self::Output> {
        Ok(create(&self.0))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(answer(output))
    }
}

#[export(namespace = "tty", ts_return_type = "Promise<tty.OwnerFileAnswer>")]
pub fn owner_file_create_async(path: String) -> AsyncTask<Guarded<Create>> {
    AsyncTask::new(Guarded(Create(path)))
}

#[export(namespace = "tty")]
pub fn owner_file_close(#[napi(ts_arg_type = "object")] guard: &mut External<Option<File>>) {
    guard.take();
}
