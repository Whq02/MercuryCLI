use mercury_boundary::export;

#[export(object, namespace = "tty")]
pub struct JobAnswer {
    pub job: Option<u32>,
    pub reason: Option<String>,
}

#[export(object, namespace = "tty")]
pub struct JobProcessesAnswer {
    pub processes: Option<u32>,
    pub reason: Option<String>,
}

#[export(object, namespace = "tty")]
pub struct JobNamesAnswer {
    pub names: Vec<String>,
    pub reason: Option<String>,
}

fn job_answer(made: Result<u32, String>) -> JobAnswer {
    match made {
        Ok(job) => JobAnswer { job: Some(job), reason: None },
        Err(reason) => JobAnswer { job: None, reason: Some(reason) },
    }
}

#[export(namespace = "tty")]
pub fn job_create(name: Option<String>, kill_on_close: bool) -> JobAnswer {
    job_answer(imp::create(name.as_deref(), kill_on_close))
}

#[export(namespace = "tty")]
pub fn job_open(name: String) -> JobAnswer {
    job_answer(imp::open(&name))
}

#[export(namespace = "tty")]
pub fn job_assign(job: u32, pid: u32) -> Option<String> {
    imp::assign(job, pid).err()
}

#[export(namespace = "tty")]
pub fn job_query_only(job: u32) -> Option<String> {
    imp::query_only(job).err()
}

#[export(namespace = "tty")]
pub fn job_await_alone(job: u32) -> Option<String> {
    imp::await_alone(job).err()
}

#[export(namespace = "tty")]
pub fn job_processes(job: u32) -> JobProcessesAnswer {
    match imp::processes(job) {
        Ok(processes) => JobProcessesAnswer { processes: Some(processes), reason: None },
        Err(reason) => JobProcessesAnswer { processes: None, reason: Some(reason) },
    }
}

#[export(namespace = "tty")]
pub fn jobs_holding(pid: u32, prefix: String, created_ms: Option<f64>) -> JobNamesAnswer {
    match imp::holding(pid, &prefix, created_ms) {
        Ok(names) => JobNamesAnswer { names, reason: None },
        Err(reason) => JobNamesAnswer { names: Vec::new(), reason: Some(reason) },
    }
}

#[export(object, namespace = "tty")]
pub struct JobEndWithAnswer {
    pub bound: bool,
    pub gone: bool,
    pub reason: Option<String>,
}

pub enum Unbound {
    Gone(String),
    Refused(String),
}

#[export(namespace = "tty")]
pub fn job_end_with(waiter: u32) -> JobEndWithAnswer {
    match imp::end_with(waiter) {
        Ok(()) => JobEndWithAnswer { bound: true, gone: false, reason: None },
        Err(Unbound::Gone(reason)) => JobEndWithAnswer { bound: false, gone: true, reason: Some(reason) },
        Err(Unbound::Refused(reason)) => JobEndWithAnswer { bound: false, gone: false, reason: Some(reason) },
    }
}

