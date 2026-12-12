use crate::{
    Scene, TEXT_LIMIT,
    ui::{Action, Input, Key, Point, Trigger},
};
use std::{
    cell::{Cell, RefCell},
    marker::PhantomData,
    ptr,
    time::Instant,
};
use windows::Win32::{
    Foundation::{HGLOBAL, HINSTANCE, LPARAM, LRESULT, WPARAM},
    System::{
        DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard},
        LibraryLoader::GetModuleHandleW,
        Memory::{GlobalLock, GlobalSize, GlobalUnlock},
    },
    UI::{Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
};

pub struct Target<'s> {
    scene: &'s RefCell<Scene>,
    clock: Instant,
    origin: (f64, f64),
    held: [bool; 256],
}

impl<'s> Target<'s> {
    pub fn new(scene: &'s RefCell<Scene>, clock: Instant, origin: (f64, f64)) -> Self {
        Self { scene, clock, origin, held: [false; 256] }
    }
    fn mouse(&mut self, message: u32, event: &MSLLHOOKSTRUCT) -> bool {
        let human = event.flags & (LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED) == 0;
        if !human {
            return false;
        }
        let Ok(mut scene) = self.scene.try_borrow_mut() else { return false };
        let point = Point((event.pt.x as f64 - self.origin.0) / scene.display.2, (event.pt.y as f64 - self.origin.1) / scene.display.2);
        let input = match message {
            WM_MOUSEMOVE => Input::Move(point),
            WM_LBUTTONDOWN => Input::Down(point),
            WM_LBUTTONUP => Input::Up(point),
            _ => Input::Other,
        };
        scene.input(human, input, self.clock.elapsed().as_secs_f64())
    }
    fn keyboard(&mut self, message: u32, event: &KBDLLHOOKSTRUCT) -> bool {
        let human = !event.flags.contains(LLKHF_INJECTED) && !event.flags.contains(LLKHF_LOWER_IL_INJECTED);
        if !human {
            return false;
        }
        let Ok(mut scene) = self.scene.try_borrow_mut() else { return false };
        let now = self.clock.elapsed().as_secs_f64();
        let down = matches!(message, WM_KEYDOWN | WM_SYSKEYDOWN);
        let code = VIRTUAL_KEY(event.vkCode as u16);
        if code == VK_LCONTROL && ![VK_RMENU, VK_MENU, VK_SHIFT, VK_RCONTROL, VK_LWIN, VK_RWIN].into_iter().any(pressed) {
            return scene.input(human, Input::Modifier(Trigger::Control, code.0, down), now);
        }
        if !down {
            return self.held.get_mut(code.0 as usize).is_some_and(std::mem::take);
        }
        if !scene.open {
            scene.input(human, Input::Other, now);
            return self.held.get(code.0 as usize).copied().unwrap_or(false);
        }
        let shift = pressed(VK_SHIFT);
        let control = pressed(VK_CONTROL) && !pressed(VK_RMENU);
        let key = match code {
            VK_ESCAPE => Key::Close,
            VK_RETURN => Key::Send,
            VK_A if control => Key::All,
            VK_V if control => Key::Text(paste()),
            VK_HOME | VK_UP => Key::Move(Action::Home, shift),
            VK_END | VK_DOWN => Key::Move(Action::End, shift),
            VK_LEFT => Key::Move(Action::Left, shift),
            VK_RIGHT => Key::Move(Action::Right, shift),
            VK_BACK => Key::Backspace,
            VK_DELETE => Key::Delete,
            _ if control || pressed(VK_LWIN) || pressed(VK_RWIN) => return scene.input(human, Input::Other, now),
            _ => {
                let Some(text) = translated(event) else {
                    return scene.input(human, Input::Other, now);
                };
                Key::Text(text)
            }
        };
        let handled = scene.input(human, Input::Key(key), now);
        if let Some(slot) = self.held.get_mut(code.0 as usize) {
            *slot = handled;
        }
        handled
    }
}

fn pressed(key: VIRTUAL_KEY) -> bool {
    unsafe { GetAsyncKeyState(i32::from(key.0)) < 0 }
}

