use std::ffi::{c_char, c_void, CString};
use std::ptr;

use objc2::msg_send;
use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::{AnyClass, AnyObject};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_foundation::NSString;

use crate::keys::{Button, KeyName, Modifier};
use crate::{ax_children_unanswered, ClickablePointAnswer, clipped, covered_words, hidden_by, same_frame, tree_child_order, wheel_words, ApplicationAnswer, BoundsRecord, DisplayRecord, FocusedText, ScrollAnswer, TextRange, PermissionsAnswer, TreeAnswer, TreeElement, ValueAnswer, ELEMENT_NOT_UNIQUE, NOT_IN_FRONT, ROAD_ACTION, ROAD_WHEEL, SCROLL_SETTLE_MS, SCROLL_SETTLE_READS, SCROLL_UNSUPPORTED, SCROLL_WHEEL_LINES, SCROLL_WHEEL_STEPS, SECURE_NOT_READ_BACK, TREE_BUDGET_MS, TREE_VALUE_CHARS, UNANSWERED_REASON, VALUE_UNSUPPORTED, WHEEL_FAILED};

type CFTypeRef = *const c_void;
type CGEventRef = *mut c_void;
type CGEventSourceRef = *mut c_void;
type CGImageRef = *mut c_void;
type CGDataProviderRef = *mut c_void;
type CGDisplayModeRef = *mut c_void;
type CGDirectDisplayID = u32;

#[link(name = "AppKit", kind = "framework")]
unsafe extern "C" {}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRelease(cf: CFTypeRef);
    fn CFEqual(a: CFTypeRef, b: CFTypeRef) -> u8;
    fn CFArrayGetCount(array: CFTypeRef) -> isize;
    fn CFArrayGetValueAtIndex(array: CFTypeRef, index: isize) -> CFTypeRef;
    fn CFDictionaryGetValue(dict: CFTypeRef, key: CFTypeRef) -> CFTypeRef;
    fn CFDictionaryCreate(
        allocator: CFTypeRef,
        keys: *const CFTypeRef,
        values: *const CFTypeRef,
        count: isize,
        key_callbacks: *const c_void,
        value_callbacks: *const c_void,
    ) -> CFTypeRef;
    fn CFNumberGetValue(number: CFTypeRef, number_type: isize, value: *mut c_void) -> u8;
    fn CFStringCreateWithCString(allocator: CFTypeRef, cstr: *const c_char, encoding: u32) -> CFTypeRef;
    fn CFDataGetLength(data: CFTypeRef) -> isize;
    fn CFDataGetBytePtr(data: CFTypeRef) -> *const u8;
    fn CFRetain(cf: CFTypeRef) -> CFTypeRef;
    fn CFGetTypeID(cf: CFTypeRef) -> usize;
    fn CFArrayGetTypeID() -> usize;
    fn CFStringGetTypeID() -> usize;
    fn CFNumberGetTypeID() -> usize;
    fn CFBooleanGetTypeID() -> usize;
    fn CFBooleanGetValue(boolean: CFTypeRef) -> u8;
    static kCFTypeDictionaryKeyCallBacks: [usize; 6];
    static kCFTypeDictionaryValueCallBacks: [usize; 6];
    static kCFBooleanTrue: CFTypeRef;
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGGetActiveDisplayList(max: u32, displays: *mut CGDirectDisplayID, count: *mut u32) -> i32;
    fn CGMainDisplayID() -> CGDirectDisplayID;
    fn CGDisplayBounds(display: CGDirectDisplayID) -> CGRect;
    fn CGDisplayPixelsWide(display: CGDirectDisplayID) -> usize;
    fn CGDisplayCopyDisplayMode(display: CGDirectDisplayID) -> CGDisplayModeRef;
    fn CGDisplayModeGetPixelWidth(mode: CGDisplayModeRef) -> usize;
    fn CGDisplayModeRelease(mode: CGDisplayModeRef);
    fn CGDisplayCreateImage(display: CGDirectDisplayID) -> CGImageRef;
    fn CGDisplayCreateImageForRect(display: CGDirectDisplayID, rect: CGRect) -> CGImageRef;
    fn CGImageGetWidth(image: CGImageRef) -> usize;
    fn CGImageGetHeight(image: CGImageRef) -> usize;
    fn CGImageGetBytesPerRow(image: CGImageRef) -> usize;
    fn CGImageGetBitsPerPixel(image: CGImageRef) -> usize;
    fn CGImageGetBitmapInfo(image: CGImageRef) -> u32;
    fn CGImageGetDataProvider(image: CGImageRef) -> CGDataProviderRef;
    fn CGDataProviderCopyData(provider: CGDataProviderRef) -> CFTypeRef;
    fn CGImageRelease(image: CGImageRef);
    fn CGEventSourceCreate(state: i32) -> CGEventSourceRef;
    fn CGEventSourceSecondsSinceLastEventType(state: i32, kind: u32) -> f64;
    fn CGEventCreate(source: CGEventSourceRef) -> CGEventRef;
    fn CGEventGetLocation(event: CGEventRef) -> CGPoint;
    fn CGEventCreateMouseEvent(source: CGEventSourceRef, kind: u32, position: CGPoint, button: u32) -> CGEventRef;
    fn CGEventCreateKeyboardEvent(source: CGEventSourceRef, keycode: u16, down: bool) -> CGEventRef;
    fn CGEventKeyboardSetUnicodeString(event: CGEventRef, length: usize, string: *const u16);
    fn CGEventCreateScrollWheelEvent2(source: CGEventSourceRef, units: u32, wheel_count: u32, wheel1: i32, wheel2: i32, wheel3: i32) -> CGEventRef;
    fn CGEventSetIntegerValueField(event: CGEventRef, field: u32, value: i64);
    fn CGEventSetFlags(event: CGEventRef, flags: u64);
    #[cfg(not(test))]
    fn CGEventPost(tap: u32, event: CGEventRef);
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
    fn CGSessionCopyCurrentDictionary() -> CFTypeRef;
    fn CGWindowListCopyWindowInfo(option: u32, relative_to_window: u32) -> CFTypeRef;
    fn CGRectMakeWithDictionaryRepresentation(dict: CFTypeRef, rect: *mut CGRect) -> bool;
}

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrustedWithOptions(options: CFTypeRef) -> u8;
    fn AXIsProcessTrusted() -> bool;
    fn AXUIElementCreateApplication(pid: i32) -> CFTypeRef;
    fn AXUIElementSetMessagingTimeout(element: CFTypeRef, timeout: f32) -> i32;
    fn AXUIElementCopyAttributeValue(element: CFTypeRef, attribute: CFTypeRef, value: *mut CFTypeRef) -> i32;
    fn AXUIElementSetAttributeValue(element: CFTypeRef, attribute: CFTypeRef, value: CFTypeRef) -> i32;
    fn AXUIElementIsAttributeSettable(element: CFTypeRef, attribute: CFTypeRef, settable: *mut u8) -> i32;
    fn AXUIElementCopyActionNames(element: CFTypeRef, names: *mut CFTypeRef) -> i32;
    fn AXUIElementPerformAction(element: CFTypeRef, action: CFTypeRef) -> i32;
    fn AXUIElementCreateSystemWide() -> CFTypeRef;
    fn AXUIElementCopyElementAtPosition(application: CFTypeRef, x: f32, y: f32, element: *mut CFTypeRef) -> i32;
    fn AXUIElementGetPid(element: CFTypeRef, pid: *mut i32) -> i32;
    fn AXUIElementGetAttributeValueCount(element: CFTypeRef, attribute: CFTypeRef, count: *mut isize) -> i32;
    fn AXValueGetValue(value: CFTypeRef, kind: u32, output: *mut c_void) -> bool;
    static kAXTrustedCheckOptionPrompt: CFTypeRef;
}

pub fn observe_keys(tx: std::sync::mpsc::Sender<()>) {
    unsafe extern "C" {
        fn CGPreflightListenEventAccess() -> bool;
        fn CGEventTapCreate(tap: u32, place: u32, options: u32, mask: u64, callback: extern "C" fn(CFTypeRef, u32, CGEventRef, CFTypeRef) -> CGEventRef, context: CFTypeRef) -> CFTypeRef;
        fn CGEventGetIntegerValueField(event: CGEventRef, field: u32) -> i64;
        fn CGEventTapEnable(port: CFTypeRef, enabled: bool);
        fn CGEventTapIsEnabled(port: CFTypeRef) -> bool;
        fn CFMachPortCreateRunLoopSource(allocator: CFTypeRef, port: CFTypeRef, order: isize) -> CFTypeRef;
        fn CFMachPortInvalidate(port: CFTypeRef);
        fn CFRunLoopGetCurrent() -> CFTypeRef;
        fn CFRunLoopAddSource(run: CFTypeRef, source: CFTypeRef, mode: CFTypeRef);
        fn CFRunLoopSourceInvalidate(source: CFTypeRef);
        fn CFRunLoopRunInMode(mode: CFTypeRef, seconds: f64, once: u8) -> i32;
        static kCFRunLoopDefaultMode: CFTypeRef;
    }
    extern "C" fn observe(_: CFTypeRef, kind: u32, event: CGEventRef, _: CFTypeRef) -> CGEventRef {
        if !event.is_null() && matches!(kind, 10..=12) {
            let own = unsafe { CGEventGetIntegerValueField(event, 41) } == std::process::id() as i64;
            let shortcut = kind == 12 && matches!(unsafe { CGEventGetIntegerValueField(event, 9) }, 58 | 59 | 61);
            if !own && !shortcut {
                crate::operator::delivered();
            }
        }
        event
    }
    unsafe {
        if !CGPreflightListenEventAccess() {
            return;
        }
        let annotated_session = 2;
        let tail = 1;
        let listen_only = 1;
        let port = CGEventTapCreate(annotated_session, tail, listen_only, (1 << 10) | (1 << 11) | (1 << 12), observe, ptr::null());
        if port.is_null() { return; }
        let source = CFMachPortCreateRunLoopSource(ptr::null(), port, 0);
        if !source.is_null() {
            CFRunLoopAddSource(CFRunLoopGetCurrent(), source, kCFRunLoopDefaultMode);
            CGEventTapEnable(port, true);
            if CGEventTapIsEnabled(port) {
                crate::operator::ready(tx);
                while crate::operator::running() {
                    CFRunLoopRunInMode(kCFRunLoopDefaultMode, 1., 1);
                    if !CGEventTapIsEnabled(port) {
                        CGEventTapEnable(port, true);
                    }
                }
            }
            CFRunLoopSourceInvalidate(source);
            CFRelease(source);
        }
        CFMachPortInvalidate(port);
        CFRelease(port);
    }
}

