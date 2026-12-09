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

    pub fn started_at_ms(pid: i32) -> Result<f64, String> {
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).map_err(|error| format!("process {pid} could not be read: {error}"))?;
        let after = stat.rfind(')').map(|at| &stat[at + 1..]).ok_or_else(|| format!("/proc/{pid}/stat has no command field"))?;
        let ticks: f64 = after.split_whitespace().nth(19).and_then(|field| field.parse().ok()).ok_or_else(|| format!("/proc/{pid}/stat has no start time"))?;
        let uptime = std::fs::read_to_string("/proc/uptime").map_err(|error| format!("/proc/uptime could not be read: {error}"))?;
        let up: f64 = uptime.split_whitespace().next().and_then(|field| field.parse().ok()).ok_or_else(|| "/proc/uptime has no uptime".to_string())?;
        let hz = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
        if hz <= 0 {
            return Err("the clock tick rate could not be read".to_string());
        }
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|error| error.to_string())?.as_secs_f64();
        Ok((now - up + ticks / hz as f64) * 1000.0)
    }
}
