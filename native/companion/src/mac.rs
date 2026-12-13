use crate::Frame;
use objc2::{class, msg_send, rc::Retained, runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel}, sel};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use std::{ffi::c_void, io, ptr};

type Ref = *mut c_void;

#[link(name = "AppKit", kind = "framework")]
#[link(name = "QuartzCore", kind = "framework")]
unsafe extern "C" {}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFDataCreate(allocator: Ref, bytes: *const u8, length: isize) -> Ref;
    fn CFRelease(object: Ref);
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGPreflightListenEventAccess() -> bool;
    fn CGPreflightPostEventAccess() -> bool;
    fn CGColorSpaceCreateWithName(name: Ref) -> Ref;
    static kCGColorSpaceSRGB: Ref;
    fn CGDataProviderCreateWithCFData(data: Ref) -> Ref;
    fn CGImageCreate(
        w: usize,
        h: usize,
        bits: usize,
        pixel: usize,
        row: usize,
        space: Ref,
        flags: u32,
        provider: Ref,
        decode: *const f64,
        interpolate: bool,
        intent: u32,
    ) -> Ref;
}

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> bool;
}

struct Owned(Ref);

impl Owned {
    fn new(item: Ref) -> io::Result<Self> {
        if item.is_null() { Err(io::Error::other("the pane could not be drawn")) } else { Ok(Self(item)) }
    }
}

impl Drop for Owned {
    fn drop(&mut self) {
        unsafe { CFRelease(self.0) }
    }
}

fn passive_panel() -> &'static AnyClass {
    static CLASS: std::sync::OnceLock<&AnyClass> = std::sync::OnceLock::new();
    CLASS.get_or_init(|| unsafe {
        extern "C-unwind" fn never(_: &AnyObject, _: Sel) -> Bool { Bool::NO }
        let mut class = ClassBuilder::new(c"MercuryPassivePanel", class!(NSPanel)).unwrap();
        class.add_method(sel!(canBecomeKeyWindow), never as extern "C-unwind" fn(_, _) -> _);
        class.add_method(sel!(canBecomeMainWindow), never as extern "C-unwind" fn(_, _) -> _);
        class.register()
    })
}

pub struct Pane {
    window: Retained<AnyObject>,
    view: Retained<AnyObject>,
    space: Owned,
    display: (f64, f64, f64),
    origin: (f64, f64),
    primary_height: f64,
}

impl Pane {
    pub fn new(hint: Option<crate::Work>) -> io::Result<Self> {
        unsafe {
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let _: bool = msg_send![app, setActivationPolicy: 2isize];
            let policy: isize = msg_send![app, activationPolicy];
            if policy != 2 {
                return Err(io::Error::other("the bar cannot run without activation"));
            }
            let screens: *mut AnyObject = msg_send![class!(NSScreen), screens];
            let main: *mut AnyObject = msg_send![screens, firstObject];
            if main.is_null() {
                return Err(io::Error::other("no display"));
            }
            let primary: CGRect = msg_send![main, frame];
            let count: usize = msg_send![screens, count];
            let mut work = main;
            if count > 1
                && let Some(point) = hint.or_else(front_center)
            {
                for index in 0..count {
                    let candidate: *mut AnyObject = msg_send![screens, objectAtIndex: index];
                    let frame: CGRect = msg_send![candidate, frame];
                    let dx = point.x - frame.origin.x;
                    let dy = point.y - (primary.size.height - frame.origin.y - frame.size.height);
                    if dx >= 0. && dy >= 0. && dx < frame.size.width && dy < frame.size.height {
                        work = candidate;
                        break;
                    }
                }
            }
            let screen: CGRect = msg_send![work, visibleFrame];
            let origin = (screen.origin.x, primary.size.height - screen.origin.y - screen.size.height);
            let scale: f64 = msg_send![work, backingScaleFactor];
            let allocated: *mut AnyObject = msg_send![passive_panel(), alloc];
            let initial = CGRect::new(CGPoint::new(0., 0.), CGSize::new(1., 1.));
            let panel: *mut AnyObject = msg_send![allocated, initWithContentRect: initial, styleMask: 128usize, backing: 2usize, defer: false];
            let window = Retained::from_raw(panel).ok_or_else(|| io::Error::other("the panel could not be created"))?;
            let view: Retained<AnyObject> = msg_send![class!(NSImageView), new];
            let _: () = msg_send![panel, setContentView: &*view];
            let clear: *mut AnyObject = msg_send![class!(NSColor), clearColor];
            let _: () = msg_send![panel, setReleasedWhenClosed: false];
            let _: () = msg_send![panel, setHidesOnDeactivate: false];
            let _: () = msg_send![panel, setBecomesKeyOnlyIfNeeded: true];
            let _: () = msg_send![panel, setAnimationBehavior: 2isize];
            let _: () = msg_send![panel, setOpaque: false];
            let _: () = msg_send![panel, setHasShadow: false];
            let _: () = msg_send![panel, setBackgroundColor: clear];
            let _: () = msg_send![panel, setIgnoresMouseEvents: true];
            let _: () = msg_send![panel, setExcludedFromWindowsMenu: true];
            let _: () = msg_send![panel, setAccessibilityElement: false];
            let _: () = msg_send![panel, setLevel: 3isize];
            let _: () = msg_send![panel, setCollectionBehavior: 1usize | 16 | 64 | 256];
            let _: () = msg_send![&*view, setAccessibilityElement: false];
            let _: () = msg_send![&*view, setImageScaling: 2usize];
            let space = Owned::new(CGColorSpaceCreateWithName(kCGColorSpaceSRGB))?;
            Ok(Self { window, view, space, origin, primary_height: primary.size.height, display: (screen.size.width, screen.size.height, scale) })
        }
    }