pub fn initial_idle_ms() -> Option<f64> {
    let seconds = unsafe {
        [10, 11, 12].into_iter()
            .map(|kind| CGEventSourceSecondsSinceLastEventType(EVENT_SOURCE_HID_SYSTEM_STATE, kind))
            .fold(f64::INFINITY, f64::min)
    };
    if seconds.is_finite() && seconds >= 0.0 { Some(seconds * 1000.0) } else { None }
}
const NUMBER_FLOAT64: isize = 13;
const TREE_MESSAGING_TIMEOUT_S: f32 = 1.0;
const SCROLL_ACTION: &str = "AXScrollToVisible";
const TREE_DEPTH_REACH: u32 = 128;
const TREE_LIMIT_REACH: usize = 12_000;

const EVENT_SOURCE_HID_SYSTEM_STATE: i32 = 1;
#[cfg(not(test))]
const HID_EVENT_TAP: u32 = 0;
const MOUSE_EVENT_CLICK_STATE: u32 = 1;
const SCROLL_EVENT_UNIT_LINE: u32 = 1;
const EVENT_MOUSE_MOVED: u32 = 5;
const FLAG_NON_COALESCED: u64 = 0x100;
const KEYBOARD_EVENT_MAKER: u32 = 76;
const KEYBOARD_EVENT_MAKER_APPKIT: i64 = 0xfd;
const FLAG_SHIFT: u64 = 1 << 17;
const FLAG_CONTROL: u64 = 1 << 18;
const FLAG_ALTERNATE: u64 = 1 << 19;
const FLAG_COMMAND: u64 = 1 << 20;
const FLAG_CHORD_MASK: u64 = FLAG_CONTROL | FLAG_ALTERNATE | FLAG_COMMAND;
const STRING_ENCODING_UTF8: u32 = 0x0800_0100;
const NUMBER_SINT64: isize = 4;
const WINDOW_LIST_OPTION_ON_SCREEN_ONLY: u32 = 1;
const WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS: u32 = 16;
const NULL_WINDOW_ID: u32 = 0;
const BITMAP_BYTE_ORDER_MASK: u32 = 0x7000;
const BITMAP_BYTE_ORDER_32_LITTLE: u32 = 0x2000;
const BITMAP_ALPHA_MASK: u32 = 0x1f;
const ALPHA_PREMULTIPLIED_LAST: u32 = 1;
const ALPHA_LAST: u32 = 3;
const ALPHA_NONE_SKIP_LAST: u32 = 5;
const ACTIVATION_POLICY_REGULAR: isize = 0;
const KEY_RETURN: u16 = 0x24;
const KEY_TAB: u16 = 0x30;
const KEY_SPACE: u16 = 0x31;
const KEY_BACKSPACE: u16 = 0x33;
const KEY_ESCAPE: u16 = 0x35;
const KEY_COMMAND: u16 = 0x37;
const KEY_SHIFT: u16 = 0x38;
const KEY_OPTION: u16 = 0x3a;
const KEY_CONTROL: u16 = 0x3b;
const KEY_FORWARD_DELETE: u16 = 0x75;
const KEY_HOME: u16 = 0x73;
const KEY_END: u16 = 0x77;
const KEY_PAGE_UP: u16 = 0x74;
const KEY_PAGE_DOWN: u16 = 0x79;
const KEY_LEFT: u16 = 0x7b;
const KEY_RIGHT: u16 = 0x7c;
const KEY_DOWN: u16 = 0x7d;
const KEY_UP: u16 = 0x7e;
const FUNCTION_KEYS: [u16; 12] = [0x7a, 0x78, 0x63, 0x76, 0x60, 0x61, 0x62, 0x64, 0x65, 0x6d, 0x67, 0x6f];

fn rect(x: f64, y: f64, width: f64, height: f64) -> CGRect {
    CGRect { origin: CGPoint { x, y }, size: CGSize { width, height } }
}

fn point(x: f64, y: f64) -> CGPoint {
    CGPoint { x, y }
}

unsafe fn cf_string(text: &str) -> CFTypeRef { unsafe {
    let c = CString::new(text).unwrap_or_default();
    CFStringCreateWithCString(ptr::null(), c.as_ptr(), STRING_ENCODING_UTF8)
}}

unsafe fn cf_number_i64(value: CFTypeRef) -> Option<i64> { unsafe {
    if value.is_null() {
        return None;
    }
    let mut out: i64 = 0;
    if CFNumberGetValue(value, NUMBER_SINT64, &mut out as *mut i64 as *mut c_void) != 0 {
        Some(out)
    } else {
        None
    }
}}

unsafe fn prompt_options() -> CFTypeRef { unsafe {
    let keys: [CFTypeRef; 1] = [kAXTrustedCheckOptionPrompt];
    let values: [CFTypeRef; 1] = [kCFBooleanTrue];
    CFDictionaryCreate(
        ptr::null(),
        keys.as_ptr(),
        values.as_ptr(),
        1,
        ptr::addr_of!(kCFTypeDictionaryKeyCallBacks) as *const c_void,
        ptr::addr_of!(kCFTypeDictionaryValueCallBacks) as *const c_void,
    )
}}

pub fn permissions(request: bool) -> PermissionsAnswer {
    unsafe {
        let session = CGSessionCopyCurrentDictionary();
        let has_session = !session.is_null();
        if has_session {
            CFRelease(session);
        }
        let screen = if request { CGRequestScreenCaptureAccess() } else { CGPreflightScreenCaptureAccess() };
        let input = if request {
            let options = prompt_options();
            let trusted = AXIsProcessTrustedWithOptions(options) != 0;
            if !options.is_null() {
                CFRelease(options);
            }
            trusted
        } else {
            AXIsProcessTrustedWithOptions(ptr::null()) != 0
        };
        let mut reasons: Vec<&str> = Vec::new();
        if !has_session {
            reasons.push("no window server session (a login without a desktop, such as ssh)");
        }
        if !screen {
            reasons.push("Screen Recording is not granted to the responsible process (the terminal application that started Mercury; a process under a scheduler daemon or an ssh login has no terminal to be granted through)");
        }
        if !input {
            reasons.push("Accessibility is not granted to the responsible process (the terminal application that started Mercury)");
        }
        PermissionsAnswer {
            session: if has_session { "desktop" } else { "no-display" }.to_string(),
            screen_capture: if screen { "granted" } else { "denied" }.to_string(),
            input: if input { "granted" } else { "denied" }.to_string(),
            reason: if reasons.is_empty() { None } else { Some(reasons.join("; ")) },
        }
    }
}

unsafe fn display_pixels_wide(id: CGDirectDisplayID) -> usize { unsafe {
    let mode = CGDisplayCopyDisplayMode(id);
    if mode.is_null() {
        return CGDisplayPixelsWide(id);
    }
    let wide = CGDisplayModeGetPixelWidth(mode);
    CGDisplayModeRelease(mode);
    if wide == 0 {
        CGDisplayPixelsWide(id)
    } else {
        wide
    }
}}

pub fn displays() -> Result<Vec<DisplayRecord>, String> {
    unsafe {
        let mut ids = [0u32; 16];
        let mut count = 0u32;
        let status = CGGetActiveDisplayList(ids.len() as u32, ids.as_mut_ptr(), &mut count);
        if status != 0 {
            return Err(format!("the active display list could not be read (CoreGraphics error {status})"));
        }
        if count == 0 {
            return Err("no displays".to_string());
        }
        let main = CGMainDisplayID();
        let mut out = Vec::with_capacity(count as usize);
        for &id in &ids[..count as usize] {
            let bounds = CGDisplayBounds(id);
            let pixels_wide = display_pixels_wide(id) as f64;
            let scale = if bounds.size.width > 0.0 { pixels_wide / bounds.size.width } else { 1.0 };
            out.push(DisplayRecord {
                index: 0,
                id: id.to_string(),
                origin_x: bounds.origin.x,
                origin_y: bounds.origin.y,
                width: bounds.size.width,
                height: bounds.size.height,
                scale: if scale >= 1.0 { scale } else { 1.0 },
                primary: id == main,
                work: None,
            });
        }
        Ok(out)
    }
}

unsafe fn image_rgba(image: CGImageRef) -> Result<(u32, u32, Vec<u8>), String> { unsafe {
    let width = CGImageGetWidth(image);
    let height = CGImageGetHeight(image);
    let bytes_per_row = CGImageGetBytesPerRow(image);
    let bits_per_pixel = CGImageGetBitsPerPixel(image);
    if width == 0 || height == 0 {
        return Err("the display image is empty".to_string());
    }
    if bits_per_pixel != 32 {
        return Err(format!("the display image carries {bits_per_pixel} bits per pixel; 32 expected"));
    }
    let info = CGImageGetBitmapInfo(image);
    let little = info & BITMAP_BYTE_ORDER_MASK == BITMAP_BYTE_ORDER_32_LITTLE;
    let alpha = info & BITMAP_ALPHA_MASK;
    let alpha_last = alpha == ALPHA_PREMULTIPLIED_LAST || alpha == ALPHA_LAST || alpha == ALPHA_NONE_SKIP_LAST;
    let provider = CGImageGetDataProvider(image);
    if provider.is_null() {
        return Err("the display image has no data provider".to_string());
    }
    let data = CGDataProviderCopyData(provider);
    if data.is_null() {
        return Err("the display image data could not be copied".to_string());
    }
    let length = CFDataGetLength(data) as usize;
    let bytes = std::slice::from_raw_parts(CFDataGetBytePtr(data), length);
    let needed = bytes_per_row.checked_mul(height).unwrap_or(usize::MAX);
    if length < needed || bytes_per_row < width * 4 {
        CFRelease(data);
        return Err(format!("the display image carries {length} bytes; {needed} expected"));
    }
    let (r, g, b) = match (little, alpha_last) {
        (true, false) => (2usize, 1usize, 0usize),
        (true, true) => (3, 2, 1),
        (false, false) => (1, 2, 3),
        (false, true) => (0, 1, 2),
    };
    let mut rgba = vec![0u8; width * height * 4];
    for row in 0..height {
        let source = &bytes[row * bytes_per_row..row * bytes_per_row + width * 4];
        let target = &mut rgba[row * width * 4..(row + 1) * width * 4];
        for x in 0..width {
            let s = &source[x * 4..x * 4 + 4];
            let t = &mut target[x * 4..x * 4 + 4];
            t[0] = s[r];
            t[1] = s[g];
            t[2] = s[b];
            t[3] = 255;
        }
    }
    CFRelease(data);
    Ok((width as u32, height as u32, rgba))
}}

