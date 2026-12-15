use super::Ref;
use objc2::{ClassType, class, define_class, msg_send, rc::Retained, runtime::AnyObject, sel};
use objc2_foundation::NSObject;
use std::{io, ptr};

unsafe extern "C" {
    fn CGDisplayRegisterReconfigurationCallback(callback: extern "C" fn(u32, u32, Ref), context: Ref) -> i32;
    fn CGDisplayRemoveReconfigurationCallback(callback: extern "C" fn(u32, u32, Ref), context: Ref) -> i32;
    static NSWorkspaceWillSleepNotification: *mut AnyObject;
    static NSWorkspaceDidWakeNotification: *mut AnyObject;
    static NSWorkspaceScreensDidSleepNotification: *mut AnyObject;
    static NSWorkspaceScreensDidWakeNotification: *mut AnyObject;
    static NSApplicationDidChangeScreenParametersNotification: *mut AnyObject;
}

extern "C" fn changed(_: u32, _: u32, _: Ref) {
    crate::display_changed();
}

define_class!(
    #[unsafe(super = NSObject)]
    struct ScreenObserver;
    impl ScreenObserver {
        #[unsafe(method(invalidatePane:))]
        fn invalidate_pane(&self, _: &AnyObject) { crate::display_changed(); }
    }
);

pub struct Monitor {
    observer: Retained<ScreenObserver>,
    workspace: Retained<AnyObject>,
    app: Retained<AnyObject>,
    registered: bool,
}

impl Monitor {
    pub fn attach() -> io::Result<Self> {
        unsafe {
            let service: *mut AnyObject = msg_send![class!(NSWorkspace), sharedWorkspace];
            let workspace: Retained<AnyObject> = msg_send![service, notificationCenter];
            let app: Retained<AnyObject> = msg_send![class!(NSNotificationCenter), defaultCenter];
            if CGDisplayRegisterReconfigurationCallback(changed, ptr::null_mut()) != 0 {
                return Err(io::Error::other("could not observe display changes"));
            }
            Ok(Self::subscribe(app, workspace, true))
        }
    }

    fn subscribe(app: Retained<AnyObject>, workspace: Retained<AnyObject>, registered: bool) -> Self {
        unsafe {
            let observer: Retained<ScreenObserver> = msg_send![ScreenObserver::class(), new];
            for (center, name) in [
                (&*workspace, NSWorkspaceWillSleepNotification),
                (&*workspace, NSWorkspaceDidWakeNotification),
                (&*workspace, NSWorkspaceScreensDidSleepNotification),
                (&*workspace, NSWorkspaceScreensDidWakeNotification),
                (&*app, NSApplicationDidChangeScreenParametersNotification),
            ] {
                let _: () = msg_send![center, addObserver: &*observer, selector: sel!(invalidatePane:), name: name, object: ptr::null_mut::<AnyObject>()];
            }
            Self { observer, workspace, app, registered }
        }
    }
}

impl Drop for Monitor {
    fn drop(&mut self) {
        unsafe {
            if self.registered {
                CGDisplayRemoveReconfigurationCallback(changed, ptr::null_mut());
            }
            for center in [&*self.workspace, &*self.app] {
                let _: () = msg_send![center,removeObserver:&*self.observer];
            }
        }
    }
}
