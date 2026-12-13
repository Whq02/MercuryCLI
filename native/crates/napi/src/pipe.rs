use mercury_boundary::export;
use napi::threadsafe_function::ThreadsafeFunction;

#[export(object, namespace = "tty")]
pub struct PipePeer {
    pub fd: Option<i32>,
    pub pid: Option<u32>,
    pub created_ms: Option<f64>,
    pub reason: Option<String>,
}

#[export(object, namespace = "tty")]
pub struct PipeServerAnswer {
    pub server: Option<u32>,
    pub reason: Option<String>,
}

pub type OnPeer = ThreadsafeFunction<PipePeer, (), PipePeer, napi::Status, false>;

#[export(namespace = "tty")]
pub fn pipe_serve(name: String, #[napi(ts_arg_type = "(peer: tty.PipePeer) => void")] on_peer: OnPeer) -> PipeServerAnswer {
    match imp::serve(&name, on_peer) {
        Ok(server) => PipeServerAnswer { server: Some(server), reason: None },
        Err(reason) => PipeServerAnswer { server: None, reason: Some(reason) },
    }
}

#[export(namespace = "tty")]
pub fn pipe_close(server: u32) -> Option<String> {
    imp::close(server).err()
}

#[export(namespace = "tty")]
pub fn pipe_connect(name: String, wait_ms: u32, #[napi(ts_arg_type = "(peer: tty.PipePeer) => void")] on_peer: OnPeer) -> Option<String> {
    imp::knock(name, wait_ms, on_peer).err()
}

#[cfg(windows)]
mod imp {
    use super::{OnPeer, PipePeer};
    use napi::threadsafe_function::ThreadsafeFunctionCallMode;
    use std::ffi::c_void;
    use std::sync::Mutex;
    use std::thread::JoinHandle;

    type Handle = *mut c_void;
    type OpenOsfhandle = unsafe extern "C" fn(Handle) -> i32;

    const INVALID_HANDLE: Handle = -1isize as Handle;
    const PIPE_ACCESS_DUPLEX: u32 = 0x0000_0003;
    const FILE_FLAG_OVERLAPPED: u32 = 0x4000_0000;
    const FILE_FLAG_FIRST_PIPE_INSTANCE: u32 = 0x0008_0000;
    const PIPE_REJECT_REMOTE_CLIENTS: u32 = 0x0000_0008;
    const PIPE_UNLIMITED_INSTANCES: u32 = 255;
    const PIPE_BUFFER: u32 = 65536;
    const LOCAL_PIPES: &str = r"\\.\pipe\";
    const GENERIC_READ: u32 = 0x8000_0000;
    const GENERIC_WRITE: u32 = 0x4000_0000;
    const OPEN_EXISTING: u32 = 3;
    const SECURITY_SQOS_PRESENT: u32 = 0x0010_0000;
    const SECURITY_IDENTIFICATION: u32 = 0x0001_0000;
    const NMPWAIT_WAIT_FOREVER: u32 = 0xFFFF_FFFF;
    const ERROR_PIPE_BUSY: u32 = 231;
    const ERROR_IO_PENDING: u32 = 997;
    const ERROR_PIPE_CONNECTED: u32 = 535;
    const WAIT_OBJECT_0: u32 = 0;
    const INFINITE: u32 = 0xFFFF_FFFF;
    const TOKEN_QUERY: u32 = 0x0008;
    const TOKEN_USER: i32 = 1;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const STILL_ACTIVE: u32 = 259;
    const FILETIME_AT_UNIX_EPOCH: u64 = 116_444_736_000_000_000;

    #[repr(C)]
    struct SecurityAttributes {
        length: u32,
        descriptor: *mut c_void,
        inherit: i32,
    }