pub fn capture(display: &DisplayRecord) -> Result<(u32, u32, Vec<u8>), String> {
    let id: u32 = display.id.parse().map_err(|_| format!("no display {}", display.index))?;
    unsafe {
        let image = CGDisplayCreateImage(id);
        if image.is_null() {
            return Err(format!("no display {} image could be created", display.index));
        }
        let result = image_rgba(image);
        CGImageRelease(image);
        result
    }
}

fn capture_rect(display: &DisplayRecord, bounds: &BoundsRecord) -> CGRect {
    rect(bounds.x - display.origin_x, bounds.y - display.origin_y, bounds.width, bounds.height)
}

pub fn capture_region(display: &DisplayRecord, bounds: &BoundsRecord) -> Result<(u32, u32, Vec<u8>), String> {
    let id: u32 = display.id.parse().map_err(|_| format!("no display {}", display.index))?;
    unsafe {
        let image = CGDisplayCreateImageForRect(id, capture_rect(display, bounds));
        if image.is_null() { return Err("the capture region has no image".to_string()); }
        let result = image_rgba(image);
        CGImageRelease(image);
        result
    }
}

unsafe fn app_facts(app: &AnyObject) -> (Option<String>, Option<String>, i32, isize) {
    let identity: Option<Retained<NSString>> = msg_send![app, bundleIdentifier];
    let name: Option<Retained<NSString>> = msg_send![app, localizedName];
    let pid: i32 = msg_send![app, processIdentifier];
    let policy: isize = msg_send![app, activationPolicy];
    (identity.map(|s| s.to_string()), name.map(|s| s.to_string()), pid, policy)
}

unsafe fn bundle_path(app: &AnyObject) -> Option<String> {
    let url: Option<Retained<AnyObject>> = msg_send![app, bundleURL];
    let path: Option<Retained<NSString>> = msg_send![&*url?, path];
    path.map(|s| s.to_string())
}

unsafe fn window_facts(pid: i32, wanted: Option<u32>, exact: Option<&BoundsRecord>) -> (Option<String>, Option<BoundsRecord>) { unsafe {
    let options = if wanted.is_some() { WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS } else { WINDOW_LIST_OPTION_ON_SCREEN_ONLY | WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS };
    let list = CGWindowListCopyWindowInfo(options, NULL_WINDOW_ID);
    if list.is_null() {
        return (None, None);
    }
    let key_pid = cf_string("kCGWindowOwnerPID");
    let key_layer = cf_string("kCGWindowLayer");
    let key_bounds = cf_string("kCGWindowBounds");
    let key_number = cf_string("kCGWindowNumber");
    let mut found = (None, None);
    let count = CFArrayGetCount(list);
    for i in 0..count {
        let dict = CFArrayGetValueAtIndex(list, i);
        if dict.is_null() {
            continue;
        }
        if cf_number_i64(CFDictionaryGetValue(dict, key_pid)) != Some(pid as i64) {
            continue;
        }
        if cf_number_i64(CFDictionaryGetValue(dict, key_layer)).unwrap_or(0) != 0 {
            continue;
        }
        let number = cf_number_i64(CFDictionaryGetValue(dict, key_number)).and_then(|n| u32::try_from(n).ok()).filter(|n| *n != 0);
        if wanted.is_some() && number != wanted {
            continue;
        }
        let bounds = CFDictionaryGetValue(dict, key_bounds);
        let mut r = rect(0.0, 0.0, 0.0, 0.0);
        let geometry = if !bounds.is_null() && CGRectMakeWithDictionaryRepresentation(bounds, &mut r) {
            Some(BoundsRecord { x: r.origin.x, y: r.origin.y, width: r.size.width, height: r.size.height })
        } else { None };
        if let Some(expected) = exact {
            let Some(actual) = geometry.as_ref() else { continue };
            if expected.x != actual.x || expected.y != actual.y || expected.width != actual.width || expected.height != actual.height {
                continue;
            }
            if found.0.is_some() {
                found = (None, None);
                break;
            }
        }
        found = (number.map(|n| n.to_string()), geometry);
        if exact.is_none() { break; }
    }
    for key in [key_pid, key_layer, key_bounds, key_number] {
        if !key.is_null() {
            CFRelease(key);
        }
    }
    CFRelease(list);
    found
}}

unsafe fn terminal_window_id(identity: &str, tty: &str, front: Option<u32>) -> Option<u32> { unsafe {
    if identity != "com.apple.Terminal" && identity != "com.googlecode.iterm2" {
        return None;
    }
    if !tty.starts_with("/dev/") || !tty.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'/' || b == b'_') {
        return None;
    }
    let walk = if identity == "com.apple.Terminal" {
        format!("repeat with w in windows\nrepeat with t in tabs of w\nif tty of t is \"{tty}\" then return id of w as text\nend repeat\nend repeat")
    } else {
        format!("repeat with w in windows\nrepeat with t in tabs of w\nrepeat with s in sessions of t\nif tty of s is \"{tty}\" then return id of w as text\nend repeat\nend repeat\nend repeat")
    };
    let target_check = front.map(|id| format!("if not (exists window id {id}) then return \"\"\nif (count of tabs of window id {id}) is 0 then return \"\"\n")).unwrap_or_default();
    let source = NSString::from_str(&format!("tell application id \"{identity}\"\n{target_check}{walk}\nend tell\nreturn \"\""));
    let class = AnyClass::get(c"NSAppleScript")?;
    let allocated: *mut AnyObject = msg_send![class, alloc];
    if allocated.is_null() {
        return None;
    }
    let initialized: *mut AnyObject = msg_send![allocated, initWithSource: &*source];
    let script = Retained::from_raw(initialized)?;
    let mut error: *mut AnyObject = ptr::null_mut();
    let result: *mut AnyObject = msg_send![&*script, executeAndReturnError: &mut error];
    if result.is_null() || !error.is_null() {
        return None;
    }
    let value: Option<Retained<NSString>> = msg_send![&*result, stringValue];
    value?.to_string().parse::<u32>().ok().filter(|n| *n != 0)
}}

unsafe fn ax_attribute(element: CFTypeRef, name: &str) -> CFTypeRef { unsafe {
    let key = cf_string(name);
    let mut value: CFTypeRef = ptr::null();
    let status = AXUIElementCopyAttributeValue(element, key, &mut value);
    CFRelease(key);
    if status == 0 { value } else { ptr::null() }
}}

unsafe fn ax_window_number(window: CFTypeRef) -> Option<u32> { unsafe {
    let symbol = libc::dlsym(libc::RTLD_DEFAULT, c"_AXUIElementGetWindow".as_ptr());
    if symbol.is_null() { return None; }
    let get_window: unsafe extern "C" fn(CFTypeRef, *mut u32) -> i32 = std::mem::transmute(symbol);
    let mut number = 0u32;
    if get_window(window, &mut number) == 0 && number != 0 { Some(number) } else { None }
}}

unsafe fn focused_window_facts(pid: i32) -> (Option<String>, Option<BoundsRecord>, Option<String>) { unsafe {
    if !AXIsProcessTrusted() { return (None, None, None); }
    let app = AXUIElementCreateApplication(pid);
    if app.is_null() { return (None, None, None); }
    let budget = std::env::var("MERCURY_DESKTOP_OWNER_TIMEOUT_MS").ok().and_then(|s| s.parse::<u32>().ok()).filter(|n| *n > 0 && *n <= 5000).unwrap_or(1000);
    AXUIElementSetMessagingTimeout(app, budget as f32 / 1000.0);
    let focused = ax_attribute(app, "AXFocusedWindow");
    CFRelease(app);
    if focused.is_null() { return (None, None, None); }
    let title = ax_string(focused, "AXTitle");
    let private_id = ax_window_number(focused);
    let position = ax_attribute(focused, "AXPosition");
    let size = ax_attribute(focused, "AXSize");
    let mut p = point(0.0, 0.0);
    let mut s = CGSize { width: 0.0, height: 0.0 };
    let geometry = if !position.is_null() && !size.is_null() && AXValueGetValue(position, 1, &mut p as *mut CGPoint as *mut c_void) && AXValueGetValue(size, 2, &mut s as *mut CGSize as *mut c_void) {
        Some(BoundsRecord { x: p.x, y: p.y, width: s.width, height: s.height })
    } else { None };
    for value in [position, size, focused] {
        if !value.is_null() { CFRelease(value); }
    }
    let public = geometry.as_ref().map(|bounds| window_facts(pid, None, Some(bounds))).unwrap_or((None, None));
    if let Some(id) = private_id {
        let private = window_facts(pid, Some(id), None);
        if let (Some(a), Some(b)) = (&private.0, &public.0) {
            if a != b { return (None, None, title); }
        }
        if private.0.is_some() { return (private.0, private.1, title); }
    }
    (public.0, public.1, title)
}}

pub fn frontmost_application() -> ApplicationAnswer {
    autoreleasepool(|_| unsafe {
        let Some(workspace_class) = AnyClass::get(c"NSWorkspace") else {
            return ApplicationAnswer::refused("the application layer is not loaded");
        };
        let workspace: *mut AnyObject = msg_send![workspace_class, sharedWorkspace];
        if workspace.is_null() {
            return ApplicationAnswer::refused("the shared workspace is not available");
        }
        let app: *mut AnyObject = msg_send![&*workspace, frontmostApplication];
        if app.is_null() {
            return ApplicationAnswer::refused("no frontmost application");
        }
        let (identity, name, pid, _policy) = app_facts(&*app);
        let Some(identity) = identity.filter(|s| !s.is_empty()) else {
            return ApplicationAnswer::refused("the frontmost application has no bundle identifier");
        };
        let (window_id, bounds, title) = focused_window_facts(pid);
        let mut answer = ApplicationAnswer::found(identity, name, Some(pid as u32), title, bounds);
        answer.window_id = window_id;
        answer.bundle_path = bundle_path(&*app);
        answer
    })
}