fn translated(event: &KBDLLHOOKSTRUCT) -> Option<String> {
    unsafe {
        let mut state = [0u8; 256];
        for key in [VK_SHIFT, VK_CONTROL, VK_MENU, VK_RMENU] {
            if pressed(key) {
                state[key.0 as usize] = 0x80;
            }
        }
        state[VK_CAPITAL.0 as usize] = (GetKeyState(VK_CAPITAL.0 as i32) & 1) as u8;
        let layout = GetKeyboardLayout(GetWindowThreadProcessId(GetForegroundWindow(), None));
        let mut units = [0u16; 16];
        let len = ToUnicodeEx(event.vkCode, event.scanCode, &state, &mut units, 4, Some(layout));
        if len <= 0 {
            return None;
        }
        String::from_utf16(units.get(..len as usize)?).ok().filter(|s| !s.chars().any(char::is_control))
    }
}

fn paste() -> String {
    unsafe {
        if OpenClipboard(None).is_err() {
            return String::new();
        }
        let mut text = String::new();
        if let Ok(handle) = GetClipboardData(13) {
            let global = HGLOBAL(handle.0);
            let size = GlobalSize(global) / 2;
            let data = GlobalLock(global).cast::<u16>();
            if !data.is_null() {
                let units = std::slice::from_raw_parts(data, size.min(TEXT_LIMIT + 1));
                if let Some(end) = units.iter().position(|c| *c == 0) {
                    text = String::from_utf16(&units[..end]).unwrap_or_default();
                }
                let _ = GlobalUnlock(global);
            }
        }
        let _ = CloseClipboard();
        text
    }
}

thread_local! { static ACTIVE:Cell<*mut core::ffi::c_void> = const {Cell::new(ptr::null_mut())}; }

fn dispatch(code: i32, w: WPARAM, l: LPARAM, keyboard: bool) -> LRESULT {
    unsafe {
        if code == 0
            && l.0 != 0
            && ACTIVE.with(|slot| {
                let context = slot.replace(ptr::null_mut());
                let Some(target) = context.cast::<Target>().as_mut() else { return false };
                let taken = if keyboard {
                    target.keyboard(w.0 as u32, &*(l.0 as *const KBDLLHOOKSTRUCT))
                } else {
                    target.mouse(w.0 as u32, &*(l.0 as *const MSLLHOOKSTRUCT))
                };
                slot.set(context);
                taken
            })
        {
            return LRESULT(1);
        }
        CallNextHookEx(None, code, w, l)
    }
}

unsafe extern "system" fn mouse(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    dispatch(code, w, l, false)
}
unsafe extern "system" fn keyboard(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    dispatch(code, w, l, true)
}

pub struct Watch<'a> {
    mouse: HHOOK,
    keyboard: HHOOK,
    _target: PhantomData<&'a mut ()>,
}
impl<'a> Watch<'a> {
    pub fn attach(target: &'a mut Target) -> Option<Self> {
        unsafe {
            let instance = HINSTANCE(GetModuleHandleW(None).ok()?.0);
            let keys = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard), Some(instance), 0).ok()?;
            let Ok(pointer) = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse), Some(instance), 0) else {
                let _ = UnhookWindowsHookEx(keys);
                return None;
            };
            ACTIVE.set(ptr::from_mut(target).cast());
            Some(Self { mouse: pointer, keyboard: keys, _target: PhantomData })
        }
    }
}
impl Drop for Watch<'_> {
    fn drop(&mut self) {
        unsafe {
            ACTIVE.set(ptr::null_mut());
            let _ = UnhookWindowsHookEx(self.keyboard);
            let _ = UnhookWindowsHookEx(self.mouse);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hook_passes_injected_input_at_the_same_pixel() {
        let state = RefCell::new(Scene::new((1280., 800., 1.5), "bottom", 0.5, true));
        let mut target = Target::new(&state, Instant::now(), (-1920., 0.));
        let mut event = MSLLHOOKSTRUCT { pt: windows::Win32::Foundation::POINT { x: -694, y: 1122 }, ..Default::default() };
        for flags in [LLMHF_INJECTED, LLMHF_LOWER_IL_INJECTED] {
            event.flags = flags;
            assert!(!target.mouse(WM_LBUTTONDOWN, &event));
            assert!(state.borrow().events.is_empty());
        }
        event.flags = 0;
        assert!(target.mouse(WM_LBUTTONDOWN, &event));
        assert!(matches!(state.borrow_mut().events.pop(), Some(crate::Event::Stop {})));
        for flags in [LLKHF_INJECTED, LLKHF_LOWER_IL_INJECTED] {
            let key = KBDLLHOOKSTRUCT { vkCode: u32::from(VK_LCONTROL.0), flags, ..Default::default() };
            for message in [WM_KEYDOWN, WM_KEYUP, WM_KEYDOWN, WM_KEYUP] {
                assert!(!target.keyboard(message, &key));
            }
            assert!(!state.borrow().open);
        }
    }
}
