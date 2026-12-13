use mercury_boundary::export;

#[export(object, namespace = "tty")]
pub struct TcpPeerAnswer {
    pub pid: Option<u32>,
    pub created_ms: Option<f64>,
    pub reason: Option<String>,
}

#[export(object, namespace = "tty")]
pub struct TcpListenerAnswer {
    pub pid: Option<u32>,
    pub reason: Option<String>,
}

#[export(namespace = "tty")]
pub fn tcp_peer(door_port: u32, peer_port: u32) -> TcpPeerAnswer {
    imp::peer(door_port, peer_port)
}

#[export(namespace = "tty")]
pub fn tcp_listener(port: u32) -> TcpListenerAnswer {
    match imp::listener(port) {
        Ok(pid) => TcpListenerAnswer { pid, reason: None },
        Err(reason) => TcpListenerAnswer { pid: None, reason: Some(reason) },
    }
}

#[cfg(windows)]
mod imp {
    use super::TcpPeerAnswer;
    use std::ffi::c_void;

    type Handle = *mut c_void;

    const AF_INET: u32 = 2;
    const TCP_TABLE_OWNER_MODULE_LISTENER: i32 = 6;
    const TCP_TABLE_OWNER_MODULE_CONNECTIONS: i32 = 7;
    const NO_ERROR: u32 = 0;
    const ERROR_ACCESS_DENIED: u32 = 5;
    const ERROR_INVALID_PARAMETER: u32 = 87;
    const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
    const TCP_STATE_CLOSED: u32 = 1;
    const TCP_STATE_TIME_WAIT: u32 = 11;
    const TCP_STATE_DELETE_TCB: u32 = 12;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const TOKEN_QUERY: u32 = 0x0008;
    const TOKEN_USER: i32 = 1;
    const STILL_ACTIVE: u32 = 259;
    const FILETIME_AT_UNIX_EPOCH: u64 = 116_444_736_000_000_000;
    const SYSTEM_CLOCK_STEP_TICKS: u64 = 156_250;
    const TABLE_READS: usize = 8;
    const ROWS_AT: usize = 8;
    const LOOPBACK: [u8; 4] = [127, 0, 0, 1];
    const EVERY_ADDRESS: [u8; 4] = [0, 0, 0, 0];

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Row {
        state: u32,
        local_address: u32,
        local_port: u32,
        remote_address: u32,
        remote_port: u32,
        owner: u32,
        bound: i64,
        module: [u64; 16],
    }

    const _: () = assert!(std::mem::size_of::<Row>() == 160);

    impl Row {
        fn local(&self) -> ([u8; 4], u32) {
            (self.local_address.to_ne_bytes(), port(self.local_port))
        }

        fn remote(&self) -> ([u8; 4], u32) {
            (self.remote_address.to_ne_bytes(), port(self.remote_port))
        }

        fn stands(&self) -> bool {
            !matches!(self.state, TCP_STATE_CLOSED | TCP_STATE_TIME_WAIT | TCP_STATE_DELETE_TCB)
        }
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

    #[link(name = "iphlpapi")]
    unsafe extern "system" {
        fn GetExtendedTcpTable(table: *mut c_void, size: *mut u32, order: i32, family: u32, class: i32, reserved: u32) -> u32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
        fn GetProcessTimes(process: Handle, creation: *mut FileTime, exit: *mut FileTime, kernel: *mut FileTime, user: *mut FileTime) -> i32;
        fn GetExitCodeProcess(process: Handle, code: *mut u32) -> i32;
        fn GetCurrentProcess() -> Handle;
        fn CloseHandle(handle: Handle) -> i32;
        fn GetLastError() -> u32;
    }

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn OpenProcessToken(process: Handle, access: u32, token: *mut Handle) -> i32;
        fn GetTokenInformation(token: Handle, class: i32, info: *mut c_void, length: u32, returned: *mut u32) -> i32;
        fn EqualSid(one: *mut c_void, other: *mut c_void) -> i32;
    }

    enum Owner {
        Ours(f64),
        AnotherUsers,
    }

    fn port(field: u32) -> u32 {
        u32::from(u16::from_be(field as u16))
    }

    fn said(what: &str, code: u32) -> String {
        format!("{what} failed: {}", std::io::Error::from_raw_os_error(code as i32))
    }

    fn rows(class: i32) -> Result<Vec<Row>, String> {
        let mut size = 0u32;
        let mut table: Vec<u64> = Vec::new();
        for _ in 0..TABLE_READS {
            let held = if table.is_empty() { std::ptr::null_mut() } else { table.as_mut_ptr().cast() };
            let status = unsafe { GetExtendedTcpTable(held, &mut size, 0, AF_INET, class, 0) };
            if status == ERROR_INSUFFICIENT_BUFFER {
                table = vec![0u64; (size as usize).div_ceil(8)];
                continue;
            }
            if status != NO_ERROR {
                return Err(said("GetExtendedTcpTable", status));
            }
            if table.is_empty() {
                return Ok(Vec::new());
            }
            let fits = (table.len() * 8 - ROWS_AT) / std::mem::size_of::<Row>();
            let listed = (table[0] as u32 as usize).min(fits);
            let first = unsafe { table.as_ptr().cast::<u8>().add(ROWS_AT).cast::<Row>() };
            return Ok(unsafe { std::slice::from_raw_parts(first, listed) }.to_vec());
        }
        Err(format!("GetExtendedTcpTable asked for a larger buffer {TABLE_READS} times"))
    }

