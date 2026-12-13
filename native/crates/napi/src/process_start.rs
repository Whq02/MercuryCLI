use mercury_boundary::export;

#[export(object, namespace = "tty")]
pub struct ProcessStartAnswer {
    pub start: Option<String>,
    pub gone: bool,
    pub reason: Option<String>,
}

#[export(namespace = "tty")]
pub fn process_start(pid: u32, legacy: bool) -> ProcessStartAnswer {
    match read(pid, legacy) {
        Ok(start) => ProcessStartAnswer { gone: start.is_none(), start, reason: None },
        Err(reason) => ProcessStartAnswer { start: None, gone: false, reason: Some(reason) },
    }
}

#[cfg(not(windows))]
fn read(_pid: u32, _legacy: bool) -> Result<Option<String>, String> {
    Err("unsupported".to_string())
}

#[cfg(windows)]
use windows::read;
#[cfg(windows)]
pub(crate) use windows::FileTime;

#[cfg(windows)]
mod windows {
    use std::ffi::c_void;
    use std::io::Error;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::ptr::null;

    type Handle = *mut c_void;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const SYNCHRONIZE: u32 = 0x0010_0000;
    const ERROR_INVALID_PARAMETER: i32 = 87;
    const WAIT_OBJECT_0: u32 = 0;
    const WAIT_TIMEOUT: u32 = 258;
    const FILETIME_AT_UNIX_EPOCH: u64 = 116_444_736_000_000_000;
    const LOCALE_USER_DEFAULT: u32 = 0x0400;
    const DATE_LONGDATE: u32 = 2;

    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    pub(crate) struct FileTime {
        low: u32,
        high: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct SystemTime {
        year: u16,
        month: u16,
        weekday: u16,
        day: u16,
        hour: u16,
        minute: u16,
        second: u16,
        millis: u16,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentProcess() -> Handle;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
        fn WaitForSingleObject(handle: Handle, milliseconds: u32) -> u32;
        fn GetProcessTimes(process: Handle, creation: *mut FileTime, exit: *mut FileTime, kernel: *mut FileTime, user: *mut FileTime) -> i32;
        fn FileTimeToSystemTime(time: *const FileTime, utc: *mut SystemTime) -> i32;
        fn SystemTimeToTzSpecificLocalTime(zone: *const c_void, utc: *const SystemTime, local: *mut SystemTime) -> i32;
        fn GetDateFormatW(locale: u32, flags: u32, time: *const SystemTime, format: *const u16, text: *mut u16, len: i32) -> i32;
        fn GetTimeFormatW(locale: u32, flags: u32, time: *const SystemTime, format: *const u16, text: *mut u16, len: i32) -> i32;
    }

    impl FileTime {
        pub(crate) fn created(process: Handle) -> Result<Self, String> {
            let (mut created, mut exited, mut kernel, mut user) = (Self::default(), Self::default(), Self::default(), Self::default());
            if unsafe { GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user) } == 0 {
                return Err(format!("GetProcessTimes failed: {}", Error::last_os_error()));
            }
            Ok(created)
        }

        pub(crate) fn ticks(self) -> u64 {
            (u64::from(self.high) << 32) | u64::from(self.low)
        }

        pub(crate) fn unix_ms(self) -> f64 {
            self.ticks().saturating_sub(FILETIME_AT_UNIX_EPOCH) as f64 / 10_000.0
        }

        fn stamp(self, legacy: bool) -> Result<String, String> {
            let mut utc = SystemTime::default();
            if unsafe { FileTimeToSystemTime(&self, &mut utc) } == 0 {
                return Err(format!("FileTimeToSystemTime failed: {}", Error::last_os_error()));
            }
            if legacy {
                return local_stamp(&utc);
            }
            Ok(format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:07}Z", utc.year, utc.month, utc.day, utc.hour, utc.minute, utc.second, self.ticks() % 10_000_000))
        }
    }

    fn local_stamp(utc: &SystemTime) -> Result<String, String> {
        let mut local = SystemTime::default();
        if unsafe { SystemTimeToTzSpecificLocalTime(null(), utc, &mut local) } == 0 {
            return Err(format!("SystemTimeToTzSpecificLocalTime failed: {}", Error::last_os_error()));
        }
        let mut date = [0u16; 256];
        let mut time = [0u16; 256];
        let d = unsafe { GetDateFormatW(LOCALE_USER_DEFAULT, DATE_LONGDATE, &local, null(), date.as_mut_ptr(), date.len() as i32) };
        if d == 0 { return Err(format!("GetDateFormatW failed: {}", Error::last_os_error())); }
        let t = unsafe { GetTimeFormatW(LOCALE_USER_DEFAULT, 0, &local, null(), time.as_mut_ptr(), time.len() as i32) };
        if t == 0 { return Err(format!("GetTimeFormatW failed: {}", Error::last_os_error())); }
        Ok(format!("{} {}", String::from_utf16_lossy(&date[..d as usize - 1]), String::from_utf16_lossy(&time[..t as usize - 1])))
    }

    pub(super) fn read(pid: u32, legacy: bool) -> Result<Option<String>, String> {
        if pid == 0 { return Err("no process id".to_string()); }
        let created = if pid == std::process::id() {
            FileTime::created(unsafe { GetCurrentProcess() })?
        } else {
            let raw = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, 0, pid) };
            if raw.is_null() {
                let error = Error::last_os_error();
                if error.raw_os_error() == Some(ERROR_INVALID_PARAMETER) { return Ok(None); }
                return Err(format!("OpenProcess({pid}) failed: {error}"));
            }
            let process = unsafe { OwnedHandle::from_raw_handle(raw) };
            let created = FileTime::created(process.as_raw_handle())?;
            match unsafe { WaitForSingleObject(process.as_raw_handle(), 0) } {
                WAIT_OBJECT_0 => return Ok(None),
                WAIT_TIMEOUT => created,
                _ => return Err(format!("checking process {pid} failed: {}", Error::last_os_error())),
            }
        };
        created.stamp(legacy).map(Some)
    }
}