#[export(namespace = "tty")]
pub fn job_give_back() {
    imp::give_back()
}

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::sync::Mutex;

    type Handle = *mut c_void;

    const JOB_OBJECT_QUERY: u32 = 0x0004;
    const SYNCHRONIZE: u32 = 0x0010_0000;
    const DIRECTORY_QUERY: u32 = 0x0001;
    const PROCESS_SET_QUOTA: u32 = 0x0100;
    const PROCESS_TERMINATE: u32 = 0x0001;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const PROCESS_DUP_HANDLE: u32 = 0x0040;
    const JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION: i32 = 1;
    const JOB_OBJECT_BASIC_PROCESS_ID_LIST: i32 = 3;
    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: i32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x2000;
    const JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK: u32 = 0x1000;
    const DUPLICATE_CLOSE_SOURCE: u32 = 0x0001;
    const DUPLICATE_SAME_ACCESS: u32 = 0x0002;
    const WAIT_OBJECT_0: u32 = 0;
    const ERROR_FILE_NOT_FOUND: u32 = 2;
    const ERROR_INVALID_PARAMETER: u32 = 87;
    const ERROR_ALREADY_EXISTS: u32 = 183;
    const STATUS_NO_MORE_ENTRIES: i32 = 0x8000_001A_u32 as i32;
    const STATUS_BUFFER_TOO_SMALL: i32 = 0xC000_0023_u32 as i32;
    const STATUS_BUFFER_OVERFLOW: i32 = 0x8000_0005_u32 as i32;
    const ERROR_MORE_DATA: u32 = 234;
    const MAXIMUM_WAIT_OBJECTS: usize = 64;
    const WAIT_FAILED: u32 = 0xFFFF_FFFF;
    const INFINITE: u32 = 0xFFFF_FFFF;
    const LISTING_RETRY_MS: u32 = 100;
    const FILETIME_AT_UNIX_EPOCH: u64 = 116_444_736_000_000_000;
    const OWNER_QUERY_ONLY: &str = "D:P(A;;0x100004;;;OW)";

    #[repr(C)]
    struct SecurityAttributes {
        length: u32,
        descriptor: *mut c_void,
        inherit: i32,
    }

    #[repr(C)]
    struct UnicodeString {
        length: u16,
        maximum_length: u16,
        buffer: *mut u16,
    }

    #[repr(C)]
    struct ObjectAttributes {
        length: u32,
        root: Handle,
        name: *mut UnicodeString,
        attributes: u32,
        descriptor: *mut c_void,
        quality_of_service: *mut c_void,
    }

    #[repr(C)]
    struct DirectoryEntry {
        name: UnicodeString,
        type_name: UnicodeString,
    }

    #[repr(C)]
    #[derive(Default)]
    struct Accounting {
        total_user_time: i64,
        total_kernel_time: i64,
        period_user_time: i64,
        period_kernel_time: i64,
        page_faults: u32,
        total_processes: u32,
        active_processes: u32,
        terminated_processes: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct ExtendedLimits {
        per_process_user_time: i64,
        per_job_user_time: i64,
        flags: u32,
        minimum_working_set: usize,
        maximum_working_set: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
        io_counters: [u64; 6],
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory: usize,
        peak_job_memory: usize,
    }

    #[repr(C)]
    #[derive(Default)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateJobObjectW(attributes: *mut SecurityAttributes, name: *const u16) -> Handle;
        fn OpenJobObjectW(access: u32, inherit: i32, name: *const u16) -> Handle;
        fn SetInformationJobObject(job: Handle, class: i32, info: *mut c_void, length: u32) -> i32;
        fn AssignProcessToJobObject(job: Handle, process: Handle) -> i32;
        fn IsProcessInJob(process: Handle, job: Handle, result: *mut i32) -> i32;
        fn QueryInformationJobObject(job: Handle, class: i32, info: *mut c_void, length: u32, returned: *mut u32) -> i32;
        fn GetCurrentProcess() -> Handle;
        fn DuplicateHandle(source_process: Handle, source: Handle, target_process: Handle, target: *mut Handle, access: u32, inherit: i32, options: u32) -> i32;
        fn WaitForMultipleObjects(count: u32, handles: *const Handle, all: i32, milliseconds: u32) -> u32;
        fn WaitForSingleObject(handle: Handle, milliseconds: u32) -> u32;
        fn Sleep(milliseconds: u32);
        fn GetCurrentProcessId() -> u32;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
        fn GetProcessTimes(process: Handle, creation: *mut FileTime, exit: *mut FileTime, kernel: *mut FileTime, user: *mut FileTime) -> i32;
        fn CloseHandle(handle: Handle) -> i32;
        fn GetLastError() -> u32;
        fn ProcessIdToSessionId(pid: u32, session: *mut u32) -> i32;
        fn LocalFree(memory: *mut c_void) -> *mut c_void;
    }

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl: *const u16, revision: u32, descriptor: *mut *mut c_void, size: *mut u32) -> i32;
    }

    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtOpenDirectoryObject(handle: *mut Handle, access: u32, attributes: *mut ObjectAttributes) -> i32;
        fn NtQueryDirectoryObject(handle: Handle, buffer: *mut c_void, length: u32, single: u8, restart: u8, context: *mut u32, returned: *mut u32) -> i32;
        fn NtClose(handle: Handle) -> i32;
    }

    struct Handed {
        pid: u32,
        began: f64,
        value: usize,
    }

    static JOBS: Mutex<Vec<usize>> = Mutex::new(Vec::new());
    static HANDED: Mutex<Vec<Handed>> = Mutex::new(Vec::new());

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn local(name: &str) -> Vec<u16> {
        wide(&format!("Local\\{name}"))
    }

    fn failed(what: &str) -> String {
        format!("{what} failed: {}", std::io::Error::from_raw_os_error(unsafe { GetLastError() } as i32))
    }

    fn keep(job: Handle) -> Result<u32, String> {
        let mut jobs = JOBS.lock().map_err(|_| "the job table is poisoned".to_string())?;
        jobs.push(job as usize);
        Ok(jobs.len() as u32)
    }

    fn held(id: u32) -> Result<Handle, String> {
        let jobs = JOBS.lock().map_err(|_| "the job table is poisoned".to_string())?;
        id.checked_sub(1).and_then(|at| jobs.get(at as usize)).map(|job| *job as Handle).ok_or_else(|| format!("no job {id} is held here"))
    }

    fn close_failing(job: Handle, reason: String) -> Result<u32, String> {
        unsafe { CloseHandle(job) };
        Err(reason)
    }

    pub fn create(name: Option<&str>, kill_on_close: bool) -> Result<u32, String> {
        let mut descriptor: *mut c_void = std::ptr::null_mut();
        if name.is_some() && unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(wide(OWNER_QUERY_ONLY).as_ptr(), 1, &mut descriptor, std::ptr::null_mut()) } == 0 {
            return Err(failed("ConvertStringSecurityDescriptorToSecurityDescriptorW"));
        }
        let mut attributes = SecurityAttributes { length: std::mem::size_of::<SecurityAttributes>() as u32, descriptor, inherit: 0 };
        let named = name.map(local);
        let job = unsafe { CreateJobObjectW(&mut attributes, named.as_ref().map_or(std::ptr::null(), |named| named.as_ptr())) };
        let error = unsafe { GetLastError() };
        if !descriptor.is_null() {
            unsafe { LocalFree(descriptor) };
        }
        if job.is_null() {
            return Err(failed("CreateJobObjectW"));
        }
        if name.is_some() && error == ERROR_ALREADY_EXISTS {
            return close_failing(job, format!("a job named {} was already there", name.unwrap_or_default()));
        }
        if kill_on_close && !limit(job, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE) {
            return close_failing(job, failed("SetInformationJobObject"));
        }
        keep(job).or_else(|reason| close_failing(job, reason))
    }

    fn limit(job: Handle, flags: u32) -> bool {
        let mut limits = ExtendedLimits { flags, ..ExtendedLimits::default() };
        let set = unsafe { SetInformationJobObject(job, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, (&mut limits as *mut ExtendedLimits).cast(), std::mem::size_of::<ExtendedLimits>() as u32) };
        set != 0
    }

    pub fn end_with(waiter: u32) -> Result<(), super::Unbound> {
        let process = unsafe { OpenProcess(PROCESS_DUP_HANDLE | PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, 0, waiter) };
        if process.is_null() {
            let error = unsafe { GetLastError() };
            return Err(if error == ERROR_INVALID_PARAMETER { super::Unbound::Gone(format!("process {waiter} has already ended")) } else { super::Unbound::Refused(failed(&format!("opening process {waiter}"))) });
        }
        let outcome = hand_over(process, waiter);
        unsafe { CloseHandle(process) };
        outcome
    }

    fn hand_over(waiter: Handle, pid: u32) -> Result<(), super::Unbound> {
        use super::Unbound::{Gone, Refused};
        let ended = || unsafe { WaitForSingleObject(waiter, 0) } == WAIT_OBJECT_0;
        if ended() {
            return Err(Gone(format!("process {pid} has already ended")));
        }
        let own = unsafe { GetCurrentProcess() };
        let began = began_ms(waiter).map_err(Refused)?;
        if began > began_ms(own).map_err(Refused)? {
            return Err(Gone(format!("process {pid} started after this one: its number now names another process")));
        }
        let job = unsafe { CreateJobObjectW(std::ptr::null_mut(), std::ptr::null()) };
        if job.is_null() {
            return Err(Refused(failed("CreateJobObjectW")));
        }
        if !limit(job, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK) {
            let reason = failed("SetInformationJobObject");
            unsafe { CloseHandle(job) };
            return Err(Refused(reason));
        }
        if unsafe { AssignProcessToJobObject(job, own) } == 0 {
            let reason = failed("AssignProcessToJobObject");
            unsafe { CloseHandle(job) };
            return Err(Refused(reason));
        }
        let mut handed: Handle = std::ptr::null_mut();
        if unsafe { DuplicateHandle(own, job, waiter, &mut handed, 0, 0, DUPLICATE_SAME_ACCESS) } == 0 {
            let reason = failed("DuplicateHandle");
            if limit(job, JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK) {
                unsafe { CloseHandle(job) };
            }
            return Err(if ended() { Gone(format!("process {pid} ended before the job reached it")) } else { Refused(reason) });
        }
        unsafe { CloseHandle(job) };
        if let Ok(mut handed_over) = HANDED.lock() {
            handed_over.push(Handed { pid, began, value: handed as usize });
        }
        Ok(())
    }

    pub fn give_back() {
        let handed_over = match HANDED.lock() {
            Ok(mut handed_over) => std::mem::take(&mut *handed_over),
            Err(_) => return,
        };
        let own = unsafe { GetCurrentProcess() };
        for one in handed_over {
            let waiter = unsafe { OpenProcess(PROCESS_DUP_HANDLE | PROCESS_QUERY_LIMITED_INFORMATION, 0, one.pid) };
            if waiter.is_null() {
                continue;
            }
            if created_at(waiter, one.pid, one.began).is_ok() {
                take_back(own, waiter, one.value as Handle);
            }
            unsafe { CloseHandle(waiter) };
        }
    }

    fn take_back(own: Handle, waiter: Handle, value: Handle) {
        let mut job: Handle = std::ptr::null_mut();
        if unsafe { DuplicateHandle(waiter, value, own, &mut job, 0, 0, DUPLICATE_SAME_ACCESS) } == 0 {
            return;
        }
        if handed_from_here(own, job) && limit(job, JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK) {
            unsafe { DuplicateHandle(waiter, value, std::ptr::null_mut(), std::ptr::null_mut(), 0, 0, DUPLICATE_CLOSE_SOURCE) };
        }
        unsafe { CloseHandle(job) };
    }

    fn handed_from_here(own: Handle, job: Handle) -> bool {
        let mut inside = 0;
        if unsafe { IsProcessInJob(own, job, &mut inside) } == 0 || inside == 0 {
            return false;
        }
        let mut limits = ExtendedLimits::default();
        let read = unsafe { QueryInformationJobObject(job, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, (&mut limits as *mut ExtendedLimits).cast(), std::mem::size_of::<ExtendedLimits>() as u32, std::ptr::null_mut()) };
        let handed = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
        read != 0 && limits.flags & handed == handed
    }

    pub fn open(name: &str) -> Result<u32, String> {
        let job = unsafe { OpenJobObjectW(JOB_OBJECT_QUERY | SYNCHRONIZE, 0, local(name).as_ptr()) };
        if job.is_null() {
            return Err(failed("OpenJobObjectW"));
        }
        keep(job).or_else(|reason| close_failing(job, reason))
    }

    fn process_handle(pid: u32, access: u32) -> Result<(Handle, bool), String> {
        if pid == 0 || pid == unsafe { GetCurrentProcessId() } {
            return Ok((unsafe { GetCurrentProcess() }, false));
        }
        let process = unsafe { OpenProcess(access, 0, pid) };
        if process.is_null() { Err(failed("OpenProcess")) } else { Ok((process, true)) }
    }

    pub fn assign(id: u32, pid: u32) -> Result<(), String> {
        let job = held(id)?;
        let (process, opened) = process_handle(pid, PROCESS_SET_QUOTA | PROCESS_TERMINATE)?;
        let assigned = unsafe { AssignProcessToJobObject(job, process) } != 0;
        let reason = if assigned { None } else { Some(failed("AssignProcessToJobObject")) };
        if opened {
            unsafe { CloseHandle(process) };
        }
        reason.map_or(Ok(()), Err)
    }

    pub fn processes(id: u32) -> Result<u32, String> {
        let job = held(id)?;
        let mut accounting = Accounting::default();
        if unsafe { QueryInformationJobObject(job, JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION, (&mut accounting as *mut Accounting).cast(), std::mem::size_of::<Accounting>() as u32, std::ptr::null_mut()) } == 0 {
            return Err(failed("QueryInformationJobObject"));
        }
        Ok(accounting.active_processes)
    }

    pub fn query_only(id: u32) -> Result<(), String> {
        let mut jobs = JOBS.lock().map_err(|_| "the job table is poisoned".to_string())?;
        let slot = id.checked_sub(1).and_then(|at| jobs.get_mut(at as usize)).ok_or_else(|| format!("no job {id} is held here"))?;
        let mut narrowed: Handle = std::ptr::null_mut();
        let own = unsafe { GetCurrentProcess() };
        if unsafe { DuplicateHandle(own, *slot as Handle, own, &mut narrowed, JOB_OBJECT_QUERY | SYNCHRONIZE, 0, 0) } == 0 {
            return Err(failed("DuplicateHandle"));
        }
        unsafe { CloseHandle(*slot as Handle) };
        *slot = narrowed as usize;
        Ok(())
    }

    fn others(job: Handle) -> Result<Vec<u32>, String> {
        let mut slots = 64usize;
        loop {
            let mut words = vec![0u64; 1 + slots];
            let length = (words.len() * 8) as u32;
            let read = unsafe { QueryInformationJobObject(job, JOB_OBJECT_BASIC_PROCESS_ID_LIST, words.as_mut_ptr().cast(), length, std::ptr::null_mut()) } != 0;
            if !read && unsafe { GetLastError() } != ERROR_MORE_DATA {
                return Err(failed("QueryInformationJobObject"));
            }
            let assigned = (words[0] & 0xFFFF_FFFF) as usize;
            let listed = ((words[0] >> 32) as usize).min(slots);
            if !read || assigned > listed {
                slots = assigned.max(slots * 2);
                continue;
            }
            let own = u64::from(unsafe { GetCurrentProcessId() });
            return Ok(words[1..1 + listed].iter().copied().filter(|pid| *pid != own).map(|pid| pid as u32).collect());
        }
    }

    pub fn await_alone(id: u32) -> Result<(), String> {
        let job = held(id)?;
        loop {
            let pids = others(job)?;
            if pids.is_empty() {
                return Ok(());
            }
            let handles: Vec<Handle> = pids.iter().take(MAXIMUM_WAIT_OBJECTS).map(|pid| unsafe { OpenProcess(SYNCHRONIZE, 0, *pid) }).filter(|process| !process.is_null()).collect();
            if handles.is_empty() {
                unsafe { Sleep(LISTING_RETRY_MS) };
                continue;
            }
            let waited = unsafe { WaitForMultipleObjects(handles.len() as u32, handles.as_ptr(), 0, INFINITE) };
            for process in &handles {
                unsafe { CloseHandle(*process) };
            }
            if waited == WAIT_FAILED {
                return Err(failed("WaitForMultipleObjects"));
            }
        }
    }

    fn named_objects() -> Result<Vec<u16>, String> {
        let mut session = 0u32;
        if unsafe { ProcessIdToSessionId(GetCurrentProcessId(), &mut session) } == 0 {
            return Err(failed("ProcessIdToSessionId"));
        }
        let path = if session == 0 { "\\BaseNamedObjects".to_string() } else { format!("\\Sessions\\{session}\\BaseNamedObjects") };
        Ok(path.encode_utf16().collect())
    }

    fn text(name: &UnicodeString) -> String {
        if name.buffer.is_null() {
            return String::new();
        }
        String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(name.buffer, usize::from(name.length) / 2) })
    }

    fn job_names(prefix: &str) -> Result<Vec<String>, String> {
        let mut path = named_objects()?;
        let bytes = (path.len() * 2) as u16;
        let mut name = UnicodeString { length: bytes, maximum_length: bytes, buffer: path.as_mut_ptr() };
        let mut attributes = ObjectAttributes { length: std::mem::size_of::<ObjectAttributes>() as u32, root: std::ptr::null_mut(), name: &mut name, attributes: 0, descriptor: std::ptr::null_mut(), quality_of_service: std::ptr::null_mut() };
        let mut directory: Handle = std::ptr::null_mut();
        let status = unsafe { NtOpenDirectoryObject(&mut directory, DIRECTORY_QUERY, &mut attributes) };
        if status < 0 {
            return Err(format!("NtOpenDirectoryObject failed with status {:#x}", status as u32));
        }
        let mut names = Vec::new();
        let mut buffer = vec![0u64; 512];
        let mut context = 0u32;
        let mut restart = 1u8;
        let outcome = loop {
            let mut needed = 0u32;
            let status = unsafe { NtQueryDirectoryObject(directory, buffer.as_mut_ptr().cast(), (buffer.len() * 8) as u32, 1, restart, &mut context, &mut needed) };
            if status == STATUS_NO_MORE_ENTRIES {
                break Ok(names);
            }
            if (status == STATUS_BUFFER_TOO_SMALL || status == STATUS_BUFFER_OVERFLOW) && needed as usize > buffer.len() * 8 {
                buffer = vec![0u64; (needed as usize).div_ceil(8)];
                continue;
            }
            restart = 0;
            if status < 0 {
                break Err(format!("NtQueryDirectoryObject failed with status {:#x}", status as u32));
            }
            let entry = unsafe { &*(buffer.as_ptr() as *const DirectoryEntry) };
            let found = text(&entry.name);
            if text(&entry.type_name) == "Job" && found.starts_with(prefix) {
                names.push(found);
            }
        };
        unsafe { NtClose(directory) };
        outcome
    }

    fn began_ms(process: Handle) -> Result<f64, String> {
        let (mut created, mut exited, mut kernel, mut user) = (FileTime::default(), FileTime::default(), FileTime::default(), FileTime::default());
        if unsafe { GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user) } == 0 {
            return Err(failed("GetProcessTimes"));
        }
        let ticks = (u64::from(created.high) << 32) | u64::from(created.low);
        Ok(ticks.saturating_sub(FILETIME_AT_UNIX_EPOCH) as f64 / 10_000.0)
    }

    fn created_at(process: Handle, pid: u32, created_ms: f64) -> Result<(), String> {
        let began = began_ms(process)?;
        if (began - created_ms).abs() < 1.0 { Ok(()) } else { Err(format!("process {pid} is not the process that was asked about: its number now names another process")) }
    }

    pub fn holding(pid: u32, prefix: &str, created_ms: Option<f64>) -> Result<Vec<String>, String> {
        let (process, opened) = process_handle(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
        let outcome = created_ms.map_or(Ok(()), |created_ms| created_at(process, pid, created_ms)).and_then(|()| job_names(prefix)).and_then(|names| {
            let mut inside = Vec::new();
            let mut unread = None;
            for name in names {
                let job = unsafe { OpenJobObjectW(JOB_OBJECT_QUERY, 0, local(&name).as_ptr()) };
                if job.is_null() {
                    if unsafe { GetLastError() } != ERROR_FILE_NOT_FOUND {
                        unread.get_or_insert_with(|| failed(&format!("opening the job {name}")));
                    }
                    continue;
                }
                let mut held = 0i32;
                let asked = unsafe { IsProcessInJob(process, job, &mut held) } != 0;
                if !asked {
                    unread.get_or_insert_with(|| failed(&format!("asking the job {name} about process {pid}")));
                }
                unsafe { CloseHandle(job) };
                if asked && held != 0 {
                    inside.push(name);
                }
            }
            match unread {
                Some(reason) if inside.is_empty() => Err(reason),
                _ => Ok(inside),
            }
        });
        if opened {
            unsafe { CloseHandle(process) };
        }
        outcome
    }
}

#[cfg(not(windows))]
mod imp {
    const UNSUPPORTED: &str = "unsupported";

    pub fn create(_name: Option<&str>, _kill_on_close: bool) -> Result<u32, String> {
        Err(UNSUPPORTED.to_string())
    }

    pub fn open(_name: &str) -> Result<u32, String> {
        Err(UNSUPPORTED.to_string())
    }

    pub fn assign(_job: u32, _pid: u32) -> Result<(), String> {
        Err(UNSUPPORTED.to_string())
    }

    pub fn processes(_job: u32) -> Result<u32, String> {
        Err(UNSUPPORTED.to_string())
    }

    pub fn query_only(_job: u32) -> Result<(), String> {
        Err(UNSUPPORTED.to_string())
    }

    pub fn await_alone(_job: u32) -> Result<(), String> {
        Err(UNSUPPORTED.to_string())
    }

    pub fn holding(_pid: u32, _prefix: &str, _created_ms: Option<f64>) -> Result<Vec<String>, String> {
        Err(UNSUPPORTED.to_string())
    }

    pub fn end_with(_waiter: u32) -> Result<(), super::Unbound> {
        Err(super::Unbound::Refused(UNSUPPORTED.to_string()))
    }

    pub fn give_back() {}
}
