use std::ffi::c_void;
use std::ptr::null_mut;

type Handle = *mut c_void;
const TOKEN_QUERY: u32 = 0x0008;
const TOKEN_USER: i32 = 1;

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetCurrentProcess() -> Handle;
    fn CloseHandle(handle: Handle) -> i32;
    fn LocalFree(memory: *mut c_void) -> *mut c_void;
}

#[link(name = "advapi32")]
unsafe extern "system" {
    fn OpenProcessToken(process: Handle, access: u32, token: *mut Handle) -> i32;
    fn GetTokenInformation(token: Handle, class: i32, info: *mut c_void, length: u32, returned: *mut u32) -> i32;
    fn ConvertSidToStringSidW(sid: *mut c_void, text: *mut *mut u16) -> i32;
    fn ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl: *const u16, revision: u32, descriptor: *mut *mut c_void, size: *mut u32) -> i32;
}

fn failed(what: &str) -> String {
    format!("{what} failed: {}", std::io::Error::last_os_error())
}

pub fn sid_of(process: Handle) -> Result<String, String> {
    let mut token = null_mut();
    if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
        return Err(failed("OpenProcessToken"));
    }
    let mut length = 0u32;
    unsafe { GetTokenInformation(token, TOKEN_USER, null_mut(), 0, &mut length) };
    let mut buffer = vec![0usize; (length as usize).div_ceil(std::mem::size_of::<usize>())];
    let read = unsafe { GetTokenInformation(token, TOKEN_USER, buffer.as_mut_ptr().cast(), length, &mut length) };
    let read = if read == 0 { Err(failed("GetTokenInformation")) } else { Ok(()) };
    unsafe { CloseHandle(token) };
    read?;
    let mut text = null_mut();
    if unsafe { ConvertSidToStringSidW(buffer[0] as *mut c_void, &mut text) } == 0 {
        return Err(failed("ConvertSidToStringSidW"));
    }
    let length = (0..).take_while(|&at| unsafe { *text.add(at) } != 0).count();
    let sid = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(text, length) });
    unsafe { LocalFree(text.cast()) };
    Ok(sid)
}

pub fn own_sid() -> Result<String, String> {
    sid_of(unsafe { GetCurrentProcess() })
}

#[repr(C)]
pub struct SecurityAttributes {
    length: u32,
    descriptor: *mut c_void,
    inherit: i32,
}

pub struct Descriptor(usize);

impl Descriptor {
    fn from_sddl(text: &str) -> Result<Self, String> {
        let sddl: Vec<u16> = text.encode_utf16().chain([0]).collect();
        let mut descriptor = null_mut();
        if unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), 1, &mut descriptor, null_mut()) } == 0 {
            return Err(failed("ConvertStringSecurityDescriptorToSecurityDescriptorW"));
        }
        Ok(Self(descriptor as usize))
    }

    pub fn pipe() -> Result<Self, String> {
        let sid = own_sid()?;
        Self::from_sddl(&format!("O:{sid}D:P(A;;GA;;;{sid})"))
    }

    pub fn owner_file() -> Result<Self, String> {
        let sid = own_sid()?;
        Self::from_sddl(&format!("O:{sid}D:P(A;;FA;;;{sid})(A;;FA;;;SY)(A;;FA;;;BA)"))
    }

    pub fn attributes(&self) -> SecurityAttributes {
        SecurityAttributes { length: std::mem::size_of::<SecurityAttributes>() as u32, descriptor: self.0 as *mut c_void, inherit: 0 }
    }
}

impl Drop for Descriptor {
    fn drop(&mut self) {
        unsafe { LocalFree(self.0 as *mut c_void) };
    }
}
