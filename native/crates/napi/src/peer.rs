use mercury_boundary::export;

#[export(object, namespace = "tty")]
pub struct PeerProcessAnswer {
    pub pid: Option<i32>,
    pub uid: Option<u32>,
    pub started_at_ms: Option<f64>,
    pub reason: Option<String>,
}

#[export(namespace = "tty")]
pub fn peer_process(fd: i32) -> PeerProcessAnswer {
    match imp::peer(fd) {
        Ok((pid, uid)) => match imp::started_at_ms(pid) {
            Ok(started) => PeerProcessAnswer { pid: Some(pid), uid: Some(uid), started_at_ms: Some(started), reason: None },
            Err(reason) => PeerProcessAnswer { pid: Some(pid), uid: Some(uid), started_at_ms: None, reason: Some(reason) },
        },
        Err(reason) => PeerProcessAnswer { pid: None, uid: None, started_at_ms: None, reason: Some(reason) },
    }
}

#[export(object, namespace = "tty")]
pub struct ProcessEnvironmentAnswer {
    pub variables: Option<Vec<String>>,
    pub reason: Option<String>,
}

#[export(namespace = "tty")]
pub fn process_environment(pid: i32) -> ProcessEnvironmentAnswer {
    match imp::environment(pid) {
        Ok(variables) => ProcessEnvironmentAnswer { variables: Some(variables), reason: None },
        Err(reason) => ProcessEnvironmentAnswer { variables: None, reason: Some(reason) },
    }
}

#[cfg(target_os = "macos")]
#[export(object, namespace = "tty")]
pub struct ProcessArgumentsAnswer {
    pub arguments: Option<Vec<String>>,
    pub reason: Option<String>,
}

#[cfg(target_os = "macos")]
#[export(namespace = "tty")]
pub fn process_arguments(pid: i32) -> ProcessArgumentsAnswer {
    match imp::arguments(pid) {
        Ok(arguments) => ProcessArgumentsAnswer { arguments: Some(arguments), reason: None },
        Err(reason) => ProcessArgumentsAnswer { arguments: None, reason: Some(reason) },
    }
}

#[export(namespace = "tty")]
pub fn adopt_orphans() -> Option<String> {
    imp::adopt_orphans().err()
}

#[export(namespace = "tty")]
pub fn reap_child(pid: i32) -> bool {
    let mut status: libc::c_int = 0;
    unsafe { libc::waitpid(pid, &mut status, libc::WNOHANG) == pid }
}

fn os_error() -> String {
    std::io::Error::last_os_error().to_string()
}

fn option<T>(fd: i32, level: libc::c_int, name: libc::c_int) -> Result<T, String> {
    let mut value: T = unsafe { std::mem::zeroed() };
    let mut len = std::mem::size_of::<T>() as libc::socklen_t;
    let read = unsafe { libc::getsockopt(fd, level, name, (&raw mut value).cast(), &mut len) };
    if read != 0 {
        return Err(os_error());
    }
    if len as usize != std::mem::size_of::<T>() {
        return Err(format!("the kernel answered {len} bytes where {} were asked", std::mem::size_of::<T>()));
    }
    Ok(value)
}

#[cfg(target_os = "macos")]
mod imp {
    pub fn adopt_orphans() -> Result<(), String> {
        Err("macOS lets no process but launchd adopt an orphan".to_string())
    }

    pub fn peer(fd: i32) -> Result<(i32, u32), String> {
        let pid: libc::pid_t = super::option(fd, libc::SOL_LOCAL, libc::LOCAL_PEERPID)?;
        let cred: libc::xucred = super::option(fd, libc::SOL_LOCAL, libc::LOCAL_PEERCRED)?;
        Ok((pid as i32, cred.cr_uid))
    }

    fn launch_block(pid: i32) -> Result<(usize, Vec<u8>), String> {
        let mut limit: libc::c_int = 0;
        let mut limit_size = std::mem::size_of::<libc::c_int>();
        let mut limit_name = [libc::CTL_KERN, libc::KERN_ARGMAX];
        if unsafe { libc::sysctl(limit_name.as_mut_ptr(), 2, (&raw mut limit).cast(), &mut limit_size, std::ptr::null_mut(), 0) } != 0 || limit <= 0 {
            return Err(format!("the size of a process's arguments could not be read: {}", super::os_error()));
        }
        let mut block = vec![0u8; limit as usize];
        let mut size = block.len();
        let mut name = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
        if unsafe { libc::sysctl(name.as_mut_ptr(), 3, block.as_mut_ptr().cast(), &mut size, std::ptr::null_mut(), 0) } != 0 {
            return Err(format!("the arguments and environment of process {pid} could not be read: {}", super::os_error()));
        }
        block.truncate(size);
        let count_size = std::mem::size_of::<libc::c_int>();
        if block.len() < count_size {
            return Err(format!("the arguments and environment of process {pid} came back without the argument count"));
        }
        let count = libc::c_int::from_ne_bytes(block[..count_size].try_into().map_err(|_| "the argument count could not be read".to_string())?);
        Ok((usize::try_from(count).map_err(|_| format!("process {pid} came back with the argument count {count}"))?, block.split_off(count_size)))
    }