    pub fn display(&self) -> (f64, f64, f64) {
        self.display
    }

    pub fn origin(&self) -> (f64, f64) {
        self.origin
    }

    pub fn unit(&self) -> f64 {
        1.
    }

    pub fn can_type(&self) -> bool {
        unsafe { CGPreflightListenEventAccess() && CGPreflightPostEventAccess() && AXIsProcessTrusted() }
    }

    pub fn check(&mut self, frame: &Frame, x: f64, y: f64, protected: bool) -> io::Result<()> {
        unsafe {
            let panel = &*self.window;
            let _: () = msg_send![panel, setSharingType: usize::from(!protected)];
            let mode: usize = msg_send![panel, sharingType];
            if (mode == 0) != protected {
                return Err(io::Error::other("the system did not change window sharing"));
            }
            if !protected {
                self.present(frame, x, y, self.display.2)?;
                let _: () = msg_send![panel, orderWindow: 1isize, relativeTo: 0isize];
            }
            let _: () = msg_send![panel, display];
            let _: () = msg_send![class!(CATransaction), flush];
            Ok(())
        }
    }

    pub fn present_bar(&self, image: &crate::paint::Painting) -> io::Result<()> {
        let sharing: usize = unsafe { msg_send![&*self.window, sharingType] };
        if sharing != 0 {
            return Err(io::Error::other("the bar is no longer excluded from capture"));
        }
        self.present(&image.frame, image.x + self.origin.0, image.y + self.origin.1, image.scale)?;
        unsafe {
            let _: () = msg_send![class!(CATransaction), flush];
        }
        Ok(())
    }

    fn present(&self, frame: &Frame, x: f64, y: f64, scale: f64) -> io::Result<()> {
        unsafe {
            let bytes = frame.pixels.as_ptr().cast();
            let data = Owned::new(CFDataCreate(ptr::null_mut(), bytes, (frame.pixels.len() * 4) as isize))?;
            let provider = Owned::new(CGDataProviderCreateWithCFData(data.0))?;
            let image = Owned::new(CGImageCreate(frame.width, frame.height, 8, 32, 4 * frame.width, self.space.0, 0x2002, provider.0, ptr::null(), false, 0))?;
            let size = CGSize::new(frame.width as f64 / scale, frame.height as f64 / scale);
            let rect = CGRect::new(CGPoint::new(x, self.primary_height - y - size.height), size);
            let allocated: *mut AnyObject = msg_send![class!(NSImage), alloc];
            let raw: *mut AnyObject = msg_send![allocated, initWithCGImage: image.0, size: size];
            let rendered = Retained::from_raw(raw).ok_or_else(|| io::Error::other("the pane image could not be created"))?;
            let _: () = msg_send![class!(CATransaction), begin];
            let _: () = msg_send![class!(CATransaction), setDisableActions: true];
            let _: () = msg_send![&*self.window, setFrame: rect, display: false];
            let _: () = msg_send![&*self.view, setImage: &*rendered];
            let _: () = msg_send![&*self.window, displayIfNeeded];
            let _: () = msg_send![class!(CATransaction), commit];
            Ok(())
        }
    }
}

