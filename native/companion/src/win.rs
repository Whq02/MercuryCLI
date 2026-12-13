use crate::{Frame, Work, paint::Painting};
use std::{io, mem::size_of, ptr};
use windows::{
    Win32::{
        Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM},
        Graphics::{Dwm::DwmFlush, Gdi::*},
        System::{LibraryLoader::GetModuleHandleW, Threading::GetCurrentThreadId},
        UI::{HiDpi::*, WindowsAndMessaging::*},
    },
    core::{Result as WinResult, w},
};
mod input;
mod letters;
pub use input::{Target, Watch};
pub use letters::Letters;

fn failure(e: windows::core::Error) -> io::Error {
    io::Error::other(e.to_string())
}

struct Bitmap {
    dc: HDC,
    bitmap: HBITMAP,
    previous: HGDIOBJ,
    data: *mut u32,
}

impl Bitmap {
    fn new(width: usize, height: usize) -> WinResult<Self> {
        unsafe {
            let info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: width as i32,
                    biHeight: -(height as i32),
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut pixels = ptr::null_mut();
            let bitmap = CreateDIBSection(None, &info, DIB_RGB_COLORS, &mut pixels, None, 0)?;
            let dc = CreateCompatibleDC(None);
            if dc.is_invalid() {
                let _ = DeleteObject(bitmap.into());
                return Err(windows::core::Error::from_win32());
            }
            let previous = SelectObject(dc, bitmap.into());
            if previous.is_invalid() || pixels.is_null() {
                let _ = DeleteDC(dc);
                let _ = DeleteObject(bitmap.into());
                return Err(windows::core::Error::from_win32());
            }
            Ok(Self { dc, bitmap, previous, data: pixels.cast() })
        }
    }
}
impl Drop for Bitmap {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.dc, self.previous);
            let _ = DeleteObject(self.bitmap.into());
            let _ = DeleteDC(self.dc);
        }
    }
}

unsafe extern "system" fn window_proc(handle: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if matches!(message, WM_DISPLAYCHANGE | WM_DPICHANGED)
        || (message == WM_SETTINGCHANGE && wparam.0 == SPI_SETWORKAREA.0 as usize)
        || (message == WM_POWERBROADCAST && matches!(wparam.0 as u32, PBT_APMSUSPEND | PBT_APMRESUMEAUTOMATIC | PBT_APMRESUMESUSPEND))
    {
        crate::display_changed();
    }
    match message {
        WM_NCHITTEST => LRESULT(HTTRANSPARENT as isize),
        WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE as isize),
        _ => unsafe { DefWindowProcW(handle, message, wparam, lparam) },
    }
}

pub struct Pane {
    handle: HWND,
    display: (f64, f64, f64),
    origin: (f64, f64),
}