unsafe fn ax_text(value: CFTypeRef) -> Option<String> { unsafe {
    if value.is_null() {
        return None;
    }
    let kind = CFGetTypeID(value);
    if kind == CFStringGetTypeID() {
        let text = (*(value as *const NSString)).to_string();
        return if text.is_empty() { None } else { Some(text) };
    }
    if kind == CFNumberGetTypeID() {
        let mut number: f64 = 0.0;
        if CFNumberGetValue(value, NUMBER_FLOAT64, &mut number as *mut f64 as *mut c_void) == 0 {
            return None;
        }
        return Some(if number.fract() == 0.0 && number.abs() < 1e15 { format!("{}", number as i64) } else { format!("{number}") });
    }
    if kind == CFBooleanGetTypeID() {
        return Some(if CFBooleanGetValue(value) != 0 { "true".to_string() } else { "false".to_string() });
    }
    None
}}

unsafe fn ax_string(element: CFTypeRef, name: &str) -> Option<String> { unsafe {
    let value = ax_attribute(element, name);
    let text = ax_text(value);
    if !value.is_null() {
        CFRelease(value);
    }
    text
}}

unsafe fn ax_frame(element: CFTypeRef) -> Option<BoundsRecord> { unsafe {
    let position = ax_attribute(element, "AXPosition");
    let size = ax_attribute(element, "AXSize");
    let mut p = point(0.0, 0.0);
    let mut s = CGSize { width: 0.0, height: 0.0 };
    let frame = if !position.is_null() && !size.is_null() && AXValueGetValue(position, 1, &mut p as *mut CGPoint as *mut c_void) && AXValueGetValue(size, 2, &mut s as *mut CGSize as *mut c_void) {
        Some(BoundsRecord { x: p.x, y: p.y, width: s.width, height: s.height })
    } else {
        None
    };
    for value in [position, size] {
        if !value.is_null() {
            CFRelease(value);
        }
    }
    frame
}}

unsafe fn ax_children_read(element: CFTypeRef) -> (Vec<CFTypeRef>, bool) { unsafe {
    let key = cf_string("AXChildren");
    let mut children: CFTypeRef = ptr::null();
    let status = AXUIElementCopyAttributeValue(element, key, &mut children);
    CFRelease(key);
    let mut list: Vec<CFTypeRef> = Vec::new();
    if status != 0 || children.is_null() {
        return (list, ax_children_unanswered(status));
    }
    if CFGetTypeID(children) == CFArrayGetTypeID() {
        let count = CFArrayGetCount(children);
        for i in 0..count {
            let child = CFArrayGetValueAtIndex(children, i);
            if !child.is_null() {
                list.push(CFRetain(child));
            }
        }
    }
    CFRelease(children);
    (list, false)
}}

unsafe fn ax_children(element: CFTypeRef) -> Vec<CFTypeRef> { unsafe {
    ax_children_read(element).0
}}

unsafe fn ax_children_stand(element: CFTypeRef) -> bool { unsafe {
    let key = cf_string("AXChildren");
    let mut count: isize = 0;
    let status = AXUIElementGetAttributeValueCount(element, key, &mut count);
    CFRelease(key);
    if status == 0 { count > 0 } else { ax_children_unanswered(status) }
}}

unsafe fn tree_element(element: CFTypeRef, depth: u32, focused: CFTypeRef) -> TreeElement { unsafe {
    let mut role = ax_string(element, "AXRole").unwrap_or_else(|| "AXUnknown".to_string());
    if let Some(subrole) = ax_string(element, "AXSubrole") {
        role = format!("{role} ({subrole})");
    }
    let title = ax_string(element, "AXTitle").or_else(|| ax_string(element, "AXDescription")).map(|text| clipped(text, TREE_VALUE_CHARS));
    let value = ax_string(element, "AXValue").map(|text| clipped(text, TREE_VALUE_CHARS));
    TreeElement { depth, role, title, value, frame: ax_frame(element), focused: if focused.is_null() { None } else { Some(CFEqual(element, focused) != 0) }, nth: None, offscreen: None }
}}

pub fn focused_text(pid: i32) -> Result<Option<FocusedText>, String> {
    autoreleasepool(|_| unsafe {
        if !AXIsProcessTrusted() { return Err("Accessibility is not granted".to_string()); }
        let app = AXUIElementCreateApplication(pid);
        if app.is_null() { return Err("the application has no accessibility element".to_string()); }
        AXUIElementSetMessagingTimeout(app, TREE_MESSAGING_TIMEOUT_S);
        let focused = ax_attribute(app, "AXFocusedUIElement");
        CFRelease(app);
        if focused.is_null() { return Ok(None); }
        let role = ax_string(focused, "AXRole").unwrap_or_default();
        let answer = if role == "AXTextArea" {
            let text = ax_string(focused, "AXValue");
            let title = ax_string(focused, "AXTitle").or_else(|| ax_string(focused, "AXDescription"));
            let raw = ax_attribute(focused, "AXVisibleCharacterRange");
            let mut range = [0isize; 2];
            let visible_range = if !raw.is_null() && AXValueGetValue(raw, 4, range.as_mut_ptr() as *mut c_void) && range[0] >= 0 && range[1] >= 0 {
                Some(TextRange { location: range[0] as f64, length: range[1] as f64 })
            } else { None };
            if !raw.is_null() { CFRelease(raw); }
            text.map(|text| FocusedText { text, role, title, visible_range })
        } else { None };
        CFRelease(focused);
        Ok(answer)
    })
}

pub fn accessibility_observation(pid: i32) -> TreeAnswer {
    autoreleasepool(|_| unsafe {
        if !AXIsProcessTrusted() { return TreeAnswer::refused("Accessibility is not granted"); }
        let app = AXUIElementCreateApplication(pid);
        if app.is_null() { return TreeAnswer::refused("the application has no accessibility element"); }
        AXUIElementSetMessagingTimeout(app, TREE_MESSAGING_TIMEOUT_S);
        let window = ax_attribute(app, "AXFocusedWindow");
        let focused = ax_attribute(app, "AXFocusedUIElement");
        CFRelease(app);
        if window.is_null() {
            if !focused.is_null() { CFRelease(focused); }
            return TreeAnswer::refused("the focused window is unavailable");
        }
        let started = std::time::Instant::now();
        let budget = std::time::Duration::from_millis(TREE_BUDGET_MS);
        let mut elements = vec![tree_element(window, 0, focused)];
        let mut ancestors: Vec<CFTypeRef> = Vec::new();
        let mut cursor = if focused.is_null() { ptr::null() } else { CFRetain(focused) };
        let mut inside = false;
        while !cursor.is_null() {
            if CFEqual(cursor, window) != 0 {
                inside = true;
                CFRelease(cursor);
                break;
            }
            if ancestors.len() >= 32 || started.elapsed() >= budget || ancestors.iter().any(|seen| CFEqual(*seen, cursor) != 0) {
                CFRelease(cursor);
                break;
            }
            ancestors.push(cursor);
            cursor = ax_attribute(cursor, "AXParent");
        }
        if inside {
            for ancestor in &ancestors {
                if ax_string(*ancestor, "AXSubrole").as_deref() == Some("AXApplicationDialog") || ax_string(*ancestor, "AXRole").as_deref() == Some("AXSheet") {
                    elements.push(tree_element(*ancestor, 1, focused));
                }
            }
        }
        for ancestor in ancestors { CFRelease(ancestor); }
        let (first, mut truncated) = ax_children_read(window);
        let mut stack: Vec<(CFTypeRef, u32)> = first.into_iter().rev().map(|child| (child, 1)).collect();
        while let Some((element, depth)) = stack.pop() {
            if elements.len() >= 200 || started.elapsed() >= budget {
                CFRelease(element);
                for (rest, _) in stack.drain(..) { CFRelease(rest); }
                truncated = true;
                break;
            }
            elements.push(tree_element(element, depth, focused));
            if depth < 3 {
                let (children, unanswered) = ax_children_read(element);
                truncated |= unanswered;
                for child in children.into_iter().rev() { stack.push((child, depth + 1)); }
            }
            CFRelease(element);
        }
        let focused_element = if inside && !focused.is_null() { Some(tree_element(focused, 0, focused)) } else { None };
        if !focused.is_null() { CFRelease(focused); }
        CFRelease(window);
        TreeAnswer { elements, focused: focused_element, truncated, reason: None, scope: Some("window".to_string()), web_content: None, web_accessibility: None, web_surface: None, window_id: None }
    })
}