    fn user(process: Handle) -> Result<Option<Vec<usize>>, String> {
        let mut token: Handle = std::ptr::null_mut();
        if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
            let code = unsafe { GetLastError() };
            return if code == ERROR_ACCESS_DENIED { Ok(None) } else { Err(said("OpenProcessToken", code)) };
        }
        let mut length = 0u32;
        unsafe { GetTokenInformation(token, TOKEN_USER, std::ptr::null_mut(), 0, &mut length) };
        let mut held = vec![0usize; (length as usize).div_ceil(std::mem::size_of::<usize>()).max(1)];
        let read = unsafe { GetTokenInformation(token, TOKEN_USER, held.as_mut_ptr().cast(), length, &mut length) } != 0;
        let code = unsafe { GetLastError() };
        unsafe { CloseHandle(token) };
        if read { Ok(Some(held)) } else { Err(said("GetTokenInformation", code)) }
    }

    fn owner(process: Handle, pid: u32, bound: i64) -> Result<Owner, String> {
        let Some(theirs) = user(process)? else {
            return Ok(Owner::AnotherUsers);
        };
        let own = user(unsafe { GetCurrentProcess() })?.ok_or_else(|| "this process could not read its own user".to_string())?;
        if unsafe { EqualSid(theirs[0] as *mut c_void, own[0] as *mut c_void) } == 0 {
            return Ok(Owner::AnotherUsers);
        }
        let (mut created, mut exited, mut kernel, mut spent) = (FileTime::default(), FileTime::default(), FileTime::default(), FileTime::default());
        let mut code = 0u32;
        if unsafe { GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut spent) } == 0 || unsafe { GetExitCodeProcess(process, &mut code) } == 0 {
            return Err(said(&format!("reading process {pid}"), unsafe { GetLastError() }));
        }
        if code != STILL_ACTIVE {
            return Err(format!("process {pid} ended before it could be read"));
        }
        let bound = u64::try_from(bound).ok().filter(|ticks| *ticks > 0).ok_or_else(|| format!("the system gave no time at which the connection was made to hold process {pid} to"))?;
        if created.ticks() > bound + SYSTEM_CLOCK_STEP_TICKS {
            return Err(format!("the number of the process that made the connection, {pid}, now names a process that began after it"));
        }
        Ok(Owner::Ours(created.ticks().saturating_sub(FILETIME_AT_UNIX_EPOCH) as f64 / 10_000.0))
    }

    fn owner_of(made: &Row) -> Result<Owner, String> {
        let pid = made.owner;
        if pid == 0 {
            return Err("the system names no process for the connection".to_string());
        }
        let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if process.is_null() {
            return match unsafe { GetLastError() } {
                ERROR_ACCESS_DENIED => Ok(Owner::AnotherUsers),
                ERROR_INVALID_PARAMETER => Err(format!("process {pid} ended before it could be read")),
                code => Err(said(&format!("opening process {pid}"), code)),
            };
        }
        let read = owner(process, pid, made.bound);
        unsafe { CloseHandle(process) };
        read
    }

    pub fn peer(door_port: u32, peer_port: u32) -> TcpPeerAnswer {
        let made = match rows(TCP_TABLE_OWNER_MODULE_CONNECTIONS) {
            Ok(rows) => rows.into_iter().find(|row| row.stands() && row.local() == (LOOPBACK, peer_port) && row.remote() == (LOOPBACK, door_port)),
            Err(reason) => return TcpPeerAnswer { pid: None, created_ms: None, reason: Some(format!("the system's list of open connections could not be read ({reason})")) },
        };
        let Some(made) = made else {
            return TcpPeerAnswer { pid: None, created_ms: None, reason: None };
        };
        match owner_of(&made) {
            Ok(Owner::Ours(created_ms)) => TcpPeerAnswer { pid: Some(made.owner), created_ms: Some(created_ms), reason: None },
            Ok(Owner::AnotherUsers) => TcpPeerAnswer { pid: Some(made.owner), created_ms: None, reason: None },
            Err(reason) => TcpPeerAnswer { pid: Some(made.owner).filter(|pid| *pid != 0), created_ms: None, reason: Some(reason) },
        }
    }

    pub fn listener(port: u32) -> Result<Option<u32>, String> {
        let rows = rows(TCP_TABLE_OWNER_MODULE_LISTENER)?;
        let at = |address: [u8; 4]| rows.iter().find(|row| row.local() == (address, port)).map(|row| row.owner);
        match at(LOOPBACK).or_else(|| at(EVERY_ADDRESS)) {
            Some(0) => Err(format!("the system names no process for the listener on port {port}")),
            found => Ok(found),
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::TcpPeerAnswer;

    const UNSUPPORTED: &str = "unsupported";

    pub fn peer(_door_port: u32, _peer_port: u32) -> TcpPeerAnswer {
        TcpPeerAnswer { pid: None, created_ms: None, reason: Some(UNSUPPORTED.to_string()) }
    }

    pub fn listener(_port: u32) -> Result<Option<u32>, String> {
        Err(UNSUPPORTED.to_string())
    }
}