impl Pane {
    pub fn new(work: Option<Work>) -> io::Result<Self> {
        unsafe {
            let _ = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
            if !Letters::available() {
                return Err(io::Error::other("Windows could not draw the text for the bar"));
            }
            let monitor = match work {
                Some(point) => MonitorFromPoint(POINT { x: point.x as i32, y: point.y as i32 }, MONITOR_DEFAULTTOPRIMARY),
                None => MonitorFromWindow(GetForegroundWindow(), MONITOR_DEFAULTTOPRIMARY),
            };
            let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
            GetMonitorInfoW(monitor, &mut info).ok().map_err(failure)?;
            let area = info.rcWork;
            let mut dpi = 96;
            let mut vertical = 96;
            GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi, &mut vertical).map_err(failure)?;
            let unit = (dpi as f64 / 96.).max(1.);
            let instance = HINSTANCE(GetModuleHandleW(None).map_err(failure)?.0);
            let name = w!("MercuryDesktopCompanion");
            let class = WNDCLASSW { lpfnWndProc: Some(window_proc), hInstance: instance, lpszClassName: name, ..Default::default() };
            if RegisterClassW(&class) == 0 {
                return Err(io::Error::last_os_error());
            }
            let flags = WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_LAYERED | WS_EX_TRANSPARENT;
            let handle = CreateWindowExW(flags, name, w!(""), WS_POPUP, area.left, area.top, 1, 1, None, None, Some(instance), None).map_err(failure)?;
            Ok(Self {
                handle,
                display: ((area.right - area.left) as f64 / unit, (area.bottom - area.top) as f64 / unit, unit),
                origin: (area.left as f64, area.top as f64),
            })
        }
    }
    pub fn origin(&self) -> (f64, f64) {
        self.origin
    }
    pub fn unit(&self) -> f64 {
        self.display.2
    }
    pub fn display(&self) -> (f64, f64, f64) {
        self.display
    }
    pub fn can_type(&self) -> bool {
        true
    }

    pub fn check(&mut self, frame: &Frame, x: f64, y: f64, protected: bool) -> io::Result<()> {
        unsafe {
            let affinity = if protected { WDA_EXCLUDEFROMCAPTURE } else { WDA_NONE };
            let stationary = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER;
            SetWindowPos(self.handle, None, 0, 0, 0, 0, stationary | SWP_NOZORDER | SWP_HIDEWINDOW).map_err(failure)?;
            let style = GetWindowLongPtrW(self.handle, GWL_EXSTYLE);
            SetWindowLongPtrW(self.handle, GWL_EXSTYLE, style & !(WS_EX_LAYERED.0 as isize));
            let set = SetWindowDisplayAffinity(self.handle, affinity);
            SetWindowLongPtrW(self.handle, GWL_EXSTYLE, style);
            set.map_err(failure)?;
            let mut held = 0;
            GetWindowDisplayAffinity(self.handle, &mut held).map_err(failure)?;
            if held != affinity.0 {
                return Err(io::Error::other("the system did not change window sharing"));
            }
            self.present(frame, x, y)?;
            SetWindowPos(self.handle, Some(HWND_TOPMOST), 0, 0, 0, 0, stationary | SWP_SHOWWINDOW).map_err(failure)?;
            DwmFlush().map_err(failure)?;
            Ok(())
        }
    }

    pub fn present_bar(&self, painting: &Painting) -> io::Result<()> {
        let mut affinity = 0;
        unsafe { GetWindowDisplayAffinity(self.handle, &mut affinity) }.map_err(failure)?;
        if affinity != WDA_EXCLUDEFROMCAPTURE.0 {
            return Err(io::Error::other("the bar is no longer excluded from capture"));
        }
        self.present(&painting.frame, self.origin.0 + painting.x * self.unit(), self.origin.1 + painting.y * self.unit())
    }

    fn present(&self, frame: &Frame, x: f64, y: f64) -> io::Result<()> {
        unsafe {
            let bits = Bitmap::new(frame.width, frame.height).map_err(failure)?;
            ptr::copy_nonoverlapping(frame.pixels.as_ptr(), bits.data, frame.pixels.len());
            let pos = POINT { x: x.round() as i32, y: y.round() as i32 };
            let size = SIZE { cx: frame.width as i32, cy: frame.height as i32 };
            let blend = BLENDFUNCTION { BlendOp: AC_SRC_OVER as u8, BlendFlags: 0, SourceConstantAlpha: 255, AlphaFormat: AC_SRC_ALPHA as u8 };
            UpdateLayeredWindow(self.handle, None, Some(&pos), Some(&size), Some(bits.dc), Some(&POINT::default()), COLORREF(0), Some(&blend), ULW_ALPHA)
                .map_err(failure)
        }
    }
}

impl Drop for Pane {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyWindow(self.handle);
        }
    }
}

#[derive(Clone)]
pub struct Wake(u32);
impl Wake {
    pub fn new() -> io::Result<Self> {
        Ok(Self(unsafe { GetCurrentThreadId() }))
    }
    pub fn notify(&self) {
        unsafe {
            let _ = PostThreadMessageW(self.0, WM_APP, WPARAM(0), LPARAM(0));
        }
    }
    pub fn wait(&self, seconds: Option<f64>) {
        unsafe {
            let timeout = seconds.map_or(u32::MAX, |n| (n * 1000.).ceil() as u32);
            MsgWaitForMultipleObjectsEx(None, timeout, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
            let mut message = MSG::default();
            while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
                DispatchMessageW(&message);
            }
        }
    }
}

pub fn frame<T>(f: impl FnOnce() -> T) -> T {
    f()
}
