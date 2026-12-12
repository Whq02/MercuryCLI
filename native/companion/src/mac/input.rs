use super::{Owned, Ref};
use crate::{
    Scene,
    ui::{Action, Input, Key, Point, Trigger},
};
use objc2::{class, msg_send, rc::Retained, runtime::AnyObject};
use objc2_core_foundation::CGPoint;
use objc2_foundation::NSString;
use std::{cell::RefCell, ptr, time::Instant};

const LEFT_DOWN: u32 = 1;
const LEFT_UP: u32 = 2;
const RIGHT_DOWN: u32 = 3;
const SCROLL: u32 = 22;
const OTHER_DOWN: u32 = 25;
const MOVE: u32 = 5;
const DRAG: u32 = 6;
const DOWN: u32 = 10;
const UP: u32 = 11;
const FLAGS: u32 = 12;
const SHIFT: u64 = 1 << 17;
const CONTROL: u64 = 1 << 18;
const ALT: u64 = 1 << 19;
const COMMAND: u64 = 1 << 20;
const SOURCE_PID: u32 = 41;
const SOURCE_STATE: u32 = 45;
const KEY_CODE: u32 = 9;

unsafe extern "C" {
    fn CGEventTapCreate(tap: u32, place: u32, options: u32, mask: u64, callback: extern "C" fn(Ref, u32, Ref, Ref) -> Ref, context: Ref) -> Ref;
    fn CGEventTapEnable(tap: Ref, enabled: bool);
    fn CGEventTapIsEnabled(tap: Ref) -> bool;
    fn CGEventGetIntegerValueField(event: Ref, field: u32) -> i64;
    fn CGEventGetLocation(event: Ref) -> CGPoint;
    fn CGEventGetFlags(event: Ref) -> u64;
    fn CGEventKeyboardGetUnicodeString(event: Ref, size: usize, length: *mut usize, data: *mut u16);
    fn CFMachPortInvalidate(port: Ref);
    fn CFMachPortCreateRunLoopSource(allocator: Ref, port: Ref, order: isize) -> Ref;
    static NSPasteboardTypeString: *const NSString;
}

fn key_input(code: usize, flags: u64, clipboard: impl FnOnce() -> Key, typed: impl FnOnce() -> Option<String>) -> Input {
    let shift = flags & SHIFT != 0;
    let cmd = flags & COMMAND != 0;
    let control = flags & CONTROL != 0;
    let alt = flags & ALT != 0;
    if (cmd && matches!(code, 48 | 49 | 50))
        || (cmd && shift && matches!(code, 20 | 21 | 23))
        || (control && matches!(code, 49 | 123..=126))
        || (cmd && alt && code == 53)
        || (cmd && control && code == 12)
    {
        return Input::Leave;
    }
    let key = match code {
        0 if cmd && !control && !alt => Key::All,
        9 if cmd && !control && !alt => clipboard(),
        123 if cmd && !control && !alt => Key::Move(Action::Home, shift),
        124 if cmd && !control && !alt => Key::Move(Action::End, shift),
        _ if cmd || control => return Input::Other,
        53 => Key::Close,
        36 | 76 => Key::Send,
        123 => Key::Move(Action::Left, shift),
        124 => Key::Move(Action::Right, shift),
        115 | 126 => Key::Move(Action::Home, shift),
        119 | 125 => Key::Move(Action::End, shift),
        51 => Key::Backspace,
        117 => Key::Delete,
        _ => {
            let Some(text) = typed() else {
                return Input::Other;
            };
            if text.is_empty() || text.chars().any(|ch| ch.is_control() || ('\u{f700}'..='\u{f8ff}').contains(&ch)) {
                return Input::Other;
            }
            Key::Text(text)
        }
    };
    Input::Key(key)
}

fn auxiliary(kind: u32) -> Input {
    match kind {
        RIGHT_DOWN | OTHER_DOWN | SCROLL => Input::Leave,
        _ => Input::Other,
    }
}

pub struct Target<'a> {
    pub scene: &'a RefCell<Scene>,
    pub clock: Instant,
    held: [bool; 128],
    origin: (f64, f64),
}

impl<'a> Target<'a> {
    pub fn new(scene: &'a RefCell<Scene>, clock: Instant, origin: (f64, f64)) -> Self {
        Self { scene, clock, origin, held: [false; 128] }
    }