    fn end_of(text: &[u8], from: usize) -> usize {
        text[from..].iter().position(|byte| *byte == 0).map_or(text.len(), |at| from + at)
    }

    fn first_argument(text: &[u8]) -> usize {
        let mut at = end_of(text, 0);
        while at < text.len() && text[at] == 0 {
            at += 1;
        }
        at
    }

    pub fn arguments(pid: i32) -> Result<Vec<String>, String> {
        let (count, text) = launch_block(pid)?;
        let mut at = first_argument(&text);
        let mut arguments = Vec::with_capacity(count);
        for _ in 0..count {
            if at >= text.len() {
                return Err(format!("process {pid} holds fewer arguments than it counts"));
            }
            let end = end_of(&text, at);
            arguments.push(String::from_utf8_lossy(&text[at..end]).into_owned());
            at = end + 1;
        }
        Ok(arguments)
    }

    pub fn environment(pid: i32) -> Result<Vec<String>, String> {
        let (count, text) = launch_block(pid)?;
        let mut at = first_argument(&text);
        for _ in 0..count {
            at = (end_of(&text, at) + 1).min(text.len());
        }
        while at < text.len() && text[at] == 0 {
            at += 1;
        }
        let mut variables = Vec::new();
        while at < text.len() {
            let end = end_of(&text, at);
            if end == at {
                break;
            }
            variables.push(String::from_utf8_lossy(&text[at..end]).into_owned());
            at = end + 1;
        }
        Ok(variables)
    }

    pub fn started_at_ms(pid: i32) -> Result<f64, String> {
        let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
        let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
        let read = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, (&raw mut info).cast(), size) };
        if read != size {
            return Err(format!("process {pid} could not be read: {}", super::os_error()));
        }
        Ok(info.pbi_start_tvsec as f64 * 1000.0 + info.pbi_start_tvusec as f64 / 1000.0)
    }
}

#[cfg(target_os = "linux")]
mod imp {
    pub fn adopt_orphans() -> Result<(), String> {
        if unsafe { libc::prctl(libc::PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) } != 0 {
            return Err(super::os_error());
        }
        Ok(())
    }

    pub fn peer(fd: i32) -> Result<(i32, u32), String> {
        let cred: libc::ucred = super::option(fd, libc::SOL_SOCKET, libc::SO_PEERCRED)?;
        Ok((cred.pid, cred.uid))
    }

    pub fn environment(pid: i32) -> Result<Vec<String>, String> {
        let block = std::fs::read(format!("/proc/{pid}/environ")).map_err(|error| format!("the environment of process {pid} could not be read: {error}"))?;
        Ok(block.split(|byte| *byte == 0).filter(|variable| !variable.is_empty()).map(|variable| String::from_utf8_lossy(variable).into_owned()).collect())
    }

    pub fn started_at_ms(pid: i32) -> Result<f64, String> {
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).map_err(|error| format!("process {pid} could not be read: {error}"))?;
        let after = stat.rfind(')').map(|at| &stat[at + 1..]).ok_or_else(|| format!("/proc/{pid}/stat has no command field"))?;
        let ticks: u64 = after.split_whitespace().nth(19).and_then(|field| field.parse().ok()).ok_or_else(|| format!("/proc/{pid}/stat has no start time"))?;
        let hz = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
        if hz <= 0 {
            return Err("the clock tick rate could not be read".to_string());
        }
        Ok(boot_seconds()? as f64 * 1000.0 + ticks as f64 * 1000.0 / hz as f64)
    }

    fn boot_seconds() -> Result<u64, String> {
        static BOOT: std::sync::OnceLock<u64> = std::sync::OnceLock::new();
        if let Some(&seconds) = BOOT.get() {
            return Ok(seconds);
        }
        let stat = std::fs::read_to_string("/proc/stat").map_err(|error| format!("/proc/stat could not be read: {error}"))?;
        let seconds = stat.lines().find_map(|line| line.strip_prefix("btime ")).and_then(|field| field.trim().parse().ok()).ok_or_else(|| "/proc/stat has no boot time".to_string())?;
        Ok(*BOOT.get_or_init(|| seconds))
    }
}
