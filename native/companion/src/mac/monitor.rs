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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        Listening, Scene,
        platform::Wake,
        ui::{Input, Key, Point},
    };

    #[test]
    fn private_notification_centers_and_the_display_callback_revoke_the_field() {
        objc2::rc::autoreleasepool(|_| unsafe {
            let app: Retained<AnyObject> = msg_send![class!(NSNotificationCenter), new];
            let workspace: Retained<AnyObject> = msg_send![class!(NSNotificationCenter), new];
            let _monitor = Monitor::subscribe(app.clone(), workspace.clone(), false);
            let wake = Wake::new().unwrap();
            for (center, name) in [
                (&*workspace, NSWorkspaceWillSleepNotification),
                (&*workspace, NSWorkspaceDidWakeNotification),
                (&*workspace, NSWorkspaceScreensDidSleepNotification),
                (&*workspace, NSWorkspaceScreensDidWakeNotification),
                (&*app, NSApplicationDidChangeScreenParametersNotification),
            ] {
                let mut scene = Scene::new((1280., 800., 2.), "bottom", 0.5, true);
                let _listening = Listening::begin(&scene.life, &wake).unwrap();
                let field = Point(520., 748.);
                scene.input(true, Input::Down(field), 0.);
                scene.input(true, Input::Up(field), 0.);
                assert!(scene.open);
                let _: () = msg_send![center,postNotificationName:name,object:ptr::null_mut::<AnyObject>()];
                assert!(!scene.life.valid());
                assert!(!scene.input(true, Input::Key(Key::Text("elsewhere".into())), 0.1));
            }
            for flags in [1, 1 << 1, 1 << 3, 1 << 5] {
                let life = crate::DisplayLife::default();
                let _listening = Listening::begin(&life, &wake).unwrap();
                assert!(life.valid());
                changed(1, flags, ptr::null_mut());
                assert!(!life.valid());
            }
        });
    }
}