    fn handle(&mut self, kind: u32, event: Ref) -> bool {
        let Ok(mut scene) = self.scene.try_borrow_mut() else {
            return false;
        };
        if kind >= 0xfffffffe {
            scene.input_lost();
            return false;
        }
        if event.is_null() || !scene.access {
            return false;
        }
        let physical = unsafe { CGEventGetIntegerValueField(event, SOURCE_PID) == 0 && CGEventGetIntegerValueField(event, SOURCE_STATE) == 1 };
        if !physical {
            return false;
        }
        let now = self.clock.elapsed().as_secs_f64();
        let input = match kind {
            LEFT_DOWN | LEFT_UP | MOVE | DRAG => {
                let pos = unsafe { CGEventGetLocation(event) };
                let point = Point(pos.x - self.origin.0, pos.y - self.origin.1);
                match kind {
                    LEFT_DOWN => Input::Down(point),
                    LEFT_UP => Input::Up(point),
                    _ => Input::Move(point),
                }
            }
            FLAGS => {
                let key = unsafe { CGEventGetIntegerValueField(event, KEY_CODE) as u16 };
                let flags = unsafe { CGEventGetFlags(event) };
                if (key == 58 || key == 61) && flags & (SHIFT | COMMAND | CONTROL) == 0 {
                    Input::Modifier(Trigger::Option, key, flags & ALT != 0)
                } else if key == 59 && flags & (SHIFT | ALT | COMMAND) == 0 {
                    Input::Modifier(Trigger::Control, key, flags & CONTROL != 0)
                } else {
                    Input::Other
                }
            }
            DOWN | UP => {
                if !scene.open && !self.held.contains(&true) {
                    return scene.input(physical, Input::Other, now);
                }
                let code = unsafe { CGEventGetIntegerValueField(event, KEY_CODE) as usize };
                let Some(held) = self.held.get_mut(code) else {
                    return scene.input(physical, Input::Other, now);
                };
                if kind == UP {
                    return std::mem::take(held) || scene.open;
                }
                if !scene.open {
                    return *held;
                }
                let flags = unsafe { CGEventGetFlags(event) };
                let input = key_input(code, flags, paste, || {
                    let mut chars = [0u16; 32];
                    let mut used = 0;
                    unsafe {
                        CGEventKeyboardGetUnicodeString(event, chars.len(), &mut used, chars.as_mut_ptr());
                    }
                    String::from_utf16(chars.get(..used)?).ok()
                });
                *held = scene.input(physical, input, now);
                return *held;
            }
            _ => auxiliary(kind),
        };
        scene.input(physical, input, now)
    }
}

fn paste() -> Key {
    unsafe {
        let board: *mut AnyObject = msg_send![class!(NSPasteboard), generalPasteboard];
        let text: Option<Retained<NSString>> = msg_send![board, stringForType: &*NSPasteboardTypeString];
        match text {
            Some(text) if text.length() > crate::TEXT_LIMIT => Key::TooLong,
            Some(text) => Key::Text(text.to_string()),
            None => Key::Text(String::new()),
        }
    }
}

extern "C" fn tap(_: Ref, kind: u32, event: Ref, context: Ref) -> Ref {
    let target = unsafe { &mut *context.cast::<Target>() };
    if target.handle(kind, event) { ptr::null_mut() } else { event }
}

pub struct Watch<'a> {
    port: Owned,
    source: Owned,
    _target: std::marker::PhantomData<&'a mut ()>,
}

impl<'a> Watch<'a> {
    pub fn attach(target: &'a mut Target) -> Option<Self> {
        unsafe {
            let mask = [LEFT_DOWN, LEFT_UP, MOVE, DRAG, DOWN, UP, FLAGS, RIGHT_DOWN, OTHER_DOWN, SCROLL].into_iter().fold(0u64, |mask, i| mask | 1 << i);
            let port = Owned::new(CGEventTapCreate(1, 0, 0, mask, tap, ptr::from_mut(target).cast())).ok()?;
            let source = Owned::new(CFMachPortCreateRunLoopSource(ptr::null_mut(), port.0, 0)).ok()?;
            super::CFRunLoopAddSource(super::CFRunLoopGetMain(), source.0, super::kCFRunLoopDefaultMode);
            CGEventTapEnable(port.0, true);
            let watch = Self { port, source, _target: std::marker::PhantomData };
            CGEventTapIsEnabled(watch.port.0).then_some(watch)
        }
    }
}

impl Drop for Watch<'_> {
    fn drop(&mut self) {
        unsafe {
            CGEventTapEnable(self.port.0, false);
            CFMachPortInvalidate(self.port.0);
            super::CFRunLoopSourceInvalidate(self.source.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(code: usize, flags: u64) -> Input {
        key_input(code, flags, || Key::Text("paste".into()), || Some("letter".into()))
    }

    #[test]
    fn switch_and_nonprimary_presses_are_exits_but_editing_chords_never_are() {
        for (code, flags) in [(48, COMMAND), (48, COMMAND | SHIFT), (50, COMMAND), (49, COMMAND), (123, CONTROL), (53, COMMAND | ALT)] {
            assert!(matches!(key(code, flags), Input::Leave));
        }
        for button in [RIGHT_DOWN, OTHER_DOWN, SCROLL] {
            assert!(matches!(auxiliary(button), Input::Leave));
        }
        for code in [8, 7, 6, 15] {
            assert!(matches!(key(code, COMMAND), Input::Other));
        }
        assert!(matches!(key(0, COMMAND), Input::Key(Key::All)));
        assert!(matches!(key(9, COMMAND), Input::Key(Key::Text(text)) if text == "paste"));
        assert!(matches!(key(9, 0), Input::Key(Key::Text(text)) if text == "letter"));
        assert!(matches!(key(36, 0), Input::Key(Key::Send)));
        assert!(matches!(key(53, 0), Input::Key(Key::Close)));
        assert!(matches!(key(51, 0), Input::Key(Key::Backspace)));
        assert!(matches!(key(117, 0), Input::Key(Key::Delete)));
        assert!(matches!(key(123, SHIFT), Input::Key(Key::Move(Action::Left, true))));
        assert!(matches!(key(124, 0), Input::Key(Key::Move(Action::Right, false))));
        assert!(matches!(key(126, 0), Input::Key(Key::Move(Action::Home, false))));
        assert!(matches!(key(125, 0), Input::Key(Key::Move(Action::End, false))));
    }
}