impl Drop for Pane {
    fn drop(&mut self) {
        unsafe {
            let _: () = msg_send![&*self.window, close];
        }
    }
}

mod letters;
pub use letters::Letters;

mod input;
pub use input::{Target, Watch};

unsafe extern "C" {
    static kCFRunLoopDefaultMode: Ref;
    fn CFRunLoopGetMain() -> Ref;
    fn CFRunLoopAddSource(run: Ref, source: Ref, mode: Ref);
    fn CFRunLoopSourceCreate(allocator: Ref, order: isize, context: *mut Context) -> Ref;
    fn CFRunLoopSourceInvalidate(source: Ref);
    fn CFRunLoopSourceSignal(source: Ref);
    fn CFRunLoopWakeUp(run: Ref);
    fn CFRunLoopRunInMode(mode: Ref, seconds: f64, once: u8) -> i32;
}

#[repr(C)]
struct Context {
    version: isize,
    fields: [Ref; 8],
    perform: extern "C" fn(Ref),
}

struct Signal(Owned);
unsafe impl Send for Signal {}
unsafe impl Sync for Signal {}

impl Drop for Signal {
    fn drop(&mut self) {
        unsafe {
            CFRunLoopSourceInvalidate(self.0.0);
        }
    }
}

#[derive(Clone)]
pub struct Wake(std::sync::Arc<Signal>);

impl Wake {
    pub fn new() -> io::Result<Self> {
        unsafe {
            extern "C" fn wake(_: Ref) {}
            let mut context = Context { version: 0, fields: [ptr::null_mut(); 8], perform: wake };
            let signal = Owned::new(CFRunLoopSourceCreate(ptr::null_mut(), 0, &mut context))?;
            CFRunLoopAddSource(CFRunLoopGetMain(), signal.0, kCFRunLoopDefaultMode);
            Ok(Self(std::sync::Arc::new(Signal(signal))))
        }
    }
    pub fn notify(&self) {
        unsafe {
            CFRunLoopSourceSignal(self.0.0.0);
            CFRunLoopWakeUp(CFRunLoopGetMain());
        }
    }
    pub fn wait(&self, seconds: Option<f64>) {
        frame(|| unsafe {
            CFRunLoopRunInMode(kCFRunLoopDefaultMode, seconds.unwrap_or(f64::MAX), 1);
        });
    }
}

pub fn frame<T>(operation: impl FnOnce() -> T) -> T {
    objc2::rc::autoreleasepool(|_| operation())
}

unsafe extern "C" {
    fn CGWindowListCopyWindowInfo(options: u32, relative: u32) -> Ref;
    fn CGRectMakeWithDictionaryRepresentation(value: Ref, rect: *mut CGRect) -> bool;
    static kCGWindowOwnerPID: *mut AnyObject;
    static kCGWindowLayer: *mut AnyObject;
    static kCGWindowBounds: *mut AnyObject;
}

fn front_center() -> Option<crate::Work> {
    unsafe {
        let workspace: *mut AnyObject = msg_send![class!(NSWorkspace), sharedWorkspace];
        let front: *mut AnyObject = msg_send![workspace, frontmostApplication];
        if front.is_null() {
            return None;
        }
        let pid: i32 = msg_send![front, processIdentifier];
        let list = Owned::new(CGWindowListCopyWindowInfo(1 | 16, 0)).ok()?;
        let array = list.0.cast::<AnyObject>();
        let count: usize = msg_send![array, count];
        for index in 0..count {
            let window: *mut AnyObject = msg_send![array, objectAtIndex: index];
            let owner: *mut AnyObject = msg_send![window, objectForKey: kCGWindowOwnerPID];
            let layer: *mut AnyObject = msg_send![window, objectForKey: kCGWindowLayer];
            let owner_id: i32 = msg_send![owner, intValue];
            let level: i32 = msg_send![layer, intValue];
            if owner_id != pid || level != 0 {
                continue;
            }
            let bounds: *mut AnyObject = msg_send![window, objectForKey: kCGWindowBounds];
            let mut rect = CGRect::default();
            if !bounds.is_null() && CGRectMakeWithDictionaryRepresentation(bounds.cast(), &mut rect) {
                return Some(crate::Work { x: rect.origin.x + rect.size.width / 2., y: rect.origin.y + rect.size.height / 2. });
            }
        }
        None
    }
}

mod monitor;
pub use monitor::Monitor;