pub fn accessibility_tree(pid: i32, max_depth: u32, max_count: u32, scope: &str, request_web: bool) -> TreeAnswer {
    autoreleasepool(|_| unsafe {
        if !AXIsProcessTrusted() {
            return TreeAnswer::refused("Accessibility is not granted to the responsible process (the terminal application that started Mercury)");
        }
        let app = AXUIElementCreateApplication(pid);
        if app.is_null() {
            return TreeAnswer::refused("the application has no accessibility element");
        }
        AXUIElementSetMessagingTimeout(app, TREE_MESSAGING_TIMEOUT_S);
        if ax_string(app, "AXRole").is_none() {
            CFRelease(app);
            return TreeAnswer::refused("the application answered no accessibility element (no such process, or it is not responding)");
        }
        let mut requested = false;
        if request_web {
            for attribute in ["AXEnhancedUserInterface", "AXManualAccessibility"] {
                let key = cf_string(attribute);
                requested |= AXUIElementSetAttributeValue(app, key, kCFBooleanTrue) == 0;
                CFRelease(key);
            }
        }
        let focused = ax_attribute(app, "AXFocusedUIElement");
        let window = ax_attribute(app, "AXFocusedWindow");
        if scope == "window" && window.is_null() {
            if !focused.is_null() { CFRelease(focused); }
            CFRelease(app);
            return TreeAnswer::refused("the focused window is unavailable — use scope:app to read the application's tree or take a screenshot");
        }
        let started = std::time::Instant::now();
        let budget = std::time::Duration::from_millis(TREE_BUDGET_MS);
        let mut elements: Vec<TreeElement> = Vec::new();
        let mut truncated = false;
        let mut reason: Option<String> = None;
        let mut stack: Vec<(CFTypeRef, u32)> = vec![(app, 0)];
        while let Some((element, depth)) = stack.pop() {
            let over_count = elements.len() >= max_count as usize;
            let over_time = started.elapsed() > budget;
            if over_count || over_time {
                truncated = true;
                if over_time {
                    reason = Some(format!("the walk stopped after {} ms", TREE_BUDGET_MS));
                }
                CFRelease(element);
                for (rest, _) in stack.drain(..) {
                    CFRelease(rest);
                }
                break;
            }
            elements.push(tree_element(element, depth, focused));
            if depth < max_depth {
                let (mut children, unanswered) = ax_children_read(element);
                if unanswered {
                    truncated = true;
                    reason.get_or_insert_with(|| UNANSWERED_REASON.to_string());
                }
                if depth == 0 {
                    if !window.is_null() && !children.iter().any(|child| CFEqual(*child, window) != 0) {
                        children.push(CFRetain(window));
                    }
                    let kinds: Vec<(bool, bool)> = children.iter().map(|child| (!window.is_null() && CFEqual(*child, window) != 0, ax_string(*child, "AXRole").as_deref() == Some("AXMenuBar"))).collect();
                    let order = tree_child_order(&kinds, scope == "window");
                    let selected: Vec<CFTypeRef> = order.iter().map(|i| CFRetain(children[*i])).collect();
                    for child in children { CFRelease(child); }
                    children = selected;
                }
                for child in children.into_iter().rev() {
                    stack.push((child, depth + 1));
                }
            } else if ax_children_stand(element) {
                truncated = true;
            }
            CFRelease(element);
        }
        let focused_element = if focused.is_null() { None } else { Some(tree_element(focused, 0, focused)) };
        let window_id = if scope == "window" && !window.is_null() { ax_window_number(window).map(|number| number.to_string()) } else { None };
        if !focused.is_null() { CFRelease(focused); }
        if !window.is_null() { CFRelease(window); }
        let web_content = if elements.iter().any(|element| element.role.starts_with("AXWebArea")) { Some("available") } else if requested { Some("pending") } else if truncated { None } else { Some("absent") };
        TreeAnswer { elements, focused: focused_element, truncated, reason, scope: Some(scope.to_string()), web_content: web_content.map(str::to_string), web_accessibility: Some(requested), web_surface: None, window_id }
    })
}

fn parent_of(pid: i32) -> Option<i32> {
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
    let got = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, &mut info as *mut libc::proc_bsdinfo as *mut c_void, size) };
    if got != size {
        return None;
    }
    Some(info.pbi_ppid as i32)
}

pub fn terminal_window_application(identity: &str, tty: &str, front: Option<u32>) -> ApplicationAnswer {
    autoreleasepool(|_| unsafe {
        let Some(running_class) = AnyClass::get(c"NSRunningApplication") else {
            return ApplicationAnswer::refused("the application layer is not loaded");
        };
        let Some(owned) = terminal_window_id(identity, tty, front) else {
            return ApplicationAnswer::refused("the terminal tty could not be mapped to a window");
        };
        let bundle = NSString::from_str(identity);
        let apps: *mut AnyObject = msg_send![running_class, runningApplicationsWithBundleIdentifier: &*bundle];
        if !apps.is_null() {
            let count: usize = msg_send![&*apps, count];
            for i in 0..count {
                let app: *mut AnyObject = msg_send![&*apps, objectAtIndex: i];
                let (_, name, pid, _) = app_facts(&*app);
                let (window_id, bounds) = window_facts(pid, Some(owned), None);
                if window_id.is_some() {
                    let mut answer = ApplicationAnswer::found(identity.to_string(), name, Some(pid as u32), None, bounds);
                    answer.window_id = window_id;
                    answer.tty = Some(tty.to_string());
                    return answer;
                }
            }
        }
        ApplicationAnswer::refused("the tty's window is not owned by the terminal application")
    })
}

pub fn own_terminal_application() -> ApplicationAnswer {
    autoreleasepool(|_| unsafe {
        let mut buffer = [0 as c_char; 1024];
        let tty = if libc::ttyname_r(libc::STDIN_FILENO, buffer.as_mut_ptr(), buffer.len()) == 0 {
            std::ffi::CStr::from_ptr(buffer.as_ptr()).to_str().ok().map(str::to_string)
        } else { None };
        let program = std::env::var("TERM_PROGRAM").unwrap_or_default();
        let terminal = match program.as_str() {
            "Apple_Terminal" => Some(("com.apple.Terminal", "Terminal")),
            "iTerm.app" => Some(("com.googlecode.iterm2", "iTerm2")),
            _ => None,
        };
        if let Some((identity, name)) = terminal {
            let mut answer = ApplicationAnswer::found(identity.to_string(), Some(name.to_string()), None, None, None);
            answer.tty = tty;
            return answer;
        }
        let Some(running_class) = AnyClass::get(c"NSRunningApplication") else {
            return ApplicationAnswer::refused("the application layer is not loaded");
        };
        let mut pid = libc::getppid();
        for _ in 0..32 {
            if pid <= 1 {
                break;
            }
            let app: *mut AnyObject = msg_send![running_class, runningApplicationWithProcessIdentifier: pid];
            if !app.is_null() {
                let (identity, name, _, policy) = app_facts(&*app);
                if policy == ACTIVATION_POLICY_REGULAR {
                    if let Some(identity) = identity.filter(|s| !s.is_empty()) {
                        let mut answer = ApplicationAnswer::found(identity, name, Some(pid as u32), None, None);
                        answer.tty = tty;
                        return answer;
                    }
                }
            }
            match parent_of(pid) {
                Some(parent) if parent != pid => pid = parent,
                _ => break,
            }
        }
        ApplicationAnswer::refused("no application with a bundle identifier above this process")
    })
}

pub fn cursor() -> Result<(f64, f64), String> {
    unsafe {
        let event = CGEventCreate(ptr::null_mut());
        if event.is_null() {
            return Err("the cursor position could not be read".to_string());
        }
        let location = CGEventGetLocation(event);
        CFRelease(event);
        Ok((location.x, location.y))
    }
}

unsafe fn source() -> Result<CGEventSourceRef, String> { unsafe {
    let source = CGEventSourceCreate(EVENT_SOURCE_HID_SYSTEM_STATE);
    if source.is_null() {
        return Err("no event source".to_string());
    }
    Ok(source)
}}

unsafe fn post(event: CGEventRef) -> Result<(), String> { unsafe {
    if event.is_null() {
        return Err("the event could not be created".to_string());
    }
    #[cfg(not(test))]
    CGEventPost(HID_EVENT_TAP, event);
    #[cfg(test)]
    type_char_tests::record(event);
    CFRelease(event);
    Ok(())
}}

fn button_number(button: Button) -> u32 {
    match button {
        Button::Left => 0,
        Button::Right => 1,
        Button::Middle => 2,
    }
}

fn button_event(button: Button, down: bool) -> u32 {
    match (button, down) {
        (Button::Left, true) => 1,
        (Button::Left, false) => 2,
        (Button::Right, true) => 3,
        (Button::Right, false) => 4,
        (Button::Middle, true) => 25,
        (Button::Middle, false) => 26,
    }
}

fn drag_event(button: Button) -> u32 {
    match button {
        Button::Left => 6,
        Button::Right => 7,
        Button::Middle => 27,
    }
}

pub fn mouse_move(x: f64, y: f64) -> Result<(), String> {
    unsafe {
        let source = source()?;
        let event = CGEventCreateMouseEvent(source, EVENT_MOUSE_MOVED, point(x, y), 0);
        let posted = post(event);
        CFRelease(source);
        posted
    }
}

pub fn mouse_drag(button: Button, x: f64, y: f64) -> Result<(), String> {
    unsafe {
        let source = source()?;
        let event = CGEventCreateMouseEvent(source, drag_event(button), point(x, y), button_number(button));
        let posted = post(event);
        CFRelease(source);
        posted
    }
}

pub fn mouse_button(button: Button, down: bool, x: f64, y: f64, count: u32) -> Result<(), String> {
    unsafe {
        let source = source()?;
        let event = CGEventCreateMouseEvent(source, button_event(button, down), point(x, y), button_number(button));
        if !event.is_null() {
            CGEventSetIntegerValueField(event, MOUSE_EVENT_CLICK_STATE, count as i64);
        }
        let posted = post(event);
        CFRelease(source);
        posted
    }
}

pub fn scroll(delta_x: i32, delta_y: i32) -> Result<(), String> {
    unsafe {
        let source = source()?;
        let event = CGEventCreateScrollWheelEvent2(source, SCROLL_EVENT_UNIT_LINE, 2, -delta_y, -delta_x, 0);
        let posted = post(event);
        CFRelease(source);
        posted
    }
}

fn flags_of(active: &[Modifier]) -> u64 {
    let mut flags = FLAG_NON_COALESCED;
    for modifier in active {
        flags |= match modifier {
            Modifier::Shift => FLAG_SHIFT,
            Modifier::Control => FLAG_CONTROL,
            Modifier::Alt => FLAG_ALTERNATE,
            Modifier::Super => FLAG_COMMAND,
        };
    }
    flags
}

