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
pub fn job_processes(job: u32) -> JobProcessesAnswer {
    match imp::processes(job) {
        Ok(processes) => JobProcessesAnswer { processes: Some(processes), reason: None },
        Err(reason) => JobProcessesAnswer { processes: None, reason: Some(reason) },
    }
}

#[export(namespace = "tty")]
pub fn jobs_holding(pid: u32, prefix: String) -> JobNamesAnswer {
    match imp::holding(pid, &prefix) {
        Ok(names) => JobNamesAnswer { names, reason: None },
        Err(reason) => JobNamesAnswer { names: Vec::new(), reason: Some(reason) },
    }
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
    const JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION: i32 = 1;
    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: i32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x2000;
    const ERROR_ALREADY_EXISTS: u32 = 183;
    const STATUS_NO_MORE_ENTRIES: i32 = 0x8000_001A_u32 as i32;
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

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateJobObjectW(attributes: *mut SecurityAttributes, name: *const u16) -> Handle;
        fn OpenJobObjectW(access: u32, inherit: i32, name: *const u16) -> Handle;
        fn SetInformationJobObject(job: Handle, class: i32, info: *mut c_void, length: u32) -> i32;
        fn AssignProcessToJobObject(job: Handle, process: Handle) -> i32;
        fn IsProcessInJob(process: Handle, job: Handle, result: *mut i32) -> i32;
        fn QueryInformationJobObject(job: Handle, class: i32, info: *mut c_void, length: u32, returned: *mut u32) -> i32;
        fn GetCurrentProcess() -> Handle;
        fn GetCurrentProcessId() -> u32;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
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

    static JOBS: Mutex<Vec<usize>> = Mutex::new(Vec::new());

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
        if kill_on_close {
            let mut limits = ExtendedLimits { flags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, ..ExtendedLimits::default() };
            if unsafe { SetInformationJobObject(job, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, (&mut limits as *mut ExtendedLimits).cast(), std::mem::size_of::<ExtendedLimits>() as u32) } == 0 {
                return close_failing(job, failed("SetInformationJobObject"));
            }
        }
        keep(job).or_else(|reason| close_failing(job, reason))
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
            let status = unsafe { NtQueryDirectoryObject(directory, buffer.as_mut_ptr().cast(), (buffer.len() * 8) as u32, 1, restart, &mut context, std::ptr::null_mut()) };
            restart = 0;
            if status == STATUS_NO_MORE_ENTRIES {
                break Ok(names);
            }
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

    pub fn holding(pid: u32, prefix: &str) -> Result<Vec<String>, String> {
        let (process, opened) = process_handle(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
        let outcome = job_names(prefix).map(|names| {
            names
                .into_iter()
                .filter(|name| {
                    let job = unsafe { OpenJobObjectW(JOB_OBJECT_QUERY, 0, local(name).as_ptr()) };
                    if job.is_null() {
                        return false;
                    }
                    let mut inside = 0i32;
                    let asked = unsafe { IsProcessInJob(process, job, &mut inside) } != 0;
                    unsafe { CloseHandle(job) };
                    asked && inside != 0
                })
                .collect()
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

    pub fn holding(_pid: u32, _prefix: &str) -> Result<Vec<String>, String> {
        Err(UNSUPPORTED.to_string())
    }
}