    #[repr(C)]
    struct Overlapped {
        internal: usize,
        internal_high: usize,
        offset: u32,
        offset_high: u32,
        event: Handle,
    }

    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    impl FileTime {
        fn ticks(self) -> u64 {
            (u64::from(self.high) << 32) | u64::from(self.low)
        }
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateNamedPipeW(name: *const u16, open_mode: u32, pipe_mode: u32, instances: u32, out_size: u32, in_size: u32, timeout: u32, attributes: *mut SecurityAttributes) -> Handle;
        fn ConnectNamedPipe(pipe: Handle, overlapped: *mut Overlapped) -> i32;
        fn GetNamedPipeClientProcessId(pipe: Handle, pid: *mut u32) -> i32;
        fn GetNamedPipeServerProcessId(pipe: Handle, pid: *mut u32) -> i32;
        fn CreateFileW(name: *const u16, access: u32, share: u32, attributes: *mut SecurityAttributes, disposition: u32, flags: u32, template: Handle) -> Handle;
        fn WaitNamedPipeW(name: *const u16, timeout: u32) -> i32;
        fn GetTickCount64() -> u64;
        fn GetOverlappedResult(file: Handle, overlapped: *mut Overlapped, transferred: *mut u32, wait: i32) -> i32;
        fn CancelIoEx(file: Handle, overlapped: *mut Overlapped) -> i32;
        fn CreateEventW(attributes: *mut SecurityAttributes, manual_reset: i32, initial: i32, name: *const u16) -> Handle;
        fn SetEvent(event: Handle) -> i32;
        fn WaitForMultipleObjects(count: u32, handles: *const Handle, all: i32, milliseconds: u32) -> u32;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
        fn GetProcessTimes(process: Handle, creation: *mut FileTime, exit: *mut FileTime, kernel: *mut FileTime, user: *mut FileTime) -> i32;
        fn GetExitCodeProcess(process: Handle, code: *mut u32) -> i32;
        fn GetSystemTimePreciseAsFileTime(now: *mut FileTime);
        fn GetCurrentProcess() -> Handle;
        fn GetModuleHandleW(name: *const u16) -> Handle;
        fn GetProcAddress(module: Handle, name: *const u8) -> *mut c_void;
        fn CloseHandle(handle: Handle) -> i32;
        fn GetLastError() -> u32;
        fn LocalFree(memory: *mut c_void) -> *mut c_void;
    }

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn OpenProcessToken(process: Handle, access: u32, token: *mut Handle) -> i32;
        fn GetTokenInformation(token: Handle, class: i32, info: *mut c_void, length: u32, returned: *mut u32) -> i32;
        fn ConvertSidToStringSidW(sid: *mut c_void, text: *mut *mut u16) -> i32;
        fn ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl: *const u16, revision: u32, descriptor: *mut *mut c_void, size: *mut u32) -> i32;
    }

    struct Server {
        stop: usize,
        thread: JoinHandle<()>,
    }

    static SERVERS: Mutex<Vec<Option<Server>>> = Mutex::new(Vec::new());

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn failed(what: &str) -> String {
        format!("{what} failed: {}", std::io::Error::from_raw_os_error(unsafe { GetLastError() } as i32))
    }

    fn sid_of(process: Handle) -> Result<String, String> {
        let mut token: Handle = std::ptr::null_mut();
        if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
            return Err(failed("OpenProcessToken"));
        }
        let mut length = 0u32;
        unsafe { GetTokenInformation(token, TOKEN_USER, std::ptr::null_mut(), 0, &mut length) };
        let mut buffer = vec![0usize; (length as usize).div_ceil(std::mem::size_of::<usize>())];
        let read = unsafe { GetTokenInformation(token, TOKEN_USER, buffer.as_mut_ptr().cast(), length, &mut length) };
        let read = if read == 0 { Err(failed("GetTokenInformation")) } else { Ok(()) };
        unsafe { CloseHandle(token) };
        read?;
        let mut text: *mut u16 = std::ptr::null_mut();
        if unsafe { ConvertSidToStringSidW(buffer[0] as *mut c_void, &mut text) } == 0 {
            return Err(failed("ConvertSidToStringSidW"));
        }
        let length = (0..).take_while(|&at| unsafe { *text.add(at) } != 0).count();
        let sid = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(text, length) });
        unsafe { LocalFree(text.cast()) };
        Ok(sid)
    }

    fn own_sid() -> Result<String, String> {
        sid_of(unsafe { GetCurrentProcess() })
    }

    fn owner_only() -> Result<usize, String> {
        let sid = own_sid()?;
        let sddl = wide(&format!("O:{sid}D:P(A;;GA;;;{sid})"));
        let mut descriptor: *mut c_void = std::ptr::null_mut();
        if unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), 1, &mut descriptor, std::ptr::null_mut()) } == 0 {
            return Err(failed("ConvertStringSecurityDescriptorToSecurityDescriptorW"));
        }
        Ok(descriptor as usize)
    }

    fn instance(name: &[u16], descriptor: usize, first: bool) -> Result<Handle, String> {
        let mut attributes = SecurityAttributes { length: std::mem::size_of::<SecurityAttributes>() as u32, descriptor: descriptor as *mut c_void, inherit: 0 };
        let mode = PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | if first { FILE_FLAG_FIRST_PIPE_INSTANCE } else { 0 };
        let pipe = unsafe { CreateNamedPipeW(name.as_ptr(), mode, PIPE_REJECT_REMOTE_CLIENTS, PIPE_UNLIMITED_INSTANCES, PIPE_BUFFER, PIPE_BUFFER, 0, &mut attributes) };
        if pipe == INVALID_HANDLE { Err(failed("CreateNamedPipeW")) } else { Ok(pipe) }
    }

    fn now() -> FileTime {
        let mut now = FileTime::default();
        unsafe { GetSystemTimePreciseAsFileTime(&mut now) };
        now
    }

    fn refused(pipe: Handle, pid: Option<u32>, reason: String) -> PipePeer {
        unsafe { CloseHandle(pipe) };
        PipePeer { fd: None, pid, created_ms: None, reason: Some(reason) }
    }

    struct Process(Handle);

    impl Drop for Process {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }

    fn living(pid: u32, connected: FileTime) -> Result<(Process, FileTime), String> {
        let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if process.is_null() {
            return Err(failed(&format!("OpenProcess({pid})")));
        }
        let process = Process(process);
        let (mut created, mut exited, mut kernel, mut user) = (FileTime::default(), FileTime::default(), FileTime::default(), FileTime::default());
        let mut code = 0u32;
        if unsafe { GetProcessTimes(process.0, &mut created, &mut exited, &mut kernel, &mut user) } == 0 || unsafe { GetExitCodeProcess(process.0, &mut code) } == 0 {
            return Err(failed(&format!("reading process {pid}")));
        }
        if code != STILL_ACTIVE {
            return Err(format!("process {pid} ended before its connection was read"));
        }
        if created.ticks() > connected.ticks() {
            return Err(format!("process {pid} began after the connection was made, so it is not the process on its other end"));
        }
        Ok((process, created))
    }

    fn handed(pipe: Handle, pid: Option<u32>, named: Result<FileTime, String>, open_fd: OpenOsfhandle) -> PipePeer {
        let fd = unsafe { open_fd(pipe) };
        if fd < 0 {
            return refused(pipe, pid, "uv_open_osfhandle gave no descriptor".to_string());
        }
        match named {
            Ok(created) => PipePeer { fd: Some(fd), pid, created_ms: Some(created.ticks().saturating_sub(FILETIME_AT_UNIX_EPOCH) as f64 / 10_000.0), reason: None },
            Err(reason) => PipePeer { fd: Some(fd), pid, created_ms: None, reason: Some(reason) },
        }
    }

    fn peer(pipe: Handle, connected: FileTime, open_fd: OpenOsfhandle) -> PipePeer {
        let mut pid = 0u32;
        if unsafe { GetNamedPipeClientProcessId(pipe, &mut pid) } == 0 {
            return refused(pipe, None, failed("GetNamedPipeClientProcessId"));
        }
        match living(pid, connected) {
            Ok((_, created)) => handed(pipe, Some(pid), Ok(created), open_fd),
            Err(reason) => refused(pipe, Some(pid), reason),
        }
    }

    fn opened(name: &str, wait_ms: u32) -> Result<Handle, String> {
        if !name.starts_with(LOCAL_PIPES) {
            return Err(format!("{name} names no pipe of this machine"));
        }
        let name = wide(name);
        let until = unsafe { GetTickCount64() }.saturating_add(u64::from(wait_ms));
        loop {
            let pipe = unsafe { CreateFileW(name.as_ptr(), GENERIC_READ | GENERIC_WRITE, 0, std::ptr::null_mut(), OPEN_EXISTING, FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, std::ptr::null_mut()) };
            if pipe != INVALID_HANDLE {
                return Ok(pipe);
            }
            if unsafe { GetLastError() } != ERROR_PIPE_BUSY {
                return Err(failed("CreateFileW"));
            }
            let left = until.saturating_sub(unsafe { GetTickCount64() }).min(u64::from(NMPWAIT_WAIT_FOREVER - 1)) as u32;
            if left == 0 {
                return Err(format!("every instance of the pipe stayed busy for {wait_ms} ms"));
            }
            if unsafe { WaitNamedPipeW(name.as_ptr(), left) } == 0 {
                return Err(failed("WaitNamedPipeW"));
            }
        }
    }

    fn server(pipe: Handle, connected: FileTime, open_fd: OpenOsfhandle) -> PipePeer {
        let mut pid = 0u32;
        if unsafe { GetNamedPipeServerProcessId(pipe, &mut pid) } == 0 {
            return handed(pipe, None, Err(failed("GetNamedPipeServerProcessId")), open_fd);
        }
        let named = living(pid, connected).and_then(|(process, created)| {
            let user = sid_of(process.0).map_err(|reason| format!("the user process {pid} runs as could not be read: {reason}"))?;
            if user == own_sid()? { Ok(created) } else { Err(format!("process {pid} runs as another user")) }
        });
        handed(pipe, Some(pid), named, open_fd)
    }

    enum Connect {
        Made,
        Failed,
        Stopped,
    }

    fn connect(pipe: Handle, event: Handle, stop: Handle) -> Connect {
        let mut overlapped = Overlapped { internal: 0, internal_high: 0, offset: 0, offset_high: 0, event };
        let mut transferred = 0u32;
        if unsafe { ConnectNamedPipe(pipe, &mut overlapped) } != 0 {
            return Connect::Made;
        }
        match unsafe { GetLastError() } {
            ERROR_PIPE_CONNECTED => Connect::Made,
            ERROR_IO_PENDING => {
                let waits = [event, stop];
                if unsafe { WaitForMultipleObjects(2, waits.as_ptr(), 0, INFINITE) } == WAIT_OBJECT_0 {
                    if unsafe { GetOverlappedResult(pipe, &mut overlapped, &mut transferred, 0) } != 0 { Connect::Made } else { Connect::Failed }
                } else {
                    unsafe {
                        CancelIoEx(pipe, &mut overlapped);
                        GetOverlappedResult(pipe, &mut overlapped, &mut transferred, 1);
                    }
                    Connect::Stopped
                }
            }
            _ => Connect::Failed,
        }
    }

    fn accept(name: Vec<u16>, descriptor: usize, first: usize, stop: usize, open_fd: OpenOsfhandle, on_peer: OnPeer) {
        let tell = |peer: PipePeer| on_peer.call(peer, ThreadsafeFunctionCallMode::NonBlocking);
        let event = unsafe { CreateEventW(std::ptr::null_mut(), 1, 0, std::ptr::null()) };
        let mut pipe = first as Handle;
        loop {
            let made = connect(pipe, event, stop as Handle);
            if let Connect::Stopped = made {
                unsafe { CloseHandle(pipe) };
                break;
            }
            let at = now();
            let next = instance(&name, descriptor, false);
            if let Connect::Made = made {
                tell(peer(pipe, at, open_fd));
            } else {
                unsafe { CloseHandle(pipe) };
            }
            match next {
                Ok(fresh) => pipe = fresh,
                Err(reason) => {
                    tell(PipePeer { fd: None, pid: None, created_ms: None, reason: Some(format!("the pipe server stopped: {reason}")) });
                    break;
                }
            }
        }
        unsafe {
            CloseHandle(event);
            LocalFree(descriptor as *mut c_void);
        }
    }

    fn hand_to_host() -> Result<OpenOsfhandle, String> {
        let open_fd = unsafe { GetProcAddress(GetModuleHandleW(std::ptr::null()), c"uv_open_osfhandle".as_ptr().cast()) };
        if open_fd.is_null() {
            return Err("this host offers no uv_open_osfhandle to hand a pipe to".to_string());
        }
        Ok(unsafe { std::mem::transmute::<*mut c_void, OpenOsfhandle>(open_fd) })
    }

    pub fn knock(name: String, wait_ms: u32, on_peer: OnPeer) -> Result<(), String> {
        let open_fd = hand_to_host()?;
        let open = move || {
            let peer = match opened(&name, wait_ms) {
                Ok(pipe) => server(pipe, now(), open_fd),
                Err(reason) => PipePeer { fd: None, pid: None, created_ms: None, reason: Some(reason) },
            };
            on_peer.call(peer, ThreadsafeFunctionCallMode::NonBlocking);
        };
        std::thread::Builder::new().spawn(open).map(drop).map_err(|error| format!("the thread that opens the pipe did not start: {error}"))
    }

    pub fn serve(name: &str, on_peer: OnPeer) -> Result<u32, String> {
        let open_fd = hand_to_host()?;
        let descriptor = owner_only()?;
        let name = wide(name);
        let first = match instance(&name, descriptor, true) {
            Ok(pipe) => pipe as usize,
            Err(reason) => {
                unsafe { LocalFree(descriptor as *mut c_void) };
                return Err(reason);
            }
        };
        let stop = unsafe { CreateEventW(std::ptr::null_mut(), 1, 0, std::ptr::null()) };
        if stop.is_null() {
            let reason = failed("CreateEventW");
            unsafe {
                CloseHandle(first as Handle);
                LocalFree(descriptor as *mut c_void);
            }
            return Err(reason);
        }
        let stop = stop as usize;
        let thread = std::thread::spawn(move || accept(name, descriptor, first, stop, open_fd, on_peer));
        let mut servers = SERVERS.lock().map_err(|_| "the pipe server table is poisoned".to_string())?;
        servers.push(Some(Server { stop, thread }));
        Ok(servers.len() as u32)
    }

    pub fn close(id: u32) -> Result<(), String> {
        let server = {
            let mut servers = SERVERS.lock().map_err(|_| "the pipe server table is poisoned".to_string())?;
            id.checked_sub(1).and_then(|at| servers.get_mut(at as usize)).and_then(Option::take).ok_or_else(|| format!("no pipe server {id} runs here"))?
        };
        unsafe { SetEvent(server.stop as Handle) };
        let joined = server.thread.join();
        unsafe { CloseHandle(server.stop as Handle) };
        joined.map_err(|_| format!("pipe server {id} ended in a panic"))
    }
}

#[cfg(not(windows))]
mod imp {
    use super::OnPeer;

    const UNSUPPORTED: &str = "unsupported";

    pub fn serve(_name: &str, _on_peer: OnPeer) -> Result<u32, String> {
        Err(UNSUPPORTED.to_string())
    }

    pub fn close(_server: u32) -> Result<(), String> {
        Err(UNSUPPORTED.to_string())
    }

    pub fn knock(_name: String, _wait_ms: u32, _on_peer: OnPeer) -> Result<(), String> {
        Err(UNSUPPORTED.to_string())
    }
}