fn ansi_keycode(c: u8) -> Option<(u16, bool)> {
    let plain = |code: u16| Some((code, false));
    let shifted = |code: u16| Some((code, true));
    match c as char {
        'a' => plain(0x00),
        's' => plain(0x01),
        'd' => plain(0x02),
        'f' => plain(0x03),
        'h' => plain(0x04),
        'g' => plain(0x05),
        'z' => plain(0x06),
        'x' => plain(0x07),
        'c' => plain(0x08),
        'v' => plain(0x09),
        'b' => plain(0x0b),
        'q' => plain(0x0c),
        'w' => plain(0x0d),
        'e' => plain(0x0e),
        'r' => plain(0x0f),
        'y' => plain(0x10),
        't' => plain(0x11),
        '1' => plain(0x12),
        '2' => plain(0x13),
        '3' => plain(0x14),
        '4' => plain(0x15),
        '6' => plain(0x16),
        '5' => plain(0x17),
        '=' => plain(0x18),
        '9' => plain(0x19),
        '7' => plain(0x1a),
        '-' => plain(0x1b),
        '8' => plain(0x1c),
        '0' => plain(0x1d),
        ']' => plain(0x1e),
        'o' => plain(0x1f),
        'u' => plain(0x20),
        '[' => plain(0x21),
        'i' => plain(0x22),
        'p' => plain(0x23),
        'l' => plain(0x25),
        'j' => plain(0x26),
        '\'' => plain(0x27),
        'k' => plain(0x28),
        ';' => plain(0x29),
        '\\' => plain(0x2a),
        ',' => plain(0x2b),
        '/' => plain(0x2c),
        'n' => plain(0x2d),
        'm' => plain(0x2e),
        '.' => plain(0x2f),
        '`' => plain(0x32),
        'A'..='Z' => ansi_keycode(c.to_ascii_lowercase()).map(|(code, _)| (code, true)),
        '!' => shifted(0x12),
        '@' => shifted(0x13),
        '#' => shifted(0x14),
        '$' => shifted(0x15),
        '^' => shifted(0x16),
        '%' => shifted(0x17),
        '+' => shifted(0x18),
        '(' => shifted(0x19),
        '&' => shifted(0x1a),
        '_' => shifted(0x1b),
        '*' => shifted(0x1c),
        ')' => shifted(0x1d),
        '}' => shifted(0x1e),
        '{' => shifted(0x21),
        '"' => shifted(0x27),
        ':' => shifted(0x29),
        '|' => shifted(0x2a),
        '<' => shifted(0x2b),
        '?' => shifted(0x2c),
        '>' => shifted(0x2f),
        '~' => shifted(0x32),
        _ => None,
    }
}

fn keycode(key: KeyName) -> Result<(u16, bool), String> {
    let plain = |code: u16| Ok((code, false));
    match key {
        KeyName::Enter => plain(KEY_RETURN),
        KeyName::Tab => plain(KEY_TAB),
        KeyName::Escape => plain(KEY_ESCAPE),
        KeyName::Backspace => plain(KEY_BACKSPACE),
        KeyName::Delete => plain(KEY_FORWARD_DELETE),
        KeyName::Space => plain(KEY_SPACE),
        KeyName::Up => plain(KEY_UP),
        KeyName::Down => plain(KEY_DOWN),
        KeyName::Left => plain(KEY_LEFT),
        KeyName::Right => plain(KEY_RIGHT),
        KeyName::Home => plain(KEY_HOME),
        KeyName::End => plain(KEY_END),
        KeyName::PageUp => plain(KEY_PAGE_UP),
        KeyName::PageDown => plain(KEY_PAGE_DOWN),
        KeyName::Function(n) => FUNCTION_KEYS.get((n as usize).saturating_sub(1)).copied().map(|code| (code, false)).ok_or_else(|| format!("no such key: f{n}")),
        KeyName::Shift => plain(KEY_SHIFT),
        KeyName::Control => plain(KEY_CONTROL),
        KeyName::Alt => plain(KEY_OPTION),
        KeyName::Super => plain(KEY_COMMAND),
        KeyName::Char(c) => ansi_keycode(c).ok_or_else(|| format!("no such key: {}", c as char)),
    }
}

pub fn key(key: KeyName, down: bool, shifted: bool, active: &[Modifier]) -> Result<(), String> {
    let (code, symbol_shift) = keycode(key)?;
    let mut flags = flags_of(active);
    if shifted || symbol_shift {
        flags |= FLAG_SHIFT;
    }
    unsafe {
        let source = source()?;
        let event = CGEventCreateKeyboardEvent(source, code, down);
        if event.is_null() {
            CFRelease(source);
            return Err("the key event could not be created".to_string());
        }
        if flags & FLAG_CHORD_MASK == 0 {
            if let Some(c) = key.character(shifted) {
                let mut units = [0u16; 2];
                let encoded = c.encode_utf16(&mut units);
                CGEventKeyboardSetUnicodeString(event, encoded.len(), encoded.as_ptr());
            }
        }
        CGEventSetFlags(event, flags);
        let posted = post(event);
        CFRelease(source);
        posted
    }
}

unsafe fn tap_code(source: CGEventSourceRef, code: u16) -> Result<(), String> { unsafe {
    for down in [true, false] {
        let event = CGEventCreateKeyboardEvent(source, code, down);
        if !event.is_null() {
            CGEventSetFlags(event, FLAG_NON_COALESCED);
        }
        post(event)?;
    }
    Ok(())
}}

pub fn type_char(c: char) -> Result<(), String> {
    unsafe {
        let source = source()?;
        let result = match c {
            '\n' | '\r' => tap_code(source, KEY_RETURN),
            '\t' => tap_code(source, KEY_TAB),
            _ => {
                let mut units = [0u16; 2];
                let encoded = c.encode_utf16(&mut units);
                let mut outcome = Ok(());
                for down in [true, false] {
                    let event = CGEventCreateKeyboardEvent(source, if c == ' ' { KEY_SPACE } else { 0 }, down);
                    if !event.is_null() {
                        if c == ' ' {
                            CGEventSetIntegerValueField(event, KEYBOARD_EVENT_MAKER, KEYBOARD_EVENT_MAKER_APPKIT);
                        }
                        CGEventKeyboardSetUnicodeString(event, encoded.len(), encoded.as_ptr());
                        CGEventSetFlags(event, FLAG_NON_COALESCED);
                    }
                    outcome = post(event);
                    if outcome.is_err() {
                        break;
                    }
                }
                outcome
            }
        };
        CFRelease(source);
        result
    }
}
pub fn find_application(wanted: &str) -> ApplicationAnswer {
    autoreleasepool(|_| unsafe {
        let Some(class) = AnyClass::get(c"NSWorkspace") else { return ApplicationAnswer::refused("the application layer is not loaded"); };
        let workspace: *mut AnyObject = msg_send![class, sharedWorkspace];
        if workspace.is_null() { return ApplicationAnswer::refused("the shared workspace is not available"); }
        let apps: *mut AnyObject = msg_send![&*workspace, runningApplications];
        if apps.is_null() { return ApplicationAnswer::refused("running applications could not be read"); }
        let count: usize = msg_send![&*apps, count];
        let mut found = Vec::new();
        for index in 0..count {
            let app: *mut AnyObject = msg_send![&*apps, objectAtIndex: index];
            if app.is_null() { continue; }
            let (identity, name, pid, policy) = app_facts(&*app);
            if policy != ACTIVATION_POLICY_REGULAR { continue; }
            if identity.as_deref().is_some_and(|value| value.eq_ignore_ascii_case(wanted)) || name.as_deref().is_some_and(|value| value.eq_ignore_ascii_case(wanted)) {
                if let Some(identity) = identity {
                    found.push(ApplicationAnswer::found(identity, name, Some(pid as u32), None, None));
                }
            }
        }
        if found.len() == 1 { found.remove(0) }
        else { ApplicationAnswer::refused(&format!("{} running applications named {} — use a unique application name or bundle id", found.len(), wanted)) }
    })
}

pub fn activate_application(pid: i32, identity: &str) -> Result<(), String> {
    autoreleasepool(|_| unsafe {
        let Some(class) = AnyClass::get(c"NSRunningApplication") else { return Err("the application layer is not loaded".to_string()); };
        let app: *mut AnyObject = msg_send![class, runningApplicationWithProcessIdentifier: pid];
        if app.is_null() { return Err("the application is no longer running".to_string()); }
        let (current, _, _, _) = app_facts(&*app);
        if current.as_deref() != Some(identity) { return Err("the application's identity changed before focus".to_string()); }
        let activated: bool = msg_send![&*app, activateWithOptions: 2usize];
        if activated { Ok(()) } else { Err("the application did not accept focus".to_string()) }
    })
}

pub fn read_clipboard() -> Result<String, String> {
    autoreleasepool(|_| unsafe {
        let Some(class) = AnyClass::get(c"NSPasteboard") else { return Err("the clipboard is unavailable".to_string()); };
        let board: *mut AnyObject = msg_send![class, generalPasteboard];
        if board.is_null() { return Err("the clipboard is unavailable".to_string()); }
        let kind = NSString::from_str("public.utf8-plain-text");
        let text: Option<Retained<NSString>> = msg_send![&*board, stringForType: &*kind];
        text.map(|text| text.to_string()).ok_or_else(|| "the clipboard has no text".to_string())
    })
}

fn matching_element(candidate: &TreeElement, wanted: &TreeElement) -> bool {
    candidate.role == wanted.role && candidate.title == wanted.title && match (&candidate.frame, &wanted.frame) {
        (None, None) => true,
        (Some(a), Some(b)) => a.x == b.x && a.y == b.y && a.width == b.width && a.height == b.height,
        _ => false,
    }
}

unsafe fn unique_element(pid: i32, wanted: &TreeElement, started: std::time::Instant, budget: std::time::Duration) -> Result<(CFTypeRef, CFTypeRef), String> { unsafe {
    if !AXIsProcessTrusted() { return Err("Accessibility is not granted".to_string()); }
    let app = AXUIElementCreateApplication(pid);
    if app.is_null() { return Err("the application has no accessibility element".to_string()); }
    AXUIElementSetMessagingTimeout(app, TREE_MESSAGING_TIMEOUT_S);
    let window = ax_attribute(app, "AXFocusedWindow");
    CFRelease(app);
    if window.is_null() { return Err("the focused window is unavailable".to_string()); }
    let mut stack = vec![(CFRetain(window), 1u32)];
    let mut matches: Vec<CFTypeRef> = Vec::new();
    let mut count = 0;
    let mut complete = true;
    while let Some((element, depth)) = stack.pop() {
        if count >= TREE_LIMIT_REACH || started.elapsed() > budget {
            complete = false;
            CFRelease(element);
            break;
        }
        count += 1;
        let row = tree_element(element, depth, ptr::null());
        if matching_element(&row, wanted) { matches.push(CFRetain(element)); }
        if depth < TREE_DEPTH_REACH {
            let (children, unanswered) = ax_children_read(element);
            if unanswered { complete = false; }
            for child in children.into_iter().rev() { stack.push((child, depth + 1)); }
        } else if ax_children_stand(element) { complete = false; }
        CFRelease(element);
    }
    for (rest, _) in stack { CFRelease(rest); }
    let chosen = match wanted.nth {
        Some(nth) if complete => matches.get(nth as usize).copied(),
        None if complete && matches.len() == 1 => Some(matches[0]),
        _ => None,
    };
    let Some(selected) = chosen else {
        for matched in matches { CFRelease(matched); }
        CFRelease(window);
        return Err(ELEMENT_NOT_UNIQUE.to_string());
    };
    for matched in matches { if matched != selected { CFRelease(matched); } }
    Ok((window, selected))
}}

pub fn read_element(pid: i32, wanted: &TreeElement) -> Result<Option<crate::ElementText>, String> {
    autoreleasepool(|_| unsafe {
        let started = std::time::Instant::now();
        let budget = std::time::Duration::from_millis(TREE_BUDGET_MS);
        let (window, selected) = unique_element(pid, wanted, started, budget)?;
        CFRelease(window);
        let role = wanted.role.clone();
        let title = ax_string(selected, "AXTitle").or_else(|| ax_string(selected, "AXDescription"));
        if role.contains("Secure") { CFRelease(selected); return Err("secure fields cannot be read".to_string()); }
        let direct = ax_string(selected, "AXValue");
        let mut text = String::new();
        let mut truncated = false;
        if let Some(value) = direct { text = value; }
        else if !["AXTextField", "AXTextArea", "AXSearchField"].iter().any(|prefix| role.starts_with(prefix)) {
            let mut pending = vec![(CFRetain(selected), 0u32)];
            let mut rows = 0;
            while let Some((element, depth)) = pending.pop() {
                if rows >= TREE_LIMIT_REACH || started.elapsed() > budget || text.chars().count() > 20000 {
                    truncated = true;
                    CFRelease(element);
                    break;
                }
                rows += 1;
                let subrole = ax_string(element, "AXSubrole").unwrap_or_default();
                if !subrole.contains("Secure") {
                    let label = ax_string(element, "AXTitle").or_else(|| ax_string(element, "AXDescription"));
                    let value = ax_string(element, "AXValue");
                    let line = match (label, value) {
                        (Some(label), Some(value)) if label != value => format!("{label}: {value}"),
                        (Some(value), _) | (_, Some(value)) => value,
                        _ => String::new(),
                    };
                    if !line.trim().is_empty() { if !text.is_empty() { text.push('\n'); } text.push_str(&line); }
                    if depth < TREE_DEPTH_REACH {
                        for child in ax_children(element).into_iter().rev() { pending.push((child, depth + 1)); }
                    } else if ax_children_stand(element) { truncated = true; }
                }
                CFRelease(element);
            }
            for (rest, _) in pending { CFRelease(rest); }
        }
        CFRelease(selected);
        truncated |= text.chars().count() > 20000;
        text = text.chars().take(20000).collect();
        Ok(Some(crate::ElementText { text, role, title, truncated }))
    })
}

unsafe fn ax_actions(element: CFTypeRef) -> Vec<String> { unsafe {
    let mut names: CFTypeRef = ptr::null();
    let mut list: Vec<String> = Vec::new();
    if AXUIElementCopyActionNames(element, &mut names) != 0 || names.is_null() { return list; }
    if CFGetTypeID(names) == CFArrayGetTypeID() {
        for i in 0..CFArrayGetCount(names) {
            if let Some(name) = ax_text(CFArrayGetValueAtIndex(names, i)) { list.push(name); }
        }
    }
    CFRelease(names);
    list
}}

unsafe fn settled_frame(element: CFTypeRef, before: Option<BoundsRecord>) -> Option<BoundsRecord> { unsafe {
    let mut frame = before;
    let mut moved = false;
    for _ in 0..SCROLL_SETTLE_READS {
        std::thread::sleep(std::time::Duration::from_millis(SCROLL_SETTLE_MS));
        let next = ax_frame(element);
        let changed = !same_frame(&next, &frame);
        frame = next;
        if moved && !changed { break; }
        moved |= changed;
    }
    frame
}}

unsafe fn settled_value(element: CFTypeRef, text: &str) -> Option<String> { unsafe {
    let wanted = if text.is_empty() { None } else { Some(text.to_string()) };
    let mut value = ax_string(element, "AXValue");
    for _ in 0..SCROLL_SETTLE_READS {
        if value == wanted { break; }
        std::thread::sleep(std::time::Duration::from_millis(SCROLL_SETTLE_MS));
        value = ax_string(element, "AXValue");
    }
    value
}}

unsafe fn frontmost_pid() -> Option<i32> { unsafe {
    let class = AnyClass::get(c"NSWorkspace")?;
    let workspace: *mut AnyObject = msg_send![class, sharedWorkspace];
    if workspace.is_null() { return None; }
    let app: *mut AnyObject = msg_send![&*workspace, frontmostApplication];
    if app.is_null() { return None; }
    let pid: i32 = msg_send![&*app, processIdentifier];
    Some(pid)
}}

unsafe fn pid_under(x: f64, y: f64) -> Option<i32> { unsafe {
    let system = AXUIElementCreateSystemWide();
    if system.is_null() { return None; }
    let mut element: CFTypeRef = ptr::null();
    let found = AXUIElementCopyElementAtPosition(system, x as f32, y as f32, &mut element);
    CFRelease(system);
    if found != 0 || element.is_null() { return None; }
    let mut pid: i32 = 0;
    let read = AXUIElementGetPid(element, &mut pid);
    CFRelease(element);
    if read == 0 { Some(pid) } else { None }
}}

unsafe fn wheel_into_view(pid: i32, window: CFTypeRef, element: CFTypeRef, started: std::time::Instant, budget: std::time::Duration) -> ScrollAnswer { unsafe {
    let Some(viewport) = ax_frame(window) else {
        return ScrollAnswer { scrolled: false, road: None, frame: ax_frame(element), reason: Some(format!("{WHEEL_FAILED}: the window's frame is unavailable")) };
    };
    let mut frame = ax_frame(element);
    let mut at: Option<(f64, f64)> = None;
    for _ in 0..SCROLL_WHEEL_STEPS {
        let Some(current) = frame.as_ref() else { break };
        let (dx, dy) = hidden_by(current, &viewport);
        if dx == 0 && dy == 0 {
            return ScrollAnswer { scrolled: true, road: Some(ROAD_WHEEL.to_string()), frame, reason: at.map(|(x, y)| wheel_words(x, y)) };
        }
        if started.elapsed() > budget { break; }
        let x = (current.x + current.width / 2.0).clamp(viewport.x + 2.0, viewport.x + viewport.width - 2.0);
        let y = viewport.y + viewport.height / 2.0;
        if pid_under(x, y).is_some_and(|owner| owner != pid) {
            return ScrollAnswer { scrolled: false, road: None, frame, reason: Some(covered_words(x, y)) };
        }
        if mouse_move(x, y).and_then(|_| scroll(dx * SCROLL_WHEEL_LINES, dy * SCROLL_WHEEL_LINES)).is_err() { break; }
        at = Some((x, y));
        frame = settled_frame(element, frame);
    }
    ScrollAnswer { scrolled: false, road: None, frame, reason: Some(WHEEL_FAILED.to_string()) }
}}

pub fn scroll_to_visible(pid: i32, wanted: &TreeElement, wheel: bool) -> Result<ScrollAnswer, String> {
    autoreleasepool(|_| unsafe {
        if frontmost_pid() != Some(pid) { return Err(NOT_IN_FRONT.to_string()); }
        let started = std::time::Instant::now();
        let budget = std::time::Duration::from_millis(TREE_BUDGET_MS);
        let (window, selected) = unique_element(pid, wanted, started, budget)?;
        let answer = if ax_actions(selected).iter().any(|name| name == SCROLL_ACTION) {
            let before = ax_frame(selected);
            let action = cf_string(SCROLL_ACTION);
            let status = AXUIElementPerformAction(selected, action);
            CFRelease(action);
            if status == 0 {
                ScrollAnswer { scrolled: true, road: Some(ROAD_ACTION.to_string()), frame: settled_frame(selected, before), reason: None }
            } else {
                ScrollAnswer { scrolled: false, road: None, frame: before, reason: Some(format!("{SCROLL_UNSUPPORTED}; the action answered accessibility error {status}")) }
            }
        } else if wheel {
            wheel_into_view(pid, window, selected, started, budget)
        } else {
            ScrollAnswer { scrolled: false, road: None, frame: ax_frame(selected), reason: Some(SCROLL_UNSUPPORTED.to_string()) }
        };
        CFRelease(selected);
        CFRelease(window);
        Ok(answer)
    })
}

pub fn clickable_point(_pid: i32, _wanted: &TreeElement) -> Result<ClickablePointAnswer, String> {
    Ok(ClickablePointAnswer { x: None, y: None, road: None, reason: Some("the clickable point is read on Windows only".to_string()) })
}

pub fn set_value(pid: i32, wanted: &TreeElement, text: &str) -> Result<ValueAnswer, String> {
    autoreleasepool(|_| unsafe {
        if frontmost_pid() != Some(pid) { return Err(NOT_IN_FRONT.to_string()); }
        let started = std::time::Instant::now();
        let budget = std::time::Duration::from_millis(TREE_BUDGET_MS);
        let (window, selected) = unique_element(pid, wanted, started, budget)?;
        CFRelease(window);
        let secure = wanted.role.contains("Secure") || ax_string(selected, "AXSubrole").is_some_and(|subrole| subrole.contains("Secure"));
        let current = |element: CFTypeRef| if secure { None } else { ax_string(element, "AXValue") };
        let key = cf_string("AXValue");
        let mut settable: u8 = 0;
        let asked = AXUIElementIsAttributeSettable(selected, key, &mut settable);
        if asked != 0 || settable == 0 {
            CFRelease(key);
            let value = current(selected);
            CFRelease(selected);
            return Ok(ValueAnswer { set: false, value, reason: Some(VALUE_UNSUPPORTED.to_string()) });
        }
        let value = cf_string(text);
        let status = AXUIElementSetAttributeValue(selected, key, value);
        CFRelease(value);
        CFRelease(key);
        if status != 0 {
            let value = current(selected);
            CFRelease(selected);
            return Ok(ValueAnswer { set: false, value, reason: Some(format!("{VALUE_UNSUPPORTED}; the value answered accessibility error {status}")) });
        }
        let read_back = if secure { None } else { settled_value(selected, text) };
        CFRelease(selected);
        Ok(ValueAnswer { set: true, value: read_back, reason: if secure { Some(SECURE_NOT_READ_BACK.to_string()) } else { None } })
    })
}

#[cfg(test)]
mod capture_rect_tests {
    use super::{capture_rect, BoundsRecord, DisplayRecord};

    #[test]
    fn the_region_rect_is_in_display_points_whatever_the_scale() {
        let retina = DisplayRecord { index: 0, id: "1".into(), origin_x: 0.0, origin_y: 0.0, width: 1440.0, height: 900.0, scale: 2.0, primary: true, work: None };
        let window = BoundsRecord { x: 0.0, y: 122.0, width: 1440.0, height: 778.0 };
        let r = capture_rect(&retina, &window);
        assert_eq!((r.origin.x, r.origin.y, r.size.width, r.size.height), (0.0, 122.0, 1440.0, 778.0));
        let second = DisplayRecord { index: 1, id: "2".into(), origin_x: 1440.0, origin_y: -200.0, width: 2560.0, height: 1440.0, scale: 2.0, primary: false, work: None };
        let r = capture_rect(&second, &BoundsRecord { x: 1540.0, y: 100.0, width: 800.0, height: 600.0 });
        assert_eq!((r.origin.x, r.origin.y, r.size.width, r.size.height), (100.0, 300.0, 800.0, 600.0));
    }
}

#[cfg(test)]
mod read_element_tests {
    use super::*;

    #[test]
    fn a_value_change_does_not_change_the_addressed_control() {
        let original = TreeElement { depth: 1, role: "AXTextField".into(), title: Some("URL".into()), value: Some("old".into()), frame: None, focused: None, nth: None, offscreen: None };
        let mut current = original.clone();
        current.value = Some("new".into());
        assert!(matching_element(&current, &original));
        current.title = Some("Another field".into());
        assert!(!matching_element(&current, &original));
    }

    #[test]
    fn a_moved_control_is_not_the_old_target() {
        let original = TreeElement { depth: 1, role: "AXTextField".into(), title: Some("URL".into()), value: None, frame: Some(BoundsRecord { x: 10.0, y: 20.0, width: 40.0, height: 30.0 }), focused: None, nth: None, offscreen: None };
        let mut current = original.clone();
        current.frame.as_mut().unwrap().x += 1.0;
        assert!(!matching_element(&current, &original));
        current.frame = None;
        assert!(!matching_element(&current, &original));
    }
}

#[cfg(test)]
mod type_char_tests {
    use super::*;
    use objc2::sel;
    use std::cell::RefCell;

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGEventGetType(event: CGEventRef) -> u32;
        fn CGEventGetFlags(event: CGEventRef) -> u64;
        fn CGEventGetIntegerValueField(event: CGEventRef, field: u32) -> i64;
        fn CGEventKeyboardGetUnicodeString(event: CGEventRef, max: usize, length: *mut usize, string: *mut u16);
        fn CGEventCreateCopy(event: CGEventRef) -> CGEventRef;
    }

    const KEYBOARD_EVENT_KEYCODE: u32 = 9;
    const EVENT_KEY_DOWN: u32 = 10;
    const EVENT_KEY_UP: u32 = 11;
    const THROUGH_APPKIT: &str = "type-char-through-appkit";

    #[repr(C)]
    struct Event([u8; 0]);

    unsafe impl objc2::RefEncode for Event {
        const ENCODING_REF: objc2::Encoding = objc2::Encoding::Pointer(&objc2::Encoding::Struct("__CGEvent", &[]));
    }

    thread_local! {
        static POSTED: RefCell<Vec<CGEventRef>> = const { RefCell::new(Vec::new()) };
    }

    pub(super) unsafe fn record(event: CGEventRef) { unsafe {
        let copy = CGEventCreateCopy(event);
        POSTED.with_borrow_mut(|posted| posted.push(copy));
    }}

    fn typed(c: char) -> Vec<(u32, i64, u64, bool, String)> {
        type_char(c).unwrap();
        POSTED.take().into_iter().map(|event| unsafe {
            let mut units = [0u16; 4];
            let mut length = 0;
            CGEventKeyboardGetUnicodeString(event, units.len(), &mut length, units.as_mut_ptr());
            let marked = CGEventGetIntegerValueField(event, KEYBOARD_EVENT_MAKER) == KEYBOARD_EVENT_MAKER_APPKIT;
            let key = (CGEventGetType(event), CGEventGetIntegerValueField(event, KEYBOARD_EVENT_KEYCODE), CGEventGetFlags(event), marked, String::from_utf16_lossy(&units[..length.min(units.len())]));
            CFRelease(event);
            key
        }).collect()
    }

    fn key(code: u16, marked: bool, string: &str) -> Vec<(u32, i64, u64, bool, String)> {
        [EVENT_KEY_DOWN, EVENT_KEY_UP].map(|kind| (kind, code as i64, FLAG_NON_COALESCED, marked, string.to_string())).to_vec()
    }

    #[test]
    fn a_space_is_posted_as_the_space_key_with_appkit_s_mark_and_no_other_character_is() {
        assert_eq!(typed(' '), key(KEY_SPACE, true, " "));
        for c in ['a', 'Z', '.', 'é', '日', '😀', '\u{a0}'] {
            assert_eq!(typed(c), key(0, false, &c.to_string()), "{c:?}");
        }
    }

    #[test]
    fn a_line_break_and_a_tab_are_posted_as_their_keys_down_and_up() {
        for (c, code) in [('\n', KEY_RETURN), ('\r', KEY_RETURN), ('\t', KEY_TAB)] {
            let keys: Vec<(u32, i64, u64, bool)> = typed(c).into_iter().map(|(kind, code, flags, marked, _)| (kind, code, flags, marked)).collect();
            assert_eq!(keys, [EVENT_KEY_DOWN, EVENT_KEY_UP].map(|kind| (kind, code as i64, FLAG_NON_COALESCED, false)), "{c:?}");
        }
    }

    #[test]
    fn appkit_marks_a_key_event_it_makes_with_the_value_a_typed_space_carries() {
        autoreleasepool(|_| unsafe {
            let Some(events) = AnyClass::get(c"NSEvent") else { return };
            let space = NSString::from_str(" ");
            let made: Option<Retained<AnyObject>> = msg_send![events, keyEventWithType: 10usize, location: CGPoint { x: 0.0, y: 0.0 }, modifierFlags: 0usize, timestamp: 0.0f64, windowNumber: 0isize, context: ptr::null::<AnyObject>(), characters: &*space, charactersIgnoringModifiers: &*space, isARepeat: false, keyCode: KEY_SPACE];
            let event: *const Event = msg_send![&*made.unwrap(), CGEvent];
            assert_eq!(CGEventGetIntegerValueField(event as CGEventRef, KEYBOARD_EVENT_MAKER), KEYBOARD_EVENT_MAKER_APPKIT);
            let source = source().unwrap();
            let created = CGEventCreateKeyboardEvent(source, KEY_SPACE, true);
            assert_ne!(CGEventGetIntegerValueField(created, KEYBOARD_EVENT_MAKER), KEYBOARD_EVENT_MAKER_APPKIT);
            CFRelease(created);
            CFRelease(source);
        })
    }

    #[used]
    #[unsafe(link_section = "__DATA,__mod_init_func")]
    static ON_THE_MAIN_THREAD: extern "C" fn() = {
        extern "C" fn before_main() {
            if std::env::args().nth(1).as_deref() == Some(THROUGH_APPKIT) {
                std::process::exit(if std::panic::catch_unwind(spaces_through_appkit).is_ok() { 0 } else { 1 });
            }
        }
        before_main
    };

    fn spaces_through_appkit() {
        autoreleasepool(|_| unsafe {
            let (Some(spell), Some(views), Some(events)) = (AnyClass::get(c"NSSpellChecker"), AnyClass::get(c"NSTextView"), AnyClass::get(c"NSEvent")) else { return };
            let records: bool = msg_send![spell, respondsToSelector: sel!(_recordKeyDownEvent:)];
            if !records {
                return;
            }
            let key_downs = |text: &str| -> Vec<CGEventRef> {
                text.chars().for_each(|c| type_char(c).unwrap());
                POSTED.take().into_iter().filter(|event| CGEventGetType(*event) == EVENT_KEY_DOWN).collect()
            };
            let through = |keys: &[CGEventRef]| -> String {
                let view: Retained<AnyObject> = msg_send![views, new];
                let context: Retained<AnyObject> = msg_send![&*view, inputContext];
                for key in keys {
                    let event: Retained<AnyObject> = msg_send![events, eventWithCGEvent: *key as *const Event];
                    let _: () = msg_send![spell, _recordKeyDownEvent: &*event];
                    let _: bool = msg_send![&*context, handleEvent: &*event];
                }
                let text: Retained<NSString> = msg_send![&*view, string];
                text.to_string()
            };
            assert_eq!(through(&key_downs("x  ")), "x  ");
            let source = source().unwrap();
            let created = CGEventCreateKeyboardEvent(source, KEY_SPACE, true);
            let unmarked = key_downs("x  ");
            for key in &unmarked {
                CGEventSetIntegerValueField(*key, KEYBOARD_EVENT_MAKER, CGEventGetIntegerValueField(created, KEYBOARD_EVENT_MAKER));
            }
            let substitutes: bool = msg_send![spell, isAutomaticPeriodSubstitutionEnabled];
            if substitutes {
                assert_eq!(through(&unmarked), "x. ");
            }
        })
    }

    #[test]
    fn appkit_inserts_two_typed_spaces_and_makes_a_period_of_them_only_without_the_mark() {
        let child = std::process::Command::new(std::env::current_exe().unwrap()).arg(THROUGH_APPKIT).output().unwrap();
        assert!(child.status.success(), "{}", String::from_utf8_lossy(&child.stderr));
    }
}
